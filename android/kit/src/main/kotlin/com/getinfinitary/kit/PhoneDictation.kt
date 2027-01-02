package com.getinfinitary.kit

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import java.util.Base64

/** Whether the first mate's computer writes a phone's words now (`phoneDictationViewSchema`, `src/shared/phoneDictation.ts`). */
data class PhoneDictationView(
    val offered: Boolean = false,
    /** The speech model is on the computer; until then its first words wait for a download. */
    val modelReady: Boolean = false,
    /** That download's share, 0 to 1, while one runs. */
    val fraction: Double? = null,
) {
    companion object {
        fun read(value: JsonElement?): PhoneDictationView? {
            val offered = (value["offered"] as? JsonPrimitive)?.takeIf { !it.isString }?.content?.toBooleanStrictOrNull() ?: return null
            return PhoneDictationView(offered, value["model"]["ready"].flag, value["model"]["fraction"].numeric)
        }
    }
}

/** What the computer answers a piece of speech with (`phoneDictationAnswerSchema`). */
sealed interface PhoneDictationAnswer {
    /** Why a piece has no words; one this phone does not know reads as `Failed`. */
    enum class Failure(internal val wire: String) {
        GraphicsMemory("graphics-memory"), GraphicsUnsupported("graphics-f16"), Off("off"), Unable("unable"), Download("download"), Failed("failed")
    }
    /** Empty words are a piece nobody spoke in. */
    data class Words(val words: String) : PhoneDictationAnswer
    data class Refused(val why: Failure) : PhoneDictationAnswer

    companion object {
        fun read(value: JsonElement?): PhoneDictationAnswer? = when (value["state"].text) {
            "words" -> value["words"].text?.let(::Words)
            "failed" -> Refused(Failure.entries.firstOrNull { it.wire == value["why"].text } ?: Failure.Failed)
            else -> null
        }
    }
}

/** A field the phone's microphone writes into. */
sealed interface PhoneSpokenField {
    /** The card the field belongs to. */
    val card: String? get() = null
    data class Reply(override val card: String) : PhoneSpokenField
    /** The comment of a note on a part of the card; `part` names what it points at, which stands as long as the note does. */
    data class Note(override val card: String, val part: String) : PhoneSpokenField {
        constructor(card: String, note: JsonElement) : this(card, PhoneCardNotes.id(note))
    }
    data object Message : PhoneSpokenField
    data class Steer(val task: String) : PhoneSpokenField
}

/**
 * The sound of a recording on its way to words, the iPhone's `PhoneSpokenPieces` (docs/composer.md, "Words spoken on a
 * phone"). Each piece is kept until its words come: one is out at a time, one whose answer a lost connection took goes
 * again, and an answer counts once, by its piece's number.
 */
internal class PhoneSpokenPieces {
    class Piece(val number: Int, val field: PhoneSpokenField, val recording: Int, val pcm: ByteArray) {
        /** Why the computer could not write it; it goes again only once the person, or the computer, says so. */
        var refused: PhoneDictationAnswer.Failure? = null
        /** A plain failure was tried again once on its own. */
        var tried = false
    }

    private val _kept = mutableListOf<Piece>()
    val kept: List<Piece> get() = _kept
    var out: Piece? = null; private set
    private var numbers = 0

    fun keep(pcm: ByteArray, field: PhoneSpokenField, recording: Int) {
        numbers += 1
        _kept += Piece(numbers, field, recording, pcm)
    }

    /** The next piece to send: the oldest of a field none of whose pieces stands refused, and none while one is out. */
    fun next(): Piece? {
        if (out != null) return null
        val held = _kept.filter { it.refused != null }.map { it.field }.toSet()
        return _kept.firstOrNull { it.field !in held }.also { out = it }
    }

    /** The field these words go into, the first time a piece is answered. */
    fun written(answered: Piece): PhoneSpokenField? {
        if (out === answered) out = null
        return if (_kept.remove(answered)) answered.field else null
    }

    fun refused(answered: Piece, why: PhoneDictationAnswer.Failure) {
        if (out !== answered) return
        out = null
        if (answered !in _kept) return
        if (why == PhoneDictationAnswer.Failure.Failed && !answered.tried) answered.tried = true else answered.refused = why
    }

    /** No answer comes to this send any more. */
    fun lost(sent: Piece) { if (out === sent) out = null }

    fun refusal(field: PhoneSpokenField): PhoneDictationAnswer.Failure? = _kept.firstOrNull { it.field == field && it.refused != null }?.refused

