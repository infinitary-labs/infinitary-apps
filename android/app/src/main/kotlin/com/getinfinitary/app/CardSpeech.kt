package com.getinfinitary.app

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import android.util.Log
import android.view.View
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.util.Locale

/**
 * The phone's text to speech, lent to a card's own reader (`CardBody.SPEECH`): Android System WebView has no
 * speechSynthesis, so the card's page asks here. Like [CardSound], it is one voice in the whole app, it holds the
 * sound only while it reads, and another sound, a call, the card leaving the front or the app leaving the screen stops
 * it. Card words stay on the phone: only installed voices that need no network are offered or used. Main thread only.
 */
object CardSpeech {
    /** A card body that asked for speech. */
    interface Page {
        val card: String
        /** The view that keeps the screen on while its card is read. */
        val screen: View
        /** An utterance's start, word, end or error, or the list of voices, in the shape the card's page takes. */
        fun said(event: JsonElement)
    }

    private class Utterance(val page: Page, val id: Int, val name: String) {
        /** The word starts the engine has reported; some engines report none, and then only the sentence lights. */
        var words = 0
    }

    private val main = Handler(Looper.getMainLooper())
    private var engine: TextToSpeech? = null
    private var ready = false
    /** What waits for an engine to start, kept while the app is away so the next start answers it; each hears null when it cannot. */
    private val waiting = mutableListOf<(TextToSpeech?) -> Unit>()
    private var current: Utterance? = null
    private var count = 0
    private var audio: AudioManager? = null
    private var held: AudioFocusRequest? = null
    private var screen: View? = null
    private val release = Runnable { letGo() }

    private val attributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()

    fun voices(context: Context, page: Page) = withEngine(context) { engine ->
        val default = engine?.let { runCatching { it.defaultVoice }.getOrNull() }
        val voices = offline(engine).map { voice ->
            JsonObject(mapOf(
                "name" to JsonPrimitive(voice.name), "voiceURI" to JsonPrimitive(voice.name),
                "lang" to JsonPrimitive(voice.locale.toLanguageTag()), "localService" to JsonPrimitive(true),
                "default" to JsonPrimitive(voice.name == default?.name),
            ))
        }
        page.said(JsonObject(mapOf("voices" to JsonArray(voices))))
    }

    /** Reads `text` in place of whatever was being read; `voice` is a name [voices] offered, or null to choose one. */
    fun speak(context: Context, page: Page, id: Int, text: String, voice: String?, language: String, rate: Double) {
        val before = current
        // The same page cancels its own utterances itself; another card's reader has to hear that it lost the voice.
        if (before != null && before.page !== page) interrupt() else current = null
        engine?.stop()
        CardSound.pause()
        count += 1
        val utterance = Utterance(page, id, "card-$count")
        current = utterance
        if (!hold(context, page.screen)) return fail(utterance, "audio-busy")
        withEngine(context) { engine ->
            if (current !== utterance) return@withEngine
            if (engine == null) return@withEngine fail(utterance, "synthesis-unavailable")
            if (text.length > TextToSpeech.getMaxSpeechInputLength()) return@withEngine fail(utterance, "text-too-long")
            val chosen = choose(engine, voice, language) ?: return@withEngine fail(utterance, "voice-unavailable")
            // A refused voice leaves the engine on whatever it had, which may send the words away.
            if (engine.setVoice(chosen) != TextToSpeech.SUCCESS) return@withEngine fail(utterance, "voice-unavailable")
            engine.setSpeechRate(if (rate.isFinite()) rate.toFloat().coerceIn(0.1f, 4f) else 1f)
            // Never the text: a card's words stay out of the log.
            log(utterance, "voice ${chosen.name}, rate $rate")
            if (engine.speak(text, TextToSpeech.QUEUE_FLUSH, null, utterance.name) != TextToSpeech.SUCCESS) {
                // An engine that was updated or ended takes nothing more; the next press starts a new one.
                drop()
                fail(utterance, "synthesis-failed")
            }
        }
    }

    /** The page's own cancel, which it has already told its utterances about. */
    fun cancel(page: Page) {
        if (current?.page !== page) return
        current = null
        engine?.stop()
        rest()
    }

    /**
     * Something else takes over: the reading page hears an error its reader shows as paused (`interrupted` and
     * `canceled` it would ignore, and go on offering Pause). `card` limits it to that card's reading.
     */
    fun interrupt(card: String? = null) {
        val utterance = current
        if (card != null && utterance?.page?.card != card) return
        current = null
        if (utterance != null) {
            log(utterance, "interrupted")
            engine?.stop()
            utterance.page.said(event(utterance, "error", "error" to JsonPrimitive("audio-busy")))
        }
        letGo()
    }

    /** The app left the screen: the reading stops and the engine is let go until the next ask. */
    fun shutdown() {
        interrupt()
        drop()
    }

    /** The page's body is closing, so nothing is told to it. */
    fun close(page: Page) {
        if (current?.page !== page) {
            if (screen === page.screen) letGo()
            return
        }
        current = null
        engine?.stop()
        letGo()
    }

