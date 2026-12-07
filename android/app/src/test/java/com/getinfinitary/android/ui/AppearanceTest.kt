package com.getinfinitary.android.ui

import androidx.compose.ui.graphics.Color
import androidx.test.core.app.ApplicationProvider
import com.getinfinitary.android.Saved
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/**
 * This phone's own look: Device, Dark, Light or a built-in color theme, kept on this phone alone. The expected colors are
 * typed from the computer's own definition (src/shared/colorThemes.ts), not read back from the generated file.
 */
@RunWith(RobolectricTestRunner::class)
class AppearanceTest {
    private fun saved() = Saved(ApplicationProvider.getApplicationContext())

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
    fun aPickNamingNoThemeDrawsNothing() {
        assertNull(Appearance.shown("no-such-theme"))
    }
}
