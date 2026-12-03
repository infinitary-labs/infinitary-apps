package com.getinfinitary.android.net

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/**
 * What a computer's welcome says its Settings take from this phone, and its own update as the phone reads it
 * (docs/android.md, "Settings"): a name in either list of changes or the major that folded it in, the same reading the
 * iPhone makes (docs/contract.md, "Two lists of names").
 */
@RunWith(RobolectricTestRunner::class)
class HomeFeaturesTest {
    private fun welcome(version: String, changes: List<String> = emptyList(), later: List<String> = emptyList()) =
        JSONObject("""{"protocolVersion":"$version","changes":${changes.map { "\"$it\"" }},"laterChanges":${later.map { "\"$it\"" }}}""")

    @Test
    fun readsNamesFromEitherListOfChanges() {
        val features = HomeFeatures.of(welcome("15.0.0", listOf("crew-grouping"), listOf("own-themes-worked", "automation-preview-rule")))
        assertTrue(features.groupsCrew)
        assertTrue(features.ownThemes)
        assertTrue(features.previewsRule)
        assertFalse(features.updates)
        assertFalse(features.signInReturn)
    }

    @Test
    fun aMajorThatFoldedANameInImpliesIt() {
        assertTrue(HomeFeatures.of(welcome("16.0.0")).signInReturn)
        assertFalse(HomeFeatures.of(welcome("16.0.0")).updates)
        assertTrue(HomeFeatures.of(welcome("17.0.0")).updates)
        assertFalse(HomeFeatures.of(welcome("15.2.0")).signInReturn)
        assertTrue(HomeFeatures.of(welcome("15.2.0", listOf("home-update"))).updates)
    }

    @Test
    fun aWelcomeThatNamesNothingTakesNothing() {
        assertEquals(HomeFeatures(), HomeFeatures.of(JSONObject("{}")))
    }

    @Test
    fun readsTheUpdateTheComputerAnswered() {
        val update = HomeUpdate.of(JSONObject("""{"version":"0.8.13","offered":"0.9.0","step":"saving","waitingFor":["GDN-4"],"stops":{"tasks":["GDN-4","GDN-7"],"jobs":2}}"""))
        assertEquals("0.9.0", update.offered)
        assertEquals(listOf("GDN-4"), update.waitingFor)
        assertEquals(listOf("GDN-4", "GDN-7"), update.tasks)
        assertEquals(2, update.jobs)
        assertNull(update.problem)
        assertTrue(update.underWay)
        assertTrue(update.aboutToRestart)
        assertTrue(update.offersLater)
        assertFalse(update.offersUpdate)
    }

    @Test
    fun updateIsOfferedForANewerVersionOrAFailedTry() {
        fun step(name: String, offered: String?) = HomeUpdate.of(JSONObject("""{"version":"0.8.13","step":"$name"${offered?.let { ",\"offered\":\"$it\"" } ?: ""}}"""))
        assertTrue(step("offered", "0.9.0").offersUpdate)
        assertTrue(step("failed", "0.9.0").offersUpdate)
        assertFalse(step("current", null).offersUpdate)
        assertFalse(step("downloading", "0.9.0").offersUpdate)
        assertTrue(step("downloading", "0.9.0").underWay)
        assertFalse(step("elsewhere", "0.9.0").underWay)
    }
}
