package com.getinfinitary.app.journeys

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The `cards-keyboard-tap` part (scripts/android-test-plan.ts): with the reply keyboard up and text typed, the first
 * tap on an off button (Settings, which works only on a computer) puts the keyboard away and answers nothing, as on
 * every choice. It runs on `phone-mid` alone: a 320 by 640 screen leaves Settings, which follows the reply field, a few
 * pixels high above the raised keyboard, and a drag to reach it puts the keyboard away (docs/android.md, "Home"), so
 * the tap is set up with Settings already in view and never scrolled.
 *
 * Data: the disposable test home's computer-choices card. Completion: the computer records no choice from the tap.
 */
@RunWith(AndroidJUnit4::class)
class CardsKeyboardTapJourney : Journey() {
    @Test fun firstTapOnAnOffButtonOnlyPutsTheKeyboardAway() {
        assertEquals("This part runs on the phone-mid shape only", "phone-mid", argument("shape"))
        launchFresh()
        join()
        cardTitle("Your phone is reading your Mac")
        val title = home("computer-choices-card", body = """{"number":1}""").getString("title")
        showCard(title)
        val wholeHeight = requireVisible(By.res("card-action-settings"), "Settings before the keyboard rises").visibleBounds.height()
        val reply = requireVisible(By.res("card-reply"), "the reply field")
        val writes = actWrites()
        reply.tapWhenStill()
        assertTrue("No keyboard came for the card's field\n${dump()}", CardNodes.waitUntil(WAIT_MS) { CardNodes.keyboard(instrumentation) != null })
        device.executeShellCommand("input text Later")
        val keyboardTop = requireNotNull(CardNodes.keyboard(instrumentation)) { "The keyboard went away before the tap\n${dump()}" }.top
        val raised = requireVisible(By.res("card-action-settings"), "Settings above the raised keyboard")
        assertTrue("Settings is cut off by the keyboard\n${dump()}", raised.visibleBounds.let { it.height() >= wholeHeight && it.bottom <= keyboardTop })
        assertEquals("The text typed before the tap", "Later", requireVisible(By.res("card-reply"), "the reply field").text)
        raised.tapWhenStill()
        assertTrue("The tap did not put the keyboard away\n${dump()}", CardNodes.waitUntil(WAIT_MS) { CardNodes.keyboard(instrumentation) == null })
        requireAbsent(By.res("change-notice"), "The tap that puts the keyboard away answers nothing")
        assertEquals("A choice only the computer makes is never sent", writes, actWrites())
    }

    private fun actWrites(): Int {
        val calls = home("card-state", method = "GET").getJSONArray("calls")
        return (0 until calls.length()).count { calls.getJSONObject(it).optString("channel") == "inf:cards:act" }
    }
}
