package com.getinfinitary.app.journeys

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The `code-hosts` part (scripts/android-test-plan.ts), what the iPhone's `testCodeHostsFromThePhone` checks: with no
 * computer window open, a person adds a private repository from the phone and it can be pushed to.
 *
 * Data: a test home signed in to no code host, whose hosts are stand-ins with a real repository over git. Completion: the
 * Add project card opens the sign-in its repository needs; with no screen lock the computer is asked nothing; a code that
 * ran out and one GitHub refused each leave a way on; the project is then added by itself and takes a push; a repository
 * of an organization that has not approved the app waits on, signed in to GitHub or not, says who can, and is added once
 * one does.
 */
@RunWith(AndroidJUnit4::class)
class CodeHostsJourney : CodeHostStepsJourney() {
    @Test fun addsAPrivateProject() {
        launchFresh()
        join()
        home("empty-cards")
        addProject("code-hosts-private")
        says("sign-in-title", "Sign in to GitHub")
        says("sign-in-line-0", "atlas waits for this sign-in and is added by itself after it.")
        looks("code-hosts-needed", "sign-in-title")
        press("go")
        says("sign-in-problem", "Set a passcode on this phone or tablet first.")
        assertEquals("With no screen lock the computer is asked nothing", emptyList<String>(), asked())

        setScreenLock()
        press("go")
        confirm()
        says("sign-in-code", "WDJB-MJHT")
        scrolledTo(By.textStartsWith("Waiting for github.com"), "what the sign-in waits for")
        says("sign-in-foot", "Test Mac mini finishes the sign-in and keeps it. This phone keeps nothing.")
        picture("code-hosts-code")
        home("code-hosts-expire")
        says("sign-in-problem", "The code expired.")
        scrolledTo(By.res("sign-in-retry").hasDescendant(By.text("Get a new code")), "a way to a new code")
        picture("code-hosts-code-expired")

        press("retry")
        confirm()
        says("sign-in-code", "WDJB-MJHT")
        home("code-hosts-refuse")
        scrolledTo(By.res("sign-in-problem"), "that the sign-in was refused", 20_000)
        assertFalse("A refused code is gone", exists(By.res("sign-in-code")))
        picture("code-hosts-refused")

        press("retry")
        approveCode()
        added("atlas")
        assertEquals("The private project takes a push", "From the phone", home("code-hosts-push").getString("pushed"))

        home("code-hosts-sign-out")
        addProject("code-hosts-limited")
        says("sign-in-title", "Sign in to GitHub")
        press("go")
        confirm()
        says("sign-in-code", "WDJB-MJHT")
        home("code-hosts-approve")
        says("sign-in-title", "acme has not approved Infinitary on GitHub", 40_000)
        press("close")
        if (!waitForGone(By.res("sign-in-title"), 10_000)) fail("The steps stayed after Close\n${dump()}")

        addProject("code-hosts-limited-too")
        says("sign-in-title", "acme has not approved Infinitary on GitHub")
        says("sign-in-line-0", "One of its owners can approve Infinitary on GitHub.")
        scrolledTo(By.res("sign-in-open-organization"), "GitHub's page for the app")
        says("sign-in-foot", "the last way is GitHub CLI’s sign-in, which needs a terminal on Test Mac mini.")
        looks("code-hosts-organization", "sign-in-title")
        home("code-hosts-organization-approves")
        press("again")
        approveCode()
        added("tide-tables")
        added("harbor-lights")
        assertEquals("Each sign-in had its own yes", List(5) { "inf:forges:sign-in" }, asked())
    }

    /** Puts up a card to add a repository and presses Add on it. */
    private fun addProject(command: String) {
        home(command)
        pressOnCard("add")
        scrolledTo(By.res("sign-in-title"), "the sign-in the repository needs", 30_000)
    }
}