    fun tryAgain(chosen: (Piece) -> Boolean) { _kept.filter(chosen).forEach { it.refused = null; it.tried = false } }
    fun drop(chosen: (Piece) -> Boolean) { _kept.removeAll(chosen) }
}

/** What dictation asks of the home. The session answers it over the paired connection. */
interface PhoneDictationLink {
    /** The home is in reach and takes changes from this phone. */
    val takesSpeech: Boolean
    /** The microphone opened, so the speech model gets ready. */
    suspend fun startDictation()
    suspend fun writeSpeech(pcm: ByteArray): PhoneDictationAnswer
    /** The text of a field the session itself keeps, as it does every open card's reply and queued notes. */
    fun spokenPlace(field: PhoneSpokenField): PhoneDictation.Place?
}

/**
 * The phone's microphone for a field, the iPhone's `PhoneDictation` (docs/android.md, "Dictation that keeps listening"):
 * it listens while the person scrolls, cuts the recording at pauses, and puts each piece's words in at the cursor. It
 * never sends the field by itself, and the field's Send waits for every piece (`Shown.waits`). The phone alone tracks
 * the recording. Every call into it is on the session's thread.
 */
class PhoneDictation internal constructor(
    private val scope: CoroutineScope,
    private val link: PhoneDictationLink,
    /** The wait before a piece goes again on a connection that stands. */
    private val again: suspend () -> Unit = { delay(1_000) },
    private val cutter: () -> PhoneRecordingPieces = ::PhoneRecordingPieces,
) {
    /** The line under a field that says why it stopped listening, or why it did not start. */
    enum class Notice { MicrophoneOff, NotOpened, Limit }

    /** A field's text, as its view or the session keeps it, and what its Send does. */
    class Place(val read: () -> String, val write: (String) -> Unit, val send: (() -> Unit)? = null)

    data class Shown(
        val view: PhoneDictationView = PhoneDictationView(),
        /** The field that listens now, from the press on, while the microphone still opens too. */
        val listening: PhoneSpokenField? = null,
        val notices: Map<PhoneSpokenField, Notice> = emptyMap(),
        /** Words no field was there for, which the message box takes. */
        val loose: String = "",
        /** The fields whose words are still on their way, each with why it stands still, if it does. */
        val onTheirWay: Map<PhoneSpokenField, PhoneDictationAnswer.Failure?> = emptyMap(),
    ) {
        /** Spoken words of this field are still on their way, or it listens: its Send waits. */
        fun waits(field: PhoneSpokenField): Boolean = listening == field || field in onTheirWay
        /** The same for the card's reply and every note on it, which a choice or a reply would take along. */
        fun waits(card: String): Boolean = listening?.card == card || onTheirWay.keys.any { it.card == card }
        fun refusal(field: PhoneSpokenField): PhoneDictationAnswer.Failure? = onTheirWay[field]
    }

    private val _shown = MutableStateFlow(Shown())
    val shown: StateFlow<Shown> = _shown.asStateFlow()
    private val listening: PhoneSpokenField? get() = _shown.value.listening
    internal val pieces = PhoneSpokenPieces()
    /** The field whose Send was pressed while it listened: it goes once its last words are in. */
    internal var sends: PhoneSpokenField? = null; private set

    /** How loud the person is now, 0 to 1; read by the drawn bars on each frame, never observed. */
    var level = 0.0; private set
    /** Takes the microphone for a recording and gives it back: one owner at a time, with calls and cards. */
    var owns: (suspend (Boolean) -> Unit)? = null
    private var audio: PhoneCallAudio? = null
    private val open = mutableMapOf<PhoneSpokenField, Place>()
    /** Where each field's next words go, and the text that place was read in. */
    private val carets = mutableMapOf<PhoneSpokenField, Pair<Int, String>>()
    private var cuts = cutter()
    private val sound = mutableListOf<FloatArray>()
    private var recording = 0

    private fun put(change: (Shown) -> Shown) { _shown.value = change(_shown.value) }
    /** The view hears of every change to the pieces. */
    private fun tell() = put { shown -> shown.copy(onTheirWay = pieces.kept.map { it.field }.distinct().associateWith(pieces::refusal)) }

    // fields

    /** A view that keeps a field's text holds it open. */
    fun opens(field: PhoneSpokenField, place: Place) { open[field] = place }
    /** That view leaves: its field stops listening, and words still on their way go where the session keeps its text. */
    fun closes(field: PhoneSpokenField, place: Place) { if (open[field] === place) leaves(field) }
    /** The same for whoever gives the field's text to the session, before its view goes. */
    fun leaves(field: PhoneSpokenField) {
        if (listening == field) finish()
        open.remove(field); carets.remove(field)
        if (sends == field) sends = null
    }
    /** The card in front, if any: a field of another card stops listening and its words stay with that card. */
    fun shows(card: String?) { listening?.card?.let { if (it != card) finish() } }
    private fun place(field: PhoneSpokenField): Place? = open[field] ?: link.spokenPlace(field)
    fun takeLoose(): String = _shown.value.loose.also { put { it.copy(loose = "") } }

    // listening

    /** Listens for `field`, putting words in at `caret`, or where its last words went, or at the end of its text. */
    fun start(field: PhoneSpokenField, caret: Int?, audio: PhoneCallAudio) {
        if (listening != null) return
        val text = place(field)?.read?.invoke().orEmpty()
        val last = carets[field]?.let { (at, old) -> PhoneSpokenWords.moved(at, old, text) }
        carets[field] = (caret ?: last ?: text.length) to text
        sends = null
        recording += 1
        val mine = recording
        put { it.copy(listening = field, notices = it.notices - field) }
        cuts = cutter(); sound.clear(); level = 0.0
        this.audio = audio
        scope.launch {
            owns?.invoke(true)
            if (mine != recording || listening == null) return@launch
            val allowed = audio.allowed()
            if (!allowed) return@launch shut(mine, Notice.MicrophoneOff)
            if (mine != recording || listening == null) return@launch
            // The model gets ready while the microphone opens; its first piece meets any failure of this.
            launch { runCatching { link.startDictation() }.onFailure { if (it is CancellationException) throw it } }
            try {
                audio.start({ hear(it, mine) }, { if (mine == recording) finish() }, {})
            } catch (error: CancellationException) { throw error } catch (_: Exception) { shut(mine, Notice.NotOpened) }
        }
    }

    private fun hear(samples: FloatArray, of: Int) {
        val field = listening
        if (of != recording || field == null) return
        level = PhoneSpeechGate.loudness(samples)
        sound += samples
        when (cuts.hear(samples)) {
            PhoneRecordingPieces.Verdict.Listen -> {}
            PhoneRecordingPieces.Verdict.Piece -> cut(field)
            PhoneRecordingPieces.Verdict.Limit -> { put { it.copy(notices = it.notices + (field to Notice.Limit)) }; finish() }
        }
    }

    private fun cut(field: PhoneSpokenField) {
        if (sound.isEmpty()) return
        val whole = FloatArray(sound.sumOf { it.size })
        var at = 0
        for (stretch in sound) { stretch.copyInto(whole, at); at += stretch.size }
        pieces.keep(PhoneSpeechGate.pcm16(whole), field, recording)
        sound.clear()
        tell()
        pump()
    }

    private fun shut(of: Int, why: Notice) {
        val field = listening
        if (of != recording || field == null) return
        put { it.copy(notices = it.notices + (field to why)) }
        close()
    }

    private fun close() {
        put { it.copy(listening = null) }
        level = 0.0; sound.clear()
        audio?.stop(); audio = null
        // A recording that starts meanwhile owns the microphone again.
        scope.launch { if (listening == null) owns?.invoke(false) }
    }

    /** The check, and every other ending that keeps what was heard. With `sending`, the field goes once its last words are in. */
    fun finish(sending: Boolean = false) {
        val field = listening ?: return
        cut(field)
        close()
        if (sending && pieces.refusal(field) == null) { sends = field; sendIfWritten(field) }
    }

    /** The cross: the recording and its pieces still on their way go; words already in the field stay. */
    fun cancel() {
        val field = listening ?: return
        val mine = recording
        close()
        pieces.drop { it.field == field && it.recording == mine }
        tell()
        pump()
    }

    // the words

    /** The home came in reach, or its dictation came on: what waits goes again. */
    internal fun reached() = pump()

    internal fun heard(view: PhoneDictationView) {
        val came = view.offered && !_shown.value.view.offered
        put { it.copy(view = view) }
        // Nothing said from here on would be written, and what was said waits for the switch.
        if (!view.offered) finish()
        if (came) pieces.tryAgain { it.refused == PhoneDictationAnswer.Failure.Off || it.refused == PhoneDictationAnswer.Failure.Unable }
        tell()
        pump()
    }

    fun tryAgain(field: PhoneSpokenField) { pieces.tryAgain { it.field == field }; tell(); pump() }
    /** The person lets go of what the computer could not write; the field's other pieces go on. */
    fun leaveOut(field: PhoneSpokenField) { pieces.drop { it.field == field && it.refused != null }; tell(); pump() }
    fun dismiss(field: PhoneSpokenField) = put { it.copy(notices = it.notices - field) }
    /** A field that is thrown away with its words, as a canceled note is, takes its speech with it. */
    fun forget(field: PhoneSpokenField) {
        if (listening == field) cancel()
        pieces.drop { it.field == field }
        dismiss(field)
        tell()
        pump()
    }

    private fun pump() {
        if (!link.takesSpeech) return
        val out = pieces.next() ?: return
        scope.launch {
            try {
                when (val answer = link.writeSpeech(out.pcm)) {
                    is PhoneDictationAnswer.Words -> pieces.written(out)?.let { put(answer.words, it) }
                    is PhoneDictationAnswer.Refused -> refused(out, answer.why)
                }
            } catch (error: CancellationException) { pieces.lost(out); throw error }
            catch (_: PhoneError.Refused) { refused(out, PhoneDictationAnswer.Failure.Failed) }
            catch (_: Exception) {
                pieces.lost(out)
                // On a lost connection `reached` sends it again.
                if (!link.takesSpeech) return@launch
                again()
            }
            pump()
        }
    }

    private fun refused(out: PhoneSpokenPieces.Piece, why: PhoneDictationAnswer.Failure) {
        pieces.refused(out, why)
        tell()
        // A field whose words could not all be written waits for the person, never for an old press of Send.
        sends?.let { if (pieces.refusal(it) != null) sends = null }
    }

    private fun put(words: String, field: PhoneSpokenField) {
        val place = place(field)
        if (place != null) {
            val text = place.read()
            val at = carets[field]?.let { (at, old) -> PhoneSpokenWords.moved(at, old, text) } ?: text.length
            val now = PhoneSpokenWords.put(words, text, at)
            if (now.text != text) place.write(now.text)
            carets[field] = now.caret to now.text
        } else if (words.isNotEmpty()) put { it.copy(loose = PhoneSpokenWords.put(words, it.loose, it.loose.length).text) }
        tell()
        sendIfWritten(field)
    }

    private fun sendIfWritten(field: PhoneSpokenField) {
        if (sends != field || _shown.value.waits(field)) return
        sends = null
        place(field)?.send?.invoke()
    }
}

