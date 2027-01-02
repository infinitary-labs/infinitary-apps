package com.getinfinitary.kit

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import java.util.Base64

/**
 * The phone's microphone for [PhoneSession], which builds one and is its only caller: whether the home writes a phone's
 * words, read at each reach and kept by its push, and the pieces of speech over the paired connection
 * (docs/android/dictation.md). Used on the session's one thread.
 */
internal class PhoneSessionDictation(
    private val scope: CoroutineScope,
    private val ask: suspend (PhoneRequest, List<JsonElement>, Boolean) -> JsonElement,
    takes: () -> Boolean,
    cards: () -> List<PhoneCard>,
    drafts: () -> PhoneCardDrafts,
) {
    val dictation: PhoneDictation = PhoneDictation(scope, PhoneSessionDictationLink(ask, takes, { heard(it) }, cards, drafts))
    private var homeWrites = false
    /** The pushes heard so far: an answer that left before one is older than it, and is dropped. */
    private var pushes = 0

    /** What a welcome says of this home; one that writes no words hides every microphone. */
    fun welcomed(writes: Boolean) {
        homeWrites = writes
        if (!writes) gone()
    }
    fun gone() = heard(PhoneDictationView())
    fun heard(view: PhoneDictationView) = dictation.heard(view)

    /** What a push says, for the session to hold or to hand to [heard]. */
    fun pushed(payload: JsonElement?): PhoneDictationView? = if (homeWrites) PhoneDictationView.read(payload)?.also { pushes += 1 } else null

    fun reached() {
        dictation.reached()
        if (homeWrites) scope.launch {
            val before = pushes
            val view = runCatching { PhoneDictationView.read(ask(PhoneRequest.`phoneDictation`, emptyList(), true)) }
                .onFailure { if (it is CancellationException) throw it }.getOrNull()
            if (view != null && before == pushes) heard(view)
        }
    }
}

/** A call or a listening field has the phone's sound now, for a card's clip or recording to ask as it plays. */
val PhoneSession.soundTaken: () -> Boolean get() = { call.shown.value.on || dictation.shown.value.listening != null }

/** The phone's spoken words over the paired connection. */
internal class PhoneSessionDictationLink(
    private val ask: suspend (PhoneRequest, List<JsonElement>, Boolean) -> JsonElement,
    private val takes: () -> Boolean,
    private val heard: (PhoneDictationView) -> Unit,
    private val cards: () -> List<PhoneCard>,
    private val drafts: () -> PhoneCardDrafts,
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
        fun queued() = drafts().notes.value[card].orEmpty()
        if (field is PhoneSpokenField.Note && queued().any { PhoneCardNotes.id(it) == field.part }) return PhoneDictation.Place(
            read = { queued().firstOrNull { PhoneCardNotes.id(it) == field.part }["comment"].text.orEmpty() },
            write = { words -> drafts().note(card, queued().map { if (PhoneCardNotes.id(it) == field.part) PhoneCardNotes.written(it, words) else it }) },
        )
        return PhoneDictation.Place(read = { drafts().words.value[card].orEmpty() }, write = { drafts().type(card, it) })
    }
}
