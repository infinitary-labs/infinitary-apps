package com.getinfinitary.android.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.getinfinitary.android.R
import com.getinfinitary.android.net.Reach

/** The card surface: raised fill, a hairline and the card radius (the design skill's cards, never chat bubbles). */
@Composable
fun Panel(modifier: Modifier = Modifier, raised: Boolean = true, content: @Composable ColumnScope.() -> Unit) {
    val palette = LocalPalette.current
    val shape = RoundedCornerShape(DesignTokens.cardRadius)
    Column(
        modifier.fillMaxWidth().clip(shape).background(if (raised) palette.surface else palette.panel)
            .border(1.dp, palette.line, shape),
        content = content,
    )
}

/** The Mac's button row on a phone: the control radius, 40 dp tall in a 48 dp touch area, never the full width. */
enum class Choice { Primary, Secondary, Danger }

@Composable
fun ChoiceButton(label: String, kind: Choice, enabled: Boolean = true, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val palette = LocalPalette.current
    val shape = RoundedCornerShape(DesignTokens.controlRadius)
    val padding = PaddingValues(horizontal = DesignTokens.space4, vertical = 0.dp)
    val size = modifier.defaultMinSize(minHeight = 40.dp)
    if (kind == Choice.Primary) {
        Button(onClick, size, enabled, shape = shape, contentPadding = padding,
            colors = ButtonDefaults.buttonColors(containerColor = palette.accent, contentColor = palette.onAccent,
                disabledContainerColor = palette.raised, disabledContentColor = palette.muted)) {
            Text(label, style = Type.callout)
        }
    } else {
        val tint = if (kind == Choice.Danger) palette.danger else palette.text
        OutlinedButton(onClick, size, enabled, shape = shape, contentPadding = padding,
            border = BorderStroke(1.dp, if (kind == Choice.Danger) palette.danger else palette.lineStrong),
            colors = ButtonDefaults.outlinedButtonColors(contentColor = tint, disabledContentColor = palette.muted)) {
            Text(label, style = Type.callout)
        }
    }
}

/** A status dot: the accent while live, ember while reaching, idle while out of reach. */
@Composable
fun Dot(color: Color, modifier: Modifier = Modifier) {
    Box(modifier.size(7.dp).clip(CircleShape).background(color))
}

@Composable
fun Callout(text: String, color: Color = LocalPalette.current.warning, modifier: Modifier = Modifier) {
    Text(text, style = Type.callout, color = color, modifier = modifier.padding(vertical = DesignTokens.space2))
}

/** Live is the accent, reaching is ember, out of reach is idle. */
@Composable
fun reachColor(reach: Reach) = LocalPalette.current.let { when (reach) { Reach.Live -> it.accent; Reach.Reaching -> it.warning; Reach.OutOfReach -> it.idle } }

@Composable
fun reachWords(reach: Reach) = stringResource(when (reach) {
    Reach.Live -> R.string.phoneReachLive
    Reach.Reaching -> R.string.phoneReachReaching
    Reach.OutOfReach -> R.string.phoneReachOutOfReach
})
