package com.getinfinitary.app

import android.app.Application
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import com.getinfinitary.kit.PhoneCallAudio
import com.getinfinitary.kit.PhoneCallOutput
import com.getinfinitary.kit.PhoneContract
import com.getinfinitary.kit.PhoneMessages
import com.getinfinitary.kit.PhoneRequest
import com.getinfinitary.kit.PhoneSession
import com.getinfinitary.kit.PhoneSpokenField
import com.getinfinitary.kit.StandInComputer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The microphone in the small box beside a card's pager (docs/android/dictation.md): the box has
 * room for one button, its hint stays whole, and listening takes the whole row. `DictationJourney` speaks into every field.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = Application::class, sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class DictationScreensTest : PhoneScreenFixture() {
    @After fun ownSoundAgain() { phoneCallSound = ::PhoneCallSound }

    private fun bounds(tag: String) = compose.onNode(hasTestTag(tag), useUnmergedTree = true).getBoundsInRoot()

    /** The message box's own: a card's reply beside it offers one too. */
    private val inBox = hasTestTag("dictate") and hasAnyAncestor(hasTestTag("message-box"))
    private fun offered() = compose.onAllNodes(inBox, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()

    /** The session of a computer that writes a phone's words, with [calls] offered too. */
    private fun home(dark: Boolean = false, calls: Boolean = false, pill: Boolean = true): PhoneSession {
        phoneCallSound = { _, _ -> Silence }
        val computer = StandInComputer(
            mapOf(PhoneRequest.`phoneDictation`.raw to StandInComputer.json(mapOf("offered" to true, "model" to mapOf("ready" to true))))
                + if (calls) CallScreensTest.OFFERS else emptyMap(),
        )
        val session = inReach(computer, dark, changes = listOfNotNull(PhoneContract.phoneDictation, PhoneContract.callsOffered.takeIf { calls }))
        until { computer.answer(); session.dictation.shown.value.view.offered && session.homeOffersCalls.value == calls && showing("card-pager-pill") == pill && (calls || offered()) }
        return session
    }

    private fun smallBox(look: String, dark: Boolean = false) {
        val session = home(dark)
        assertTrue("The small box holds the microphone", offered() && !showing("call-start"))
        // A hint too long for what the button leaves takes its shorter form.
        val hint = listOf(PhoneMessages.`phoneComposerAskPlaceholder`(), PhoneMessages.`shellPromptMessageShortest`())
            .single { compose.onAllNodesWithText(it, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        picture("dictation-small-box-$look")
        assertFalse("Its hint is whole: $hint", wordsCut(hint))

        compose.onNode(inBox, useUnmergedTree = true).performClick()
        until { showing("dictation-row") }
        assertEquals(PhoneSpokenField.Message, session.dictation.shown.value.listening)
        assertFalse("Listening takes the whole row", showing("card-pager-pill"))
        val row = bounds("message-box")
        for (tag in listOf("dictation-cancel", "dictation-finish", "dictation-send")) {
            val button = bounds(tag)
            assertTrue("$tag is whole in the row: $button, $row", button.left >= row.left && button.right <= row.right && button.bottom <= row.bottom)
        }
        picture("dictation-listening-box-$look")

        compose.onNodeWithTag("dictation-finish").performClick()
        until { !showing("dictation-row") }
        until { showing("card-pager-pill") && offered() }
    }

    @Test fun theSmallBox() = smallBox("light")
    @Test @Config(qualifiers = "+night") fun theSmallBoxInDark() = smallBox("dark", dark = true)
    @Test @Config(qualifiers = "+ar") fun theSmallBoxInArabic() = smallBox("arabic")
    @Test @Config(qualifiers = "+de") fun theSmallBoxInGerman() = smallBox("german")

    /** At this size the pager stands over the box, which has the whole row. */
    @Test @Config(fontScale = 2.0f) fun theBoxAtTwiceTheTextSize() {
        home(pill = false)
        val button = compose.onNode(inBox, useUnmergedTree = true).getBoundsInRoot()
        val row = bounds("message-box")
        assertTrue("The microphone is whole in the box: $button, $row", button.left >= row.left && button.right <= row.right)
        picture("dictation-box-text-200")
    }

    /** The small box has room for one button, and Call is it. */
    @Test fun callKeepsTheSmallBox() {
        home(calls = true)
        assertTrue("The small box holds Call alone", showing("call-start") && !offered())
        picture("dictation-small-box-call-light")
    }

    /** "Hide the microphone where the computer cannot dictate": one from before the change is not asked, whatever it would answer. */
    @Test fun aComputerFromBeforeTheChangeOffersNoMicrophone() {
        val computer = StandInComputer(mapOf(PhoneRequest.`phoneDictation`.raw to StandInComputer.json(mapOf("offered" to true, "model" to mapOf("ready" to true)))))
        val session = inReach(computer, changes = emptyList())
        until { computer.answer(); showing("card-pager-pill") }
        computer.answer()
        compose.waitForIdle()
        assertTrue("An older computer was asked about speech", asked(computer, PhoneRequest.`phoneDictation`).isEmpty())
        assertFalse(session.dictation.shown.value.view.offered)
        assertTrue("No microphone stands on the screen", !showing("dictate"))
    }

    private object Silence : PhoneCallAudio {
        override suspend fun allowed() = true
        override suspend fun start(hear: (FloatArray) -> Unit, lost: () -> Unit, played: (PhoneCallOutput) -> Unit) {}
        override fun play(pcm: ByteArray, reply: String?) {}
        override fun played(reply: String) = null
        override fun cut() {}
        override fun stop() {}
        override val speaking = false
        override val level = 0.0
    }
}
