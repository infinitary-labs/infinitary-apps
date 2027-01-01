package com.getinfinitary.app.journeys

import androidx.test.uiautomator.By
import androidx.test.uiautomator.Until
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.fail
import java.net.Socket
import java.net.URI

/**
 * What the two integrations journeys share: Settings → Integrations, the forms a step shows, and the person's browser,
 * which the test plays against the computer's stand-ins (tests/helpers/phoneIntegrations.ts), so nobody signs in to
 * anything real. The emulator has its own loopback address, so the phone catches a browser's return there itself.
 */
abstract class ConnectionStepsJourney : SubscriptionStepsJourney() {
    private val browserInstalled by lazy {
        "No activity found" !in device.executeShellCommand("cmd package resolve-activity --brief -a android.intent.action.VIEW -c android.intent.category.BROWSABLE -d http://127.0.0.1/")
    }

    protected fun connectionsState(): JSONObject = home("integrations-state", method = "GET")

    override fun asked(): List<String> = connectionsState().getJSONArray("asked").strings()

    /** The computer's own integrations, the phone's Google section aside. */
    protected fun rows(): List<String> = connectionsState().getJSONArray("rows").objects().map { it.getString("name") }

    protected fun openIntegrations() {
        tap(By.res("settings-button"))
        tapSettingsRow("settings-integrations")
        requireVisible(By.res("connections"), "the computer's integrations", 20_000)
    }

    protected fun closeIntegrations() {
        back()
        requireVisible(By.res("settings-integrations"), "Settings' list, back from Integrations")
        back()
        if (!waitForGone(By.res("settings-sheet"))) fail("Settings never closed\n${dump()}")
    }

    protected fun add(what: String) {
        settingsReveal(By.res("connection-add-$what").enabled(true), "$what, ready to add", 20_000)
        tap(By.res("connection-add-$what"))
        scrolledTo(By.res("sign-in-title"), "the steps for $what", 20_000)
    }

    protected fun open(name: String) {
        settingsReveal(By.res("connection-$name"), "$name's row", 20_000)
        tap(By.res("connection-$name"))
        scrolledTo(By.res("sign-in-remove"), "what this phone may do with $name", 20_000)
    }

    /** Fills one of the step's fields through its own set-text action, so no keyboard rises over its button. */
    protected fun fill(field: String, words: String) =
        withLatest("the $field field", find = { scrolledTo(By.res("sign-in-field-$field"), "the $field field") }) { it.text = words }

    /** Sends the form with its owner's yes; the computer then opens the sign-in's page, which the phone shows. */
    protected fun signIn(how: String = "send") {
        val pages = connectionsState().getInt("pages")
        press(how)
        confirm()
        eventually("The computer never opened the sign-in's page", 20_000) { connectionsState().getInt("pages") > pages }
        // A browser's first start can take longer than returnToApp waits, and would then cover the app later.
        if (browserInstalled && !device.wait(Until.gone(By.pkg(PACKAGE).depth(0)), 30_000)) fail("The sign-in's page never opened over the app\n${dump()}")
        returnToApp()
        scrolledTo(By.res("sign-in-waiting"), "that the sign-in waits for the browser", 20_000)
    }

    protected fun waits(name: String) {
        val words = By.textContains("Finish signing in to $name in your browser.")
        scrolledTo(By.res("sign-in-waiting").hasDescendant(words), "that $name waits for the browser", 20_000)
    }

    /** The person approves on the page: where the browser is sent back to, and the same return of another sign-in. */
    protected fun approve(): Pair<String, String> = home("integrations-approve").let { it.getString("address") to it.getString("other") }

    protected fun finish(name: String) {
        assertEquals("The page the browser ends on says it is signed in", 200, browse(approve().first))
        says("sign-in-title", "$name is connected on Test Mac mini.", 40_000)
        press("done")
        settingsReveal(By.res("connection-$name"), "$name's row", 20_000)
    }

    /**
     * The browser's request for the address the sign-in sent it back to, on this phone's own loopback address where the
     * app listens: the status the browser hears, or 0 where nothing listens.
     */
    protected fun browse(address: String): Int {
        val target = URI(address)
        val path = target.rawPath.ifEmpty { "/" } + (target.rawQuery?.let { "?$it" } ?: "")
        val socket = runCatching { Socket("127.0.0.1", target.port) }.getOrNull() ?: return 0
        return socket.use {
            it.soTimeout = 30_000
            val request = "GET $path HTTP/1.1\r\nHost: 127.0.0.1:${target.port}\r\nAccept: text/html\r\nConnection: close\r\n\r\n"
            it.getOutputStream().apply { write(request.toByteArray(Charsets.US_ASCII)); flush() }
            it.getInputStream().readBytes().toString(Charsets.UTF_8).substringBefore("\r\n").split(" ").getOrNull(1)?.toIntOrNull() ?: 0
        }
    }
}
