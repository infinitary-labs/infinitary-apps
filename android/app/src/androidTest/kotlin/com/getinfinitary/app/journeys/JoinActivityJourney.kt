package com.getinfinitary.app.journeys

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The `join-activity` part (scripts/android-test-plan.ts), what the iPhone's `testActivityAndCatchUp` checks: Activity
 * lists the computer's lines newest last, the empty stage is the crew alone with no pager, and a phone out of reach says
 * so once, offers Forget and Your computer from the reach line, then catches up with what changed meanwhile.
 *
 * Data: the join note, the review finding closed as the first join journey closes it, and a recorded report while away.
 * Completion: Activity shows the computer's lines newest last, and the phone catches up when it is back.
 */
@RunWith(AndroidJUnit4::class)
class JoinActivityJourney : Journey() {
    @Test fun showsActivityAndCatchesUp() {
        launchFresh()
        join()
        assertNotNull(cardTitle("Your phone is reading your Mac"))
        // The state the first join journey reached before Activity: the review finding read and put aside.
        home("review-finding")
        showCard("Review the phone connection finding")
        assertNotNull(waitForText("Review finding"))
        tap(By.res("card-aside"))
        assertNotNull(cardTitle("Your phone is reading your Mac"))
        val feed = state().getJSONArray("feed")
        val line = feed.getJSONObject(0).getString("text")
        tab("activity")
        assertNotNull("Activity shows the computer's first line", waitForText(line))
        // The newest line is the last row, as on a chat.
        assertEquals(feed.getJSONObject(feed.length() - 1).getString("text"), lastLine())
        picture("activity")
        tab("home")

        // The empty stage is the crew alone: no pager and no placeholder words.
        home("empty-cards")
        assertTrue("The stage empties", waitForGone(By.res("card-title")))
        assertFalse(exists(By.res("card-pager")))
        assertFalse(exists(By.text("No cards to read yet.")))
        home("stream-reset")
        assertNotNull(cardTitle("Your phone is reading your Mac"))

        // Out of reach is said once, with changes off, and a press on the reach line opens Your computer with Forget.
        home("offline")
        assertNotNull("The reach line says out of reach", waitFor(By.res("reach-line")))
        assertNotNull(cardTitle("Your phone is reading your Mac"))
        assertNotNull("Changes are off with the computer's name", waitForText("Changes are off until Test Mac mini is back."))
        picture("out-of-reach")
        tap(By.res("reach-line"))
        assertNotNull("Settings opens at Your computer", waitFor(By.res("computer-row")))
        assertNotNull("The computer offers Forget while out of reach", waitForText("Forget"))
        back()
        assertTrue(waitForGone(By.res("computer-row")))

        // Back in reach, the phone catches up on what changed while it could not hear.
        val change = home("change")
        home("online")
        reach()
        val title = change.getString("title")
        showCard(title)
        assertNotNull(cardTitle(title))
        picture("caught-up")
        tab("activity")
        val caughtUp = state().getJSONArray("feed")
        val newest = caughtUp.getJSONObject(caughtUp.length() - 1)
        assertNotNull("Activity holds the newest line", waitForText(newest.getString("text")))
        assertEquals(newest.getString("text"), lastLine())
        assertNotNull("Activity shows the computer's own task key", waitForText(newest.getString("taskKey")))
        // A press on a line shows its whole words.
        tap(By.text(newest.getString("text")))
        assertEquals(newest.getString("text"), requireVisible(By.res("activity-summary-text")).text)
        back()
        assertTrue(waitForGone(By.res("activity-summary-text")))
        // The key opens the task's record, and Back returns to Activity.
        device.findObjects(By.res("activity-key")).last().click()
        assertNotNull("The record opens", waitFor(By.res("task-record-title")))
        back()
        assertNotNull(waitFor(By.res("activity-pane")))
        // Activity runs to the foot, with no message box over it.
        assertFalse("Activity has no message box", exists(By.res("message-box")))
        val long = home("long-activity")
        assertNotNull("The newest line shows with no swipe", waitFor(By.textContains(long.getString("newest"))))
        tab("home")
    }

    private fun lastLine(): String? = device.findObjects(By.res("activity-text")).lastOrNull()?.text
}
