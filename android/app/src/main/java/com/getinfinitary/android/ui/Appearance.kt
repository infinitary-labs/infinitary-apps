package com.getinfinitary.android.ui

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color
import com.getinfinitary.android.Saved
import org.json.JSONObject

/**
 * One of the person's own color themes as the computer worked it out (`inf:settings:own-themes:get`, docs/themes.md,
 * "On the phone"): its id and name, the base it sits on and every color token, so the phone draws it with none of the math.
 */
class OwnTheme(val id: String, val name: String, val dark: Boolean, val tokens: Map<String, String>) {
    override fun equals(other: Any?) = other is OwnTheme && id == other.id && name == other.name && dark == other.dark && tokens == other.tokens
    override fun hashCode() = id.hashCode()

    /** Each color the phone draws, from the computer's tokens, and the base's own where a token does not read. */
    val palette: Palette by lazy { ownPalette(tokens, if (dark) DesignTokens.dark else DesignTokens.light) }

    fun toJson(): JSONObject = JSONObject().put("id", id).put("name", name).put("base", if (dark) "dark" else "light").put("tokens", JSONObject(tokens))

    companion object {
        /** Every kept computer's themes as one list: a theme whose id an earlier list already gave is left out, since a pick names only the id. */
        fun together(lists: Map<String, List<OwnTheme>>): List<OwnTheme> {
            val seen = mutableSetOf<String>()
            return lists.keys.sorted().flatMap { lists[it] ?: emptyList() }.filter { seen.add(it.id) }
        }

        fun of(value: JSONObject): OwnTheme? {
            val id = value.optString("id").ifEmpty { return null }
            val tokens = value.optJSONObject("tokens") ?: return null
            return OwnTheme(id, value.optString("name").ifEmpty { id }, value.optString("base") == "dark",
                tokens.keys().asSequence().associateWith { tokens.optString(it) })
        }
    }
}

/** A color theme a window draws: its base, its colors, and what a card's page takes as its color theme (`phoneThemeRule`). */
class ShownTheme(val dark: Boolean, val palette: Palette, val frame: Any)

/** A CSS color as the computer's tokens write it, `#rrggbb` or `rgba(r, g, b, a)`; null for any other. */
fun cssColor(css: String?): Color? {
    val value = css?.trim() ?: return null
    if (value.length == 7 && value.startsWith("#")) return value.substring(1).toLongOrNull(16)?.let { Color(0xFF000000 or it) }
    if (!value.startsWith("rgba(") || !value.endsWith(")")) return null
    val parts = value.substring(5, value.length - 1).split(",").map { it.trim().toDoubleOrNull() ?: return null }
    if (parts.size != 4) return null
    return Color(parts[0].toInt(), parts[1].toInt(), parts[2].toInt(), Math.round(parts[3] * 255).toInt())
}

/** Each Palette color from the computer's token of the same role (the pairs `scripts/generate-phone-theme.ts` writes), the base's own where one does not read. */
fun ownPalette(tokens: Map<String, String>, base: Palette): Palette {
    fun color(token: String, fallback: Color) = cssColor(tokens["--$token"]) ?: fallback
    return Palette(
        background = color("bg-0", base.background), panel = color("bg-1", base.panel), surface = color("bg-2", base.surface), raised = color("bg-3", base.raised),
        line = color("line-1", base.line), lineStrong = color("line-2", base.lineStrong), text = color("fg-1", base.text), secondary = color("fg-2", base.secondary),
        muted = color("fg-3", base.muted), accent = color("accent", base.accent), accentDim = color("accent-dim", base.accentDim), ok = color("ok", base.ok),
        warning = color("warn", base.warning), danger = color("danger", base.danger), captain = color("captain", base.captain), idle = color("idle", base.idle),
        onAccent = color("on-accent", base.onAccent),
    )
}

/**
 * This device's own look (docs/android.md, "Settings"): Device, Dark or Light, or a color theme, built in or one of the
 * person's own. Kept on this phone alone, as the iPhone keeps its own (`PhoneAppearance`); the computer keeps its own.
 * A pick names a theme by id: `own:` and the id for one of the person's own.
 */
class Appearance(private val saved: Saved) {
    var look by mutableStateOf(saved.look); private set
    var pick by mutableStateOf(saved.theme); private set
    /** The person's own themes, every kept computer's together under Yours. */
    var own by mutableStateOf(OwnTheme.together(saved.ownThemes)); private set

    /** The theme the pick draws, or null for Device, Dark and Light, or a pick whose theme is gone. */
    val shown: ShownTheme? get() = shown(pick, own)

    fun choose(next: Look) { look = next; pick = null; saved.look = next; saved.theme = null }

    fun choose(theme: String) {
        val drawn = shown(theme, own) ?: return
        pick = theme; look = if (drawn.dark) Look.Dark else Look.Light
        saved.theme = theme; saved.look = look
    }

    /** What one computer says its own themes are now, replacing its last list. */
    fun keepOwn(pin: String, themes: List<OwnTheme>) {
        val lists = saved.ownThemes + (pin to themes)
        if (lists == saved.ownThemes) return
        saved.ownThemes = lists
        own = OwnTheme.together(lists)
    }

    /** A computer no longer kept takes its themes with it. */
    fun forget(pins: Set<String>) {
        val lists = saved.ownThemes.filterKeys { it in pins }
        if (lists.size == saved.ownThemes.size) return
        saved.ownThemes = lists
        own = OwnTheme.together(lists)
    }

    companion object {
        const val OWN = "own:"

        fun shown(pick: String?, own: List<OwnTheme>): ShownTheme? {
            if (pick == null) return null
            if (pick.startsWith(OWN)) {
                val theme = own.firstOrNull { it.id == pick.removePrefix(OWN) } ?: return null
                return ShownTheme(theme.dark, theme.palette, JSONObject(theme.tokens))
            }
            val theme = BUILT_IN_THEMES.firstOrNull { it.id == pick } ?: return null
            return ShownTheme(theme.dark, theme.palette, theme.id)
        }
    }
}
