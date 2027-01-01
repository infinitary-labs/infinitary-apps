package com.getinfinitary.app.journeys

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The `integrations` part (scripts/android-test-plan.ts), what the iPhone's `testIntegrationsFromThePhone` checks: with no
 * computer window open, a person connects Notion and a server of their own in the phone's browser.
 *
 * Data: a test home whose secret store has no keyring yet, and stand-in services. Completion: the page says the computer
 * cannot keep a sign-in before one starts, and nothing is asked of it; a question backed out of asks nothing; another
 * sign-in's return is refused and the sign-in still waits; a cancelled sign-in takes nothing, its own return included; a
 * return that reaches the computer while the phone is away still connects, and the phone says so once it is back.
 */
@RunWith(AndroidJUnit4::class)
class IntegrationsJourney : ConnectionStepsJourney() {
    @Test fun connectsInABrowser() {
        launchFresh()
        join()
        home("empty-cards")
        nowhereToKeep()
        setScreenLock()
        connectsNotion()
        cancels()
        answersLate()
        assertEquals(listOf("Notion", "Notes"), rows())
        assertEquals("Each sign-in had its own yes", List(3) { "inf:integrations:add" }, asked())
    }

    private fun nowhereToKeep() {
        home("integrations-no-keyring")
        openIntegrations()
        settingsReveal(By.res("google-not-yet").text("Test Mac mini cannot keep a sign-in yet"), "that Google waits for that", 20_000)
        assertFalse("Google is not offered yet", settingsReveal(By.res("google-set-up"), "Google's setup").isEnabled)
        settingsReveal(By.res("connections-blocked").textContains("The secret store on Test Mac mini has no keyring yet, so it cannot keep a sign-in. Choose Set up keyring"), "why no sign-in can be kept", 20_000)
        val notion = settingsReveal(By.res("connection-add-notion").hasDescendant(By.text("Test Mac mini cannot keep a sign-in yet")), "that Notion waits for that")
        assertFalse("Notion is not offered yet", notion.isEnabled)
        picture("integrations-no-keyring")
        assertEquals(emptyList<String>(), asked())
        closeIntegrations()
        home("integrations-keyring")
        openIntegrations()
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
