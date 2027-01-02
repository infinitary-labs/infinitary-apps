package com.getinfinitary.app.journeys

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The `integrations` part (scripts/android-test-plan.ts), what the iPhone's `testIntegrationsFromThePhone` checks: with no
 * computer window open, a person connects Notion and a server of their own in the phone's browser.
 *
 * Data: a test home whose secret store has no keyring yet, and stand-in services. Completion: the page holds every sign-in
 * while the computer still reads whether it can keep one, then says it cannot before one starts, and nothing is asked of
 * it; a keyring set up where the page says readies every sign-in with Settings left open; a question backed out of asks nothing; another sign-in's return is refused and the sign-in still waits; a cancelled
 * sign-in takes nothing, its own return included, and neither does one the computer ended, which says why; a return that
 * reaches the computer while the phone is away still connects, and the phone says so once it is back.
 */
@RunWith(AndroidJUnit4::class)
class IntegrationsJourney : ConnectionStepsJourney() {
    @Test fun connectsInABrowser() {
        launchFresh()
        join()
        home("empty-cards")
        setScreenLock()
        nowhereToKeep()
        setsUpKeyring()
        connectsNotion()
        cancels()
        endsThere()
        answersLate()
        assertEquals(listOf("Notion", "Notes"), rows())
        assertEquals("Each sign-in had its own yes", List(4) { "inf:integrations:add" }, asked())
    }

    private fun nowhereToKeep() {
        home("integrations-no-keyring")
        home("integrations-store-slow")
        openIntegrations()
        val checking = "Checking whether Test Mac mini can keep a sign-in…"
        settingsReveal(By.res("google-not-yet").text(checking), "that Google waits for the computer's answer", 20_000)
        assertFalse("Google waits for the computer's answer", settingsReveal(By.res("google-set-up"), "Google's setup").isEnabled)
        settingsReveal(By.res("connections-blocked").text(checking), "that the computer is still asked", 20_000)
        for (what in listOf("notion", "mcp"))
            assertFalse("$what waits for the computer's answer", settingsReveal(By.res("connection-add-$what"), what, 20_000).isEnabled)
        picture("integrations-store-checking")
        home("integrations-store-answers")
        settingsReveal(By.res("google-not-yet").text("Test Mac mini cannot keep a sign-in yet"), "that Google waits for that", 20_000)
        assertFalse("Google is not offered yet", settingsReveal(By.res("google-set-up"), "Google's setup").isEnabled)
        settingsReveal(By.res("connections-blocked").textContains("The secret store on Test Mac mini has no keyring yet, so it cannot keep a sign-in. Set one up in Settings → Secrets approvals."), "why no sign-in can be kept", 20_000)
        val notion = settingsReveal(By.res("connection-add-notion").hasDescendant(By.text("Test Mac mini cannot keep a sign-in yet")), "that Notion waits for that")
        assertFalse("Notion is not offered yet", notion.isEnabled)
        picture("integrations-no-keyring")
        assertEquals(emptyList<String>(), asked())
    }

    /** Where the page sends the person: Secrets approvals, then back, with Settings open all along. */
    private fun setsUpKeyring() {
        back()
        requireVisible(By.res("settings-integrations"), "Settings' list, back from Integrations")
        showThisPhoneSide()
        settingsReveal(By.res("settings-approvals"), "Secrets approvals").tapWhenStill()
        for (field in listOf("keyring-password", "keyring-again")) {
            requireVisible(By.res(field), field, 20_000)
            put(field, "invented-phone-keyring")
        }
        eventually("Set up keyring never took a press", 20_000) { device.findObject(By.res("keyring-send"))?.isEnabled == true }
        settingsReveal(By.res("keyring-send"), "Set up keyring").tapWhenStill()
        answerScreenLock()
        if (!waitForGone(By.res("keyring-password"), 20_000)) fail("The keyring was never set up\n${dump()}")
        back()
        settingsReveal(By.res("settings-side-computer"), "the switch's First mate side").tapWhenStill()
        tapSettingsRow("settings-integrations")
        settingsReveal(By.res("connection-add-notion").enabled(true), "Notion, ready to add with Settings left open", 20_000)
        if (!waitForGone(By.res("connections-blocked"), 5_000)) fail("The page still says no sign-in can be kept\n${dump()}")
        assertFalse("Google waits no more", exists(By.res("google-not-yet")))
        picture("integrations-keyring-set-up")
    }

    private fun connectsNotion() {
        add("notion")
        says("sign-in-title", "Add Notion")
        looks("integrations-notion", "sign-in-title")
        press("send")
        cancelScreenLock()
        says("sign-in-problem", "Not confirmed. Nothing was changed.")
        assertEquals(emptyList<String>(), asked())

        signIn()
        waits("Notion")
        says("sign-in-foot", "Test Mac mini finishes the sign-in and keeps it. This phone keeps nothing.")
        picture("integrations-waiting")
        val (address, other) = approve()
        assertNotEquals("Another sign-in's return is refused", 200, browse(other))
        waits("Notion")
        assertEquals(emptyList<String>(), rows())
        assertEquals(200, browse(address))
        says("sign-in-title", "Notion is connected on Test Mac mini.", 40_000)
        picture("integrations-connected")
        press("done")
        settingsReveal(By.res("connection-Notion"), "Notion's row", 20_000)
    }

    private fun cancels() {
        val own = connectionsState().getString("own")
        add("mcp")
        fill("name", "Notes")
        fill("runs", own)
        signIn()
        val (address, _) = approve()
        press("cancel")
        assertEquals("The form keeps what was typed", own, scrolledTo(By.res("sign-in-field-runs"), "the form again", 20_000).text)
        eventually("The computer still waits for a cancelled sign-in", 20_000) { connectionsState().isNull("waiting") }
        assertNotEquals("The phone takes no return of a cancelled sign-in", 200, browse(address))
        assertNotEquals("Nor does the computer", 200, home("integrations-bring-back").getInt("status"))
        assertEquals(listOf("Notion"), rows())
    }

    /** A window on the computer ends the sign-in while its page is still open in the phone's browser. */
    private fun endsThere() {
        val own = connectionsState().getString("own")
        signIn()
        val (address, _) = approve()
        home("integrations-stop")
        says("sign-in-problem", "The sign-in was cancelled.")
        picture("integrations-ended")
        assertNotEquals("The phone takes no return of a sign-in that ended", 200, browse(address))
        assertNotEquals("Nor does the computer", 200, home("integrations-bring-back").getInt("status"))
        assertEquals(listOf("Notion"), rows())
        press("retry")
        assertEquals("Trying again starts from what was typed", own, scrolledTo(By.res("sign-in-field-runs"), "the form again", 20_000).text)
    }

    private fun answersLate() {
        signIn()
        approve()
        home("offline")
        says("sign-in-line-0", "Test Mac mini is out of reach.", OUT_OF_REACH_MS)
        picture("integrations-out-of-reach")
        assertEquals(200, home("integrations-bring-back").getInt("status"))
        home("online")
        says("sign-in-title", "Notes is connected on Test Mac mini.", 40_000)
        press("done")
        settingsReveal(By.res("connection-Notes"), "the server's row", 20_000)
    }
}
