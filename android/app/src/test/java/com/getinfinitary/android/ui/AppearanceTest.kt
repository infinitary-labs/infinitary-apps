package com.getinfinitary.android.ui

import androidx.compose.ui.graphics.Color
import androidx.test.core.app.ApplicationProvider
import com.getinfinitary.android.Saved
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/**
 * This phone's own look (docs/android.md, "Settings"; docs/themes.md, "On the phone"): Device, Dark, Light, a built-in
 * color theme or one of the person's own, kept on this phone alone. The expected colors are typed from the computer's
 * own definitions (src/shared/colorThemes.ts), not read back from the generated file.
 */
@RunWith(RobolectricTestRunner::class)
class AppearanceTest {
    private fun saved() = Saved(ApplicationProvider.getApplicationContext())
    private val sea = OwnTheme("sea", "Sea", true, mapOf("--bg-0" to "#001122", "--fg-1" to "#eef", "--accent" to "rgba(51, 204, 255, 1)"))

    @Test
    fun readsCssColorsAsTheComputerWritesThem() {
        assertEquals(Color(0xFF191724), cssColor("#191724"))
        assertEquals(Color(51, 204, 255, 128), cssColor("rgba(51, 204, 255, 0.5)"))
        assertNull(cssColor("var(--accent)"))
        assertNull(cssColor("#fff"))
        assertNull(cssColor(null))
    }

    @Test
    fun anOwnThemeDrawsItsTokensAndTheBasesColorsWhereOneDoesNotRead() {
        val base = DesignTokens.dark
        val palette = sea.palette
        assertEquals(Color(0xFF001122), palette.background)
        assertEquals(Color(51, 204, 255, 255), palette.accent)
        // "#eef" is not a color the computer writes, so the base's own text stays.
        assertEquals(base.text, palette.text)
        assertEquals(base.danger, palette.danger)
    }

    @Test
    fun readsAnOwnThemeFromTheComputersAnswer() {
        val theme = OwnTheme.of(JSONObject("""{"id":"sea","name":"Sea","base":"dark","tokens":{"--bg-0":"#001122"}}"""))!!
        assertEquals("Sea", theme.name)
        assertTrue(theme.dark)
        assertEquals(mapOf("--bg-0" to "#001122"), theme.tokens)
        assertNull(OwnTheme.of(JSONObject("""{"name":"No id","tokens":{}}""")))
        assertNull(OwnTheme.of(JSONObject("""{"id":"x"}""")))
    }

    @Test
    fun ownThemesOfSeveralComputersAreOneListWithEachIdOnce() {
        val other = OwnTheme("sea", "Sea again", false, emptyMap())
        val third = OwnTheme("dune", "Dune", false, emptyMap())
        val together = OwnTheme.together(mapOf("b-pin" to listOf(other, third), "a-pin" to listOf(sea)))
        assertEquals(listOf("sea", "dune"), together.map { it.id })
        assertEquals("Sea", together.first().name)
    }

    @Test
    fun aBuiltInPickDrawsItsColorsAndSetsTheBase() {
        val appearance = Appearance(saved())
        appearance.choose("rose-pine")
        assertEquals(Color(0xFF191724), appearance.shown?.palette?.background)
        assertEquals(Look.Dark, appearance.look)
        assertEquals("rose-pine", saved().theme)
        assertEquals(Look.Dark, saved().look)
    }

    @Test
    fun chooseDeviceDarkOrLightClearsTheColorTheme() {
        val appearance = Appearance(saved())
        appearance.choose("rose-pine")
        appearance.choose(Look.Light)
        assertNull(appearance.shown)
        assertNull(saved().theme)
        assertEquals(Look.Light, saved().look)
    }

    @Test
    fun anOwnPickSurvivesARelaunchAndLeavesWithItsComputer() {
        val appearance = Appearance(saved())
        appearance.keepOwn("studio-pin", listOf(sea))
        appearance.choose(Appearance.OWN + "sea")
        assertEquals(Color(0xFF001122), Appearance(saved()).shown?.palette?.background)
        appearance.forget(emptySet())
        assertNull(Appearance(saved()).shown)
    }

    @Test
    fun aPickNamingNoThemeDrawsNothing() {
        assertNull(Appearance.shown("no-such-theme", emptyList()))
        assertNull(Appearance.shown(Appearance.OWN + "gone", listOf(sea)))
    }
}
