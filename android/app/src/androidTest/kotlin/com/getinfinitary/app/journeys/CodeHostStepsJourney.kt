package com.getinfinitary.app.journeys

import androidx.test.uiautomator.By
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.json.JSONObject

/**
 * What the two code-host journeys share: the steps, and the computer's sign-ins and projects as its stand-in hosts leave
 * them (tests/helpers/phoneCodeHosts.ts), so nobody signs in to anything real.
 */
abstract class CodeHostStepsJourney : SubscriptionStepsJourney() {
    override val record = "code-hosts-state"

    protected fun pick(choice: String) = scrolledTo(By.res("sign-in-choice-$choice"), choice, 20_000).tapWhenStill()

    /** The owner's yes, GitHub's code, and the person's approval on GitHub's page. */
    protected fun approveCode() {
        confirm()
        says("sign-in-code", "WDJB-MJHT")
        home("code-hosts-approve")
        connectedTo("GitHub")
    }

    protected fun connectedTo(name: String) {
        says("sign-in-title", "Test Mac mini is signed in to $name", 40_000)
        picture("code-hosts-signed-in")
        press("done")
        if (!waitForGone(By.res("sign-in-title"), 10_000)) fail("The steps stayed after Done\n${dump()}")
    }

    private fun codeHosts(): JSONObject = home(record, method = "GET")

    /** Each host the computer is signed in to, and how that sign-in reads. */
    protected fun signedIn(): Map<String, String> = codeHosts().getJSONArray("signIns").objects().associate { it.getString("host") to it.getString("state") }

    protected fun added(project: String) {
        eventually("$project was never added by itself", 30_000) { codeHosts().getJSONArray("projects").strings().contains(project) }
    }

    /** The card shown, once its action takes a press. */
    protected fun pressOnCard(action: String) {
        requireVisible(By.res("card-title"), "the card", 20_000)
        waitForShownBodyRevealed()
        waitUntilEnabled(By.res("card-action-$action"), action)
        reveal("card-action-$action").tapWhenStill()
    }

    protected fun savesNothing(vararg typed: String) {
        for (words in typed) {
            val files = device.executeShellCommand("run-as $PACKAGE grep -rlF $words .").trim()
            assertTrue("The phone saves nothing typed into a sign-in: $files", files.isEmpty())
        }
        assertTrue("The app's own files were read", device.executeShellCommand("run-as $PACKAGE ls").contains("files"))
    }
}
