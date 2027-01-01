package com.getinfinitary.app.journeys

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The `code-hosts-manage` part (scripts/android-test-plan.ts), what the iPhone's `testManageCodeHostsFromThePhone`
 * checks: a person signs in to and out of each kind of host from Settings, Projects, and again from the card about a
 * lapsed sign-in.
 *
 * Data: a test home signed in to no code host. Completion: a GitHub Enterprise key is refused, then kept; Bitbucket's
 * token, GitLab's key and GitLab's code with the person's own application each sign in; signing out takes the computer's
 * own sign-in away; the phone saves no key; a computer without this change offers no sign-in from here.
 */
@RunWith(AndroidJUnit4::class)
class CodeHostsManageJourney : CodeHostStepsJourney() {
    @Test fun managesCodeHosts() {
        launchFresh()
        join()
        home("empty-cards")
        setScreenLock()
        openProjects()
        settingsReveal(By.res("code-host-empty-home").text("Test Mac mini needs a sign-in before it can add and push to private projects."), "that it is signed in nowhere", 20_000)
        picture("code-hosts-settings-empty")
        signInWithKeys()
        signInToGitLab()
        lapsedHost()

        home("code-hosts-older-home")
        openProjects()
        if (!waitForGone(By.res(ADD), OUT_OF_REACH_MS)) fail("An older computer still offers a sign-in from here\n${dump()}")
        picture("code-hosts-older-computer")
    }

    /** GitHub Enterprise by address and key, which it refuses and then takes; then Bitbucket's token. */
    private fun signInWithKeys() {
        addHost("server:github")
        enter("https://github.example.com/team/app")
        says("sign-in-title", "Sign in to github.example.com")
        says("sign-in-line-0", "Make a key on github.example.com, then paste it here.")
        looks("code-hosts-key", "sign-in-title")
        home("code-hosts-reject-keys")
        enter(KEY)
        confirm()
        says("sign-in-problem", "github.example.com did not accept that key. Make a new one and try again.")
        assertEquals("A refused key signs in to nothing", emptyMap<String, String>(), signedIn())
        picture("code-hosts-key-refused")
        home("code-hosts-take-keys")
        enter(KEY)
        confirm()
        connectedTo("github.example.com")

        addHost("server:bitbucket")
        press("send")
        says("sign-in-line-0", "Make an API token on your Atlassian account, then paste it here.")
        picture("code-hosts-bitbucket")
        enter(BITBUCKET_KEY)
        confirm()
        connectedTo("Bitbucket")
        assertEquals(mapOf("github.example.com" to "ok", "bitbucket.org" to "ok"), signedIn())
        savesNothing(KEY, BITBUCKET_KEY)
    }

    /** GitLab with a key, signed out of, then with a code and the person's own application ID. */
    private fun signInToGitLab() {
        addHost("server:gitlab")
        press("send")
        scrolledTo(By.res("sign-in-choice-use-key"), "GitLab's two ways", 20_000)
        picture("code-hosts-gitlab-ways")
        pick("use-key")
        says("sign-in-line-0", "Make a key on gitlab.com, then paste it here.")
        enter(GITLAB_KEY)
        confirm()
        connectedTo("GitLab")

        val row = By.res("code-host-home-gitlab.com")
        settingsReveal(row, "GitLab, signed in to", 20_000)
        picture("code-hosts-settings")
        tap(row)
        says("sign-in-line-0", "Signed in as")
        picture("code-hosts-manage")
        press("out")
        scrolledTo(By.res("sign-in-out-yes"), "the question before signing out")
        picture("code-hosts-sign-out")
        press("out-yes")
        confirm()
        if (!waitForGone(By.res("sign-in-title"), 20_000)) fail("The steps stayed after signing out\n${dump()}")
        assertNull("Signed out on the computer", signedIn()["gitlab.com"])

        addHost("server:gitlab")
        press("send")
        pick("use-code")
        scrolledTo(By.res("sign-in-command"), "the Redirect URI to register", 20_000)
        looks("code-hosts-gitlab-application", "sign-in-title")
        enter("a1b2c3d4".repeat(8))
        confirm()
        says("sign-in-code", "WDJBMJHT")
        home("code-hosts-approve")
        connectedTo("GitLab")
    }

    /** GitHub signed in to from Settings stops being taken: the first mate's own card opens that host's sign-in. */
    private fun lapsedHost() {
        addHost("host:github")
        approveCode()
        back()
        if (waitFor(By.res("settings-button"), 5_000) == null) back()
        requireVisible(By.res("settings-button"), "Home, once Settings closed")
        home("code-hosts-lapse")
        requireVisible(By.res("card-action-sign-in"), "the card about the lapsed sign-in", 20_000)
        picture("code-hosts-lapsed-card")
        pressOnCard("sign-in")
        approveCode()
        eventually("The computer never took the new sign-in", 20_000) { signedIn()["github.com"] == "ok" }
        if (!waitForGone(By.res("card-action-sign-in"), 20_000)) fail("The card stayed once the sign-in worked\n${dump()}")
    }

    private fun openProjects() {
        tap(By.res("settings-button"))
        tapSettingsRow("settings-projects")
        settingsReveal(By.res("projects-foot"), "Projects", 20_000)
    }

    private fun addHost(choice: String) {
        settingsReveal(By.res(ADD), "Sign in to a code host", 20_000)
        tap(By.res(ADD))
        pick(choice)
    }

    private companion object {
        const val ADD = "code-host-add-home"
        const val KEY = "invented-phone-host-key"
        const val GITLAB_KEY = "glpat-hermetic-sign-in-key"
        const val BITBUCKET_KEY = "ATATT3xFfGF0hermetic_sign-in-key=0A1B2C3D"
    }
}
