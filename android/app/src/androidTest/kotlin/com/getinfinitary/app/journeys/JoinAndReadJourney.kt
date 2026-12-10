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
 * The `join-read` part (scripts/android-test-plan.ts), what the iPhone's `testJoinAndRead` checks: a link that names a
 * different computer is refused with nothing sent; the typed link joins; the first mate's card and a review finding are
 * read; the computer lists the phone as a viewing Android phone; Settings opens at Your computer through the keyboard and
 * the bar; the system's font scale grows a card's words; and an idle phone keeps its one connection.
 *
 * Data: the disposable test home's join card and a review finding. Completion: the phone reads both cards and its own
 * Settings and keeps its connection when idle or streamed to.
 */
@RunWith(AndroidJUnit4::class)
class JoinAndReadJourney : Journey() {
    // One test: the join link works once, so the steps below read the one home the first step joined.
    @Test fun joinsAndReads() {
        joinAndReadTheCards()
        growWithTheSystemFontScale()
        keepOneConnectionWhenIdleOrStreamedTo()
    }

    private fun joinAndReadTheCards() {
        launchFresh()
        assertNotNull(waitForText("Welcome aboard Infinitary"))
        submitLink(linkFrom("wrong-link"), typed = true)
        assertNotNull("A wrong link says so", waitForText("This is not the computer your link names. Nothing was sent."))
        assertEquals("A refused link joins nothing", 0, state().getJSONArray("devices").length())
        picture("wrong-mac")

        // The typed join, so a pasted link's whole way in stays checked.
        join(typed = true)
        assertNotNull(cardTitle("Your phone is reading your Mac"))

        // The review finding: the first mate's card is its own, so its head carries no task key.
        home("review-finding")
        showCard("Review the phone connection finding")
        assertNotNull(waitForText("Review finding"))
        assertFalse(exists(By.text("Check the phone connection")))
        assertNotNull("The body reads", waitForText("The review needs your choice on the Mac."))
        assertNotNull("A native choice sits at the card's foot", waitFor(By.res("card-action-keep")))
        picture("review-finding")
        tap(By.res("card-aside"))
        assertNotNull(cardTitle("Your phone is reading your Mac"))

        val devices = state().getJSONArray("devices")
        assertEquals(1, devices.length())
        assertEquals("view", devices.getJSONObject(0).getString("kind"))
        assertEquals("android", devices.getJSONObject(0).getString("system"))
        assertFalse("A phone that only reads offers no Merge", exists(By.text("Merge")))
        assertNotNull(waitForText("This card belongs to the disposable test home."))
        picture("cards")

        // Settings: the bar's leading button opens the list, whose first row is Your computer.
        tap(By.res("settings-button"))
        assertNotNull(waitFor(By.res("settings-sheet")))
        assertNotNull(waitForText("Test Mac mini · Live"))
        assertNotNull("The list says the saved theme", waitForText("Theme: Device"))
        tap(By.res("settings-computer"))
        assertNotNull(waitFor(By.res("computer-row")))
        assertNotNull(waitForText("Test Mac mini"))
        assertNotNull("Your computer says its reach", waitForText("Live"))
        assertNotNull("The route reached is an address on this phone's side of the reverse", waitFor(By.textStartsWith("127.0.0.1:")))
        assertNotNull(waitFor(By.res("computer-leave")))
        picture("computer-details")
        tap(By.res("settings-back"))
        tap(By.res("settings-appearance"))
        assertNotNull(waitFor(By.res("phone-theme")))
        tap(By.res("settings-back"))
        assertNotNull("The version is on the list", waitFor(By.res("settings-version")))
        back()
        assertTrue("Settings closes", waitForGone(By.res("settings-sheet")))
        assertTrue("Home is the lit tab", waitFor(By.res("tab-home")) != null)
    }

    private fun growWithTheSystemFontScale() {
        val words = waitForText("This card belongs to the disposable test home.")!!
        val standard = words.visibleBounds.height()
        try {
            device.executeShellCommand("settings put system font_scale 1.5")
            val grown = device.wait(androidx.test.uiautomator.Until.findObject(By.text("This card belongs to the disposable test home.")), WAIT_MS)!!
            val end = System.currentTimeMillis() + WAIT_MS
            while (grown.visibleBounds.height() <= standard && System.currentTimeMillis() < end) Thread.sleep(250)
            assertTrue("At 150% the card's words grow past ${standard}px", waitFor(By.text("This card belongs to the disposable test home."))!!.visibleBounds.height() > standard)
            tap(By.res("settings-button"))
            assertNotNull("Settings stays pressable at the largest size", waitFor(By.res("settings-sheet")))
            back()
            assertTrue(waitForGone(By.res("settings-sheet")))
        } finally {
            device.executeShellCommand("settings put system font_scale 1.0")
        }
    }

    private fun keepOneConnectionWhenIdleOrStreamedTo() {
        // No product traffic for longer than both former pairing deadlines.
        val idle = home("idle")
        assertEquals("An idle phone keeps its existing connection", idle.getJSONObject("before").getInt("connections"), idle.getJSONObject("after").getInt("connections"))
        val stream = home("stream")
        assertNotNull(waitForText("Streaming finished"))
        val streamed = readings()
        assertEquals("Streaming does not change Activity", stream.getJSONObject("before").getInt("feed"), streamed.getInt("feed"))
        assertEquals("The push already carries the card snapshot", stream.getJSONObject("before").getInt("cards"), streamed.getInt("cards"))
        home("stream-reset")
        assertNotNull(cardTitle("Your phone is reading your Mac"))
    }
}
