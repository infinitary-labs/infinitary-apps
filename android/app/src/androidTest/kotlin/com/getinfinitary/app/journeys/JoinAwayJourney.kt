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
 * The `join-away` part (scripts/android-test-plan.ts), what the iPhone's `testAwayLeaveAndRemoved` checks: a short trip
 * away keeps the same connection and the phone returns in reach with what changed; Leave and Forget ask first and clear
 * the join; a phone the computer removes is told so after two authenticated refusals and no more, and joins again.
 *
 * Data: changes the home makes while the app is away, and its removal of the phone. Completion: the phone returns in
 * reach with what changed, leaves and forgets on request, and rejoins after each.
 */
@RunWith(AndroidJUnit4::class)
class JoinAwayJourney : Journey() {
    @Test fun awayLeaveAndRemoved() {
        launchFresh()
        join()
        assertNotNull(cardTitle("Your phone is reading your Mac"))
        // A short trip away keeps the same connection, and the phone comes back in reach with what changed meanwhile.
        val beforeTrip = readings().getInt("connections")
        device.pressHome()
        val whileAway = home("change")
        launch()
        reach()
        assertFalse("No out-of-reach line shows on the return", exists(By.res("reach-line")))
        assertEquals("The short trip made no new connection", beforeTrip, readings().getInt("connections"))
        val title = whileAway.getString("title")
        showCard(title)
        assertNotNull(cardTitle(title))
        home("seen-wait", body = title)

        // Leave asks first, and Keep it leaves the join as it was.
        tap(By.res("settings-button"))
        tap(By.res("settings-computer"))
        tap(By.res("computer-leave"))
        assertNotNull("Leave asks first", waitForText("Keep it"))
        tap(By.text("Keep it"))
        assertTrue(waitForGone(By.text("Keep it")))
        tap(By.res("computer-leave"))
        tap(By.res("computer-leave-confirm"))
        assertNotNull("Leaving returns to the join screen", waitFor(By.res("join-paste"), REACH_MS))
        assertEquals(0, state().getJSONArray("devices").length())
        join()

        // A computer that cannot answer must not keep the phone joined forever: Forget replaces Leave.
        home("offline")
        tap(By.res("settings-button"))
        tap(By.res("settings-computer"))
        assertNotNull("Forget stands where Leave stood", waitForText("Forget"))
        tap(By.res("computer-leave"))
        assertNotNull(waitForText("Keep it"))
        picture("forget-confirmation")
        tap(By.res("computer-leave-confirm"))
        assertNotNull(waitFor(By.res("join-paste")))
        device.executeShellCommand("am force-stop $PACKAGE")
        launch()
        assertNotNull("Forgotten stays forgotten after a relaunch", waitFor(By.res("join-paste")))
        picture("forgotten")
        assertEquals("Forgetting locally does not claim the computer removed the phone", 1, state().getJSONArray("devices").length())
        home("online")
        join() // A fresh link reuses the identity still listed on this computer

        // Removal: the computer drops the phone and the phone says so.
        home("remove")
        assertNotNull(waitForText("Removed from your computer", REACH_MS))
        picture("removed")
        tap(By.res("join-again"))
        assertNotNull(waitFor(By.res("join-paste")))
        // Two genuine refusals separated by an unreachable address still prove removal.
        submitLink(linkFrom("link-with-unreachable"))
        reach()
        device.pressHome()
        home("link") // Keep the real home listening after its final phone is removed.
        val removed = home("remove")
        launch()
        assertNotNull(waitForText("Removed from your computer", REACH_MS))
        val after = readings()
        val before = removed.getJSONObject("before")
        fun since(reading: String) = after.getInt(reading) - before.getInt(reading)
        assertEquals("Two authenticated refusals, and no more, prove removal", 2, since("refusals"))
        assertEquals("Removal survives a stalled handshake between refusals", since("homeAttempts"), since("stalledConnections"))
        tap(By.res("join-again"))
        assertNotNull(waitFor(By.res("join-paste")))
    }
}