    private fun event(utterance: Utterance, type: String, vararg more: Pair<String, JsonElement>) =
        JsonObject(mapOf("id" to JsonPrimitive(utterance.id), "type" to JsonPrimitive(type)) + more)

    private fun fail(utterance: Utterance, error: String) {
        if (current !== utterance) return
        current = null
        log(utterance, "failed: $error")
        utterance.page.said(event(utterance, "error", "error" to JsonPrimitive(error)))
        rest()
    }

    private fun log(utterance: Utterance, what: String) { Log.i(TAG, "${utterance.page.card} ${utterance.id}: $what") }

    private fun offline(engine: TextToSpeech?): List<Voice> =
        runCatching { engine?.voices }.getOrNull().orEmpty().filter(::isOffline)

    private fun isOffline(voice: Voice) =
        !voice.isNetworkConnectionRequired && TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED !in voice.features.orEmpty()

    /**
     * The named voice; else the engine's default when it is offline and speaks the page's language; else an offline
     * voice of that language, and only then any offline default or voice.
     */
    private fun choose(engine: TextToSpeech, name: String?, language: String): Voice? {
        val voices = offline(engine)
        voices.firstOrNull { it.name == name }?.let { return it }
        val default = runCatching { engine.defaultVoice }.getOrNull()?.let { wanted -> voices.firstOrNull { it.name == wanted.name } }
        val locale = if (language.isBlank()) default?.locale ?: Locale.getDefault() else Locale.forLanguageTag(language)
        val spoken = voices.filter { it.locale.language == locale.language }.sortedBy { it.name }
        return default?.takeIf { it.locale.language == locale.language }
            ?: spoken.firstOrNull { it.locale.country == locale.country } ?: spoken.firstOrNull()
            ?: default ?: voices.minByOrNull { it.name }
    }

    private fun withEngine(context: Context, work: (TextToSpeech?) -> Unit) {
        engine?.let {
            if (ready) {
                // An engine that was updated or ended lists no voices and takes nothing more.
                if (runCatching { it.voices }.getOrNull() != null) return work(it)
                drop()
            }
        }
        waiting.add(work)
        if (engine != null) return
        var made: TextToSpeech? = null
        // Posted, since a phone with no engine reports so from inside the constructor.
        made = TextToSpeech(context.applicationContext) { status -> main.post { started(made, status) } }
        made.setAudioAttributes(attributes)
        made.setOnUtteranceProgressListener(Progress)
        engine = made
    }

    private fun started(made: TextToSpeech?, status: Int) {
        if (made == null || made !== engine) return
        if (status == TextToSpeech.SUCCESS) {
            ready = true
            // Set again: an engine not yet connected keeps neither.
            made.setAudioAttributes(attributes)
        } else drop()
        val work = waiting.toList()
        waiting.clear()
        work.forEach { it(engine) }
    }

    private fun drop() {
        engine?.shutdown()
        engine = null
        ready = false
    }

    private fun hold(context: Context, view: View): Boolean {
        main.removeCallbacks(release)
        if (screen !== view) screen?.keepScreenOn = false
        screen = view
        view.keepScreenOn = true
        val audio = context.applicationContext.getSystemService(AudioManager::class.java).also { audio = it }
        if (held != null) return true
        val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN).setAudioAttributes(attributes)
            .setOnAudioFocusChangeListener({ change ->
                if (change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) interrupt()
            }, main).build()
        if (audio.requestAudioFocus(request) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return false
        held = request
        return true
    }

    /** A reader cancels and speaks again between sentences, so the sound and the screen are let go only after a pause. */
    private fun rest() {
        main.removeCallbacks(release)
        main.postDelayed(release, REST_MS)
    }

    private fun letGo() {
        main.removeCallbacks(release)
        held?.let { audio?.abandonAudioFocusRequest(it) }
        held = null
        screen?.keepScreenOn = false
        screen = null
    }

    private object Progress : UtteranceProgressListener() {
        override fun onStart(id: String) = tell(id, "start", over = false)
        override fun onDone(id: String) = tell(id, "end", over = true)
        override fun onRangeStart(id: String, start: Int, end: Int, frame: Int) =
            tell(id, "boundary", over = false, "at" to JsonPrimitive(start))
        @Deprecated("Deprecated in Java")
        override fun onError(id: String) = tell(id, "error", over = true, "error" to JsonPrimitive("synthesis-failed"))
        override fun onError(id: String, errorCode: Int) = tell(id, "error", over = true, "error" to JsonPrimitive("synthesis-failed"))
        /** A stop this app did not ask for; its own stops forget the utterance first. */
        override fun onStop(id: String, interrupted: Boolean) = tell(id, "error", over = true, "error" to JsonPrimitive("audio-busy"))

        private fun tell(name: String, type: String, over: Boolean, vararg more: Pair<String, JsonElement>) {
            main.post {
                val utterance = current?.takeIf { it.name == name } ?: return@post
                if (type == "boundary") utterance.words += 1
                if (over) { current = null; log(utterance, "$type after ${utterance.words} words") }
                utterance.page.said(event(utterance, type, *more))
                if (over) rest()
            }
        }
    }

    private const val TAG = "CardSpeech"
    private const val REST_MS = 700L
}