/** The phone's spoken words over the paired connection. */
internal class PhoneSessionDictationLink(
    private val ask: suspend (PhoneRequest, List<JsonElement>, Boolean) -> JsonElement,
    private val takes: () -> Boolean,
    private val heard: (PhoneDictationView) -> Unit,
    private val cards: () -> List<PhoneCard>,
    private val drafts: PhoneCardDrafts,
) : PhoneDictationLink {
    override val takesSpeech: Boolean get() = takes()
    // A piece stays unanswered until its words are written, through the model's first download too, so it is never a home
    // that stopped answering.
    override suspend fun startDictation() { PhoneDictationView.read(ask(PhoneRequest.`phoneDictationStart`, emptyList(), false))?.let(heard) }
    override suspend fun writeSpeech(pcm: ByteArray): PhoneDictationAnswer =
        PhoneDictationAnswer.read(ask(PhoneRequest.`phoneDictationPiece`, listOf(PhoneJson.obj("pcm" to JsonPrimitive(Base64.getEncoder().encodeToString(pcm)))), false))
            ?: PhoneDictationAnswer.Refused(PhoneDictationAnswer.Failure.Failed)

    /** A card's reply and its queued notes are its draft's, which outlasts the card's own view; a card that is gone has no field left. */
    override fun spokenPlace(field: PhoneSpokenField): PhoneDictation.Place? {
        val card = field.card ?: return null
        if (cards().none { it.id == card && !it.isPast }) return null
        fun queued() = drafts.notes.value[card].orEmpty()
        if (field is PhoneSpokenField.Note && queued().any { PhoneCardNotes.id(it) == field.part }) return PhoneDictation.Place(
            read = { queued().firstOrNull { PhoneCardNotes.id(it) == field.part }["comment"].text.orEmpty() },
            write = { words -> drafts.note(card, queued().map { if (PhoneCardNotes.id(it) == field.part) PhoneCardNotes.written(it, words) else it }) },
        )
        return PhoneDictation.Place(read = { drafts.words.value[card].orEmpty() }, write = { drafts.type(card, it) })
    }
}
