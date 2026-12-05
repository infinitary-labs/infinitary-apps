package com.getinfinitary.android.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import com.getinfinitary.android.R

/** This device's own Theme in Settings: follow the device, or Infinitary's dark or light (the iPhone's PhoneLook). */
enum class Look { Device, Dark, Light }

val LocalPalette = staticCompositionLocalOf { DesignTokens.dark }
val LocalDark = staticCompositionLocalOf { true }
/** What a card's page takes as its color theme (`phoneThemeRule`): a built-in theme's id, an own theme's tokens, or none. */
val LocalColorTheme = staticCompositionLocalOf<Any?> { null }

@OptIn(androidx.compose.ui.text.ExperimentalTextApi::class)
private fun face(resource: Int, vararg weights: Int) = FontFamily(weights.map { weight ->
    Font(resource, FontWeight(weight), variationSettings = FontVariation.Settings(FontVariation.weight(weight)))
})

/** Space Grotesk for words and JetBrains Mono for data, the design skill's two faces, from the iPhone app's own files. */
val Grotesk = face(R.font.space_grotesk, 300, 400, 500, 600)
val Mono = face(R.font.jetbrains_mono, 400, 500)

/** The iPhone's type roles (PhoneFont.swift) at Android's own sizes. */
object Type {
    val display = TextStyle(fontFamily = Grotesk, fontWeight = FontWeight.Normal, fontSize = 28.sp, letterSpacing = (-0.02).em, lineHeight = 34.sp)
    val title = TextStyle(fontFamily = Grotesk, fontWeight = FontWeight.SemiBold, fontSize = 20.sp, lineHeight = 26.sp)
    val headline = TextStyle(fontFamily = Grotesk, fontWeight = FontWeight.SemiBold, fontSize = 17.sp, lineHeight = 23.sp)
    val body = TextStyle(fontFamily = Grotesk, fontWeight = FontWeight.Normal, fontSize = 16.sp, lineHeight = 23.sp)
    val callout = TextStyle(fontFamily = Grotesk, fontWeight = FontWeight.Normal, fontSize = 15.sp, lineHeight = 21.sp)
    val caption = TextStyle(fontFamily = Grotesk, fontWeight = FontWeight.Normal, fontSize = 13.sp, lineHeight = 18.sp)
    val data = TextStyle(fontFamily = Mono, fontSize = 12.sp, lineHeight = 17.sp)
    /** Uppercase micro labels, tracked as the desktop's --tracking-label. */
    val micro = TextStyle(fontFamily = Mono, fontSize = 11.sp, letterSpacing = 0.09.em, lineHeight = 15.sp)
}

@Composable
fun InfinitaryTheme(look: Look, shown: ShownTheme? = null, content: @Composable () -> Unit) {
    val dark = shown?.dark ?: when (look) { Look.Device -> isSystemInDarkTheme(); Look.Dark -> true; Look.Light -> false }
    val palette = shown?.palette ?: if (dark) DesignTokens.dark else DesignTokens.light
    val scheme = (if (dark) darkColorScheme() else lightColorScheme()).copy(
        primary = palette.accent, onPrimary = palette.onAccent, secondary = palette.accent, onSecondary = palette.onAccent,
        background = palette.background, onBackground = palette.text, surface = palette.panel, onSurface = palette.text,
        surfaceVariant = palette.surface, onSurfaceVariant = palette.secondary, surfaceContainer = palette.panel,
        surfaceContainerHigh = palette.surface, surfaceContainerHighest = palette.raised, surfaceContainerLow = palette.panel,
        surfaceContainerLowest = palette.background, outline = palette.lineStrong, outlineVariant = palette.line,
        secondaryContainer = palette.accentDim, onSecondaryContainer = palette.accent, error = palette.danger,
        primaryContainer = palette.accentDim, onPrimaryContainer = palette.accent, surfaceTint = Color.Transparent,
    )
    val type = Typography(
        bodyLarge = Type.body, bodyMedium = Type.callout, bodySmall = Type.caption, titleLarge = Type.title,
        titleMedium = Type.headline, labelLarge = Type.callout.copy(fontWeight = FontWeight.Medium),
        labelMedium = Type.caption.copy(fontWeight = FontWeight.Medium), headlineSmall = Type.display,
    )
    CompositionLocalProvider(LocalPalette provides palette, LocalDark provides dark, LocalColorTheme provides shown?.frame) {
        MaterialTheme(colorScheme = scheme, typography = type, content = content)
    }
}
