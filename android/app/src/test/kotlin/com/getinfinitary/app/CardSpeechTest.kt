package com.getinfinitary.app

import android.app.Application
import android.media.AudioManager
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.Voice
import android.view.View
import androidx.test.core.app.ApplicationProvider
import com.getinfinitary.kit.get
import com.getinfinitary.kit.list
import com.getinfinitary.kit.text
import kotlinx.serialization.json.JsonElement
import org.junit.After
import org.junit.Before
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadows.ShadowTextToSpeech
import java.util.Locale

/**
 * The voice a card's reader borrows from the phone (`CardSpeech`), as the approved plan for reading cards aloud on
 * Android set it: only installed voices that need no network, so a card's words stay on the phone, and the reading
 * stops when a call takes the sound or the card leaves the front, with the screen kept on only while it reads. The
 * independent review of that change added what a lost engine, a refused voice and a trip away from the app must do.
 */
@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [35], shadows = [FaultyTextToSpeech::class])
class CardSpeechTest {
    private val context = ApplicationProvider.getApplicationContext<Application>()

    private inner class Reader(override val card: String) : CardSpeech.Page {
        override val screen = View(context)
        val heard = mutableListOf<JsonElement>()
        val errors get() = heard.mapNotNull { it["error"].text }
        override fun said(event: JsonElement) { heard += event }
    }

    @Before fun sound() { FaultyTextToSpeech.refusesVoices = false }

    @After fun letGo() = CardSpeech.shutdown()

    private fun voice(name: String, locale: Locale, network: Boolean = false, installed: Boolean = true) = Voice(
        name, locale, Voice.QUALITY_NORMAL, Voice.LATENCY_NORMAL, network,
        if (installed) emptySet() else setOf(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED),
    ).also(ShadowTextToSpeech::addVoice)

    private fun engineStarts(): ShadowTextToSpeech {
        val engine = shadowOf(ShadowTextToSpeech.getLastTextToSpeechInstance())
        engine.onInitListener.onInit(TextToSpeech.SUCCESS)
        shadowOf(Looper.getMainLooper()).idle()
        return engine
    }

    @Test fun onlyVoicesThatStayOnThePhoneAreOfferedAndUsed() {
        voice("on-phone", Locale.US)
        voice("over-network", Locale.US, network = true)
        voice("not-installed", Locale.UK, installed = false)
        val reader = Reader("card")
        CardSpeech.voices(context, reader)
        engineStarts()
        assertEquals(listOf("on-phone"), reader.heard.single()["voices"].list.map { it["voiceURI"].text })

        // A card's script may name any voice; one that would send its words away is not used.
        CardSpeech.speak(context, reader, 1, "The boat can leave.", "over-network", "en", 1.0)
        assertEquals("on-phone", shadowOf(ShadowTextToSpeech.getLastTextToSpeechInstance()).currentVoice.name)
    }

    @Test fun aCallThatTakesTheSoundStopsTheReading() {
        voice("on-phone", Locale.US)
        val reader = Reader("card")
        CardSpeech.speak(context, reader, 1, "The boat can leave.", null, "en", 2.0)
        assertTrue(reader.screen.keepScreenOn)
        val audio = context.getSystemService(AudioManager::class.java)
        shadowOf(audio).lastAudioFocusRequest.listener.onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT)
        shadowOf(Looper.getMainLooper()).idle()
        // `audio-busy` and not `interrupted`, which the card's reader ignores and would go on offering Pause.
        assertEquals(listOf("audio-busy"), reader.errors)
        assertFalse(reader.screen.keepScreenOn)
        assertEquals(emptyList<String>(), engineStarts().spokenTextList)
    }

    @Test fun onlyTheCardThatLeavesTheFrontStopsItsReading() {
        voice("on-phone", Locale.US)
        val reader = Reader("card")
        CardSpeech.speak(context, reader, 1, "The boat can leave.", null, "en", 1.0)
        CardSpeech.interrupt("another-card")
        assertEquals(emptyList<String>(), reader.errors)
        assertTrue(reader.screen.keepScreenOn)
        CardSpeech.interrupt("card")
        assertEquals(listOf("audio-busy"), reader.errors)
        assertFalse(reader.screen.keepScreenOn)
    }

    @Test fun anEngineThatEndedIsReplacedAtTheNextPress() {
        voice("on-phone", Locale.US)
        val reader = Reader("card")
        CardSpeech.speak(context, reader, 1, "The boat can leave.", null, "en", 1.0)
        (engineStarts() as FaultyTextToSpeech).ended = true
        CardSpeech.speak(context, reader, 2, "The tide is in.", null, "en", 1.0)
        assertEquals(listOf("The tide is in."), engineStarts().spokenTextList)
        assertEquals(emptyList<String>(), reader.errors)
    }

    @Test fun nothingIsReadInAVoiceTheEngineRefused() {
        voice("on-phone", Locale.US)
        FaultyTextToSpeech.refusesVoices = true
        val reader = Reader("card")
        CardSpeech.speak(context, reader, 1, "The boat can leave.", null, "en", 1.0)
        assertEquals(emptyList<String>(), engineStarts().spokenTextList)
        assertEquals(listOf("voice-unavailable"), reader.errors)
    }

    @Test fun aCardStillWaitingForVoicesHearsThemAfterTheAppWasAway() {
        voice("on-phone", Locale.US)
        val waiting = Reader("card")
        CardSpeech.voices(context, waiting)
        CardSpeech.shutdown()
        CardSpeech.voices(context, Reader("another-card"))
        engineStarts()
        assertEquals(listOf("on-phone"), waiting.heard.single()["voices"].list.map { it["voiceURI"].text })
    }
}

/** An engine that can end while the app holds it, as after an update, or refuse the voice it is given. */
@Implements(TextToSpeech::class)
class FaultyTextToSpeech : ShadowTextToSpeech() {
    var ended = false

    @Implementation public override fun getVoices(): Set<Voice>? = if (ended) null else super.getVoices()

    @Implementation public override fun setVoice(voice: Voice): Int = if (refusesVoices) TextToSpeech.ERROR else super.setVoice(voice)

    companion object {
        var refusesVoices = false
    }
}
