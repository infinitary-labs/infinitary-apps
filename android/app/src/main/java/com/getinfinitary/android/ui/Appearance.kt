package com.getinfinitary.android.ui

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.getinfinitary.android.Saved

/** A color theme a window draws: its id, its base and its colors. */
class ShownTheme(val id: String, val dark: Boolean, val palette: Palette)

/**
 * This device's own look: Device, Dark or Light, or a built-in color theme. Kept on this phone alone, as the iPhone keeps
 * its own (`PhoneAppearance`); the computer keeps its own. A pick whose theme is gone draws as Device does.
 */
class Appearance(private val saved: Saved) {
    var look by mutableStateOf(saved.look); private set
    var pick by mutableStateOf(saved.theme); private set

    val shown: ShownTheme? get() = shown(pick)

    fun choose(next: Look) { look = next; pick = null; saved.look = next; saved.theme = null }

    fun choose(theme: String) {
        val drawn = shown(theme) ?: return
        pick = theme; look = if (drawn.dark) Look.Dark else Look.Light
        saved.theme = theme; saved.look = look
    }

    companion object {
        fun shown(pick: String?): ShownTheme? {
            val theme = BUILT_IN_THEMES.firstOrNull { it.id == pick } ?: return null
            return ShownTheme(theme.id, theme.dark, theme.palette)
        }
    }
}
