package com.getinfinitary.app.journeys

import android.content.ClipboardManager
import android.view.KeyEvent
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The `integrations-manage` part (scripts/android-test-plan.ts), what the iPhone's `testManageIntegrationsFromThePhone`
 * checks: a person connects Slack and X through apps of their own and Discord with its bot's token, then reads what each
 * may do, signs in again and disconnects.
 *
 * Data: a test home and stand-in services that take one app, and one token, each. Completion: each app step shows the
 * value to copy; the typed secrets are nowhere on the phone; a token whose owner said no is never sent; a refused token
 * says so; what Discord may do without asking follows the computer and is never asked to change; a lapsed Slack signs in
 * again; X is gone once disconnected; a computer without this change is named as the one to update.
 */
@RunWith(AndroidJUnit4::class)
class IntegrationsManageJourney : ConnectionStepsJourney() {
    @Test fun managesIntegrations() {
        launchFresh()
        join()
        home("empty-cards")
        setScreenLock()
        home("integrations-own-app-port")
        openIntegrations()
        slackAndX()
        discord()
        rulesShown()
        signsInAgain()
        disconnects()
        assertEquals(
            "Every change had its own yes, and no rule was asked to change",
            listOf("add", "add", "discord", "discord", "sign-in-again", "remove").map { "inf:integrations:$it" }, asked(),
        )
        closeIntegrations()

        home("integrations-older-home")
        openIntegrations()
        if (!waitForGone(By.res("connection-add-notion"), OUT_OF_REACH_MS)) fail("An older computer still takes a sign-in from here\n${dump()}")
        settingsReveal(By.res("connections-unable").text("Update Infinitary on Test Mac mini to make changes."), "which one to update", 40_000)
        picture("integrations-older-computer")
    }

    private fun slackAndX() {
        val values = connectionsState()
        val slack = values.getJSONObject("slack")
        add("slack")
        says("sign-in-how-0-value", "\"display_information\"")
        scrolledTo(By.res("sign-in-how-0-link"), "Slack's page")
        looks("integrations-slack", "sign-in-how-0")
        fill("clientId", slack.getString("id"))
        assertFalse("Slack's app needs its secret too", scrolledTo(By.res("sign-in-send"), "Connect").isEnabled)
        fill("clientSecret", slack.getString("secret"))
        signIn()
        finish("Slack")

        val address = values.getString("back")
        add("x")
        assertEquals(address, scrolledTo(By.res("sign-in-how-1-value"), "the address X's app returns to").text)
        press("how-1-copy")
        assertEquals("Copy takes exactly the address", address, copied())
        picture("integrations-x")
        fill("clientId", values.getJSONObject("x").getString("id"))
        signIn()
        finish("X")
    }

    private fun discord() {
        val before = asked()
        add("discord")
        fill("token", connectionsState().getString("discord"))
        press("send")
        cancelScreenLock()
        says("sign-in-problem", "Not confirmed. Nothing was changed.")
        assertFalse("The form keeps no token after a no", scrolledTo(By.res("sign-in-send"), "Connect").isEnabled)
        assertEquals("A no sends the computer nothing", before, asked())

        fill("token", "not-the-token")
        press("send")
        confirm()
        says("sign-in-problem", "Discord refused that token.", 30_000)
        press("retry")
        fill("token", connectionsState().getString("discord"))
        picture("integrations-discord")
        press("send")
        confirm()
        says("sign-in-title", "Discord is connected on Test Mac mini.", 40_000)
        press("done")
        for (typed in listOf(connectionsState().getJSONObject("slack").getString("secret"), connectionsState().getString("discord"))) {
            assertEquals("The phone saves no key typed into a sign-in", "", device.executeShellCommand("run-as $PACKAGE grep -rlF $typed .").trim())
        }
        assertTrue("The app's own files were read", device.executeShellCommand("run-as $PACKAGE ls").contains("files"))
    }

    /** What Discord may do without asking, reached by a hardware keyboard alone, before and after a window changes it. */
    private fun rulesShown() {
        pressByKeyboard("connection-Discord")
        scrolledTo(By.res("sign-in-remove"), "what this phone may do with Discord", 20_000)
        pressByKeyboard("sign-in-rule-reads")
        scrolledTo(By.res("sign-in-rule-reads").hasDescendant(By.text("Asks you")), "that reads ask first")
        scrolledTo(By.text("List the bot's servers"), "the group's actions, once opened")
        says("sign-in-rules-note", "Change these in Settings → Integrations, in Infinitary on a computer.")
        looks("integrations-rules", "sign-in-rule-reads")
        device.pressKeyCode(KeyEvent.KEYCODE_ESCAPE)
        if (!waitForGone(By.res("sign-in-title"), 10_000)) fail("The steps stayed after Escape\n${dump()}")
        home("integrations-rule")
        open("Discord")
        scrolledTo(By.res("sign-in-rule-reads").hasDescendant(By.text("Always allowed")), "the computer's new rule", 20_000)
        closeSteps()
    }

    private fun signsInAgain() {
        home("integrations-lapse")
        settingsReveal(By.res("connection-Slack").hasDescendant(By.textContains("needs a sign-in again")), "that Slack signed out", 40_000)
        picture("integrations-lapsed")
        open("Slack")
        signIn("again")
        finish("Slack")
        val slack = connectionsState().getJSONArray("rows").objects().first { it.getString("name") == "Slack" }
        assertEquals("ok", slack.getString("health"))
    }

    private fun disconnects() {
        open("X")
        press("remove")
        scrolledTo(By.res("sign-in-remove-yes"), "the question before disconnecting")
        picture("integrations-remove")
        press("cancel")
        scrolledTo(By.res("sign-in-remove"), "X's own step again")
        press("remove")
        press("remove-yes")
        confirm()
        says("sign-in-line-0", "X keeps your app's access until you remove it in X's settings.", 30_000)
        press("done")
        if (!waitForGone(By.res("connection-X"), 20_000)) fail("X's row stayed after disconnecting\n${dump()}")
        assertEquals(listOf("Discord", "Slack"), rows())
    }

    private fun copied(): String? {
        var words: String? = null
        instrumentation.runOnMainSync {
            words = instrumentation.targetContext.getSystemService(ClipboardManager::class.java)?.primaryClip?.getItemAt(0)?.text?.toString()
        }
        return words
    }
}
