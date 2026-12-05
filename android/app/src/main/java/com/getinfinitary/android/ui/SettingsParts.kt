package com.getinfinitary.android.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.border
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.getinfinitary.android.R
import com.getinfinitary.android.net.objects
import org.json.JSONObject

/** The parts every Settings page is drawn from (docs/android.md, "Settings"): the iPhone's `PhoneSettingsParts`, in Android's own controls. */

/** A Settings page opened from the list: a way back above its rows, and Back (the system's too) returns to the list. */
@Composable
fun SettingsPage(back: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    val palette = LocalPalette.current
    BackHandler(onBack = back)
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(onClick = back).padding(horizontal = DesignTokens.space4),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(DesignTokens.space2)) {
            Icon(Icons.chevronLeft, null, Modifier.size(18.dp), tint = palette.accent)
            Text(stringResource(R.string.phoneSettingsBack), style = Type.callout, color = palette.accent)
        }
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(DesignTokens.space4), verticalArrangement = Arrangement.spacedBy(DesignTokens.space4), content = content)
    }
}

/** A line of explanation under a control or at a page's foot, in the computer's words. */
@Composable
fun NoteLine(text: String, color: Color = LocalPalette.current.secondary, modifier: Modifier = Modifier) {
    Text(text, style = Type.callout, color = color, modifier = modifier)
}

/** A row of a list that opens something, with a second line, an optional summary and a chevron. */
@Composable
fun NavRow(title: String, line: String?, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val palette = LocalPalette.current
    Row(modifier.fillMaxWidth().heightIn(min = 56.dp).clickable(role = Role.Button, onClick = onClick).padding(DesignTokens.space4),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(DesignTokens.space3)) {
        Column(Modifier.weight(1f)) {
            Text(title, style = Type.headline, color = palette.text)
            if (!line.isNullOrEmpty()) Text(line, style = Type.caption, color = palette.secondary)
        }
        Icon(Icons.chevronRight, null, Modifier.size(18.dp), tint = palette.muted)
    }
}

/** A switch with its words, which the computer's own answer turns: the row waits while the change is out. */
@Composable
fun SwitchRow(title: String, on: Boolean, enabled: Boolean, modifier: Modifier = Modifier, line: String? = null, onChange: (Boolean) -> Unit) {
    val palette = LocalPalette.current
    Row(modifier.fillMaxWidth().heightIn(min = 52.dp).padding(horizontal = DesignTokens.space4, vertical = DesignTokens.space2),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(DesignTokens.space3)) {
        Column(Modifier.weight(1f)) {
            Text(title, style = Type.body, color = palette.text)
            if (!line.isNullOrEmpty()) Text(line, style = Type.caption, color = palette.secondary)
        }
        Switch(on, onChange, enabled = enabled, modifier = Modifier.semantics { contentDescription = title },
            colors = SwitchDefaults.colors(checkedTrackColor = palette.accent, checkedThumbColor = palette.onAccent,
                uncheckedTrackColor = palette.raised, uncheckedThumbColor = palette.muted, uncheckedBorderColor = palette.lineStrong))
    }
}

/** Choices side by side that wrap, the one picked lit in the accent (the iPhone's `PhonePills`). */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun Pills(choices: List<JSONObject>, value: String, enabled: Boolean = true, onPick: (String) -> Unit) {
    val palette = LocalPalette.current
    FlowRow(horizontalArrangement = Arrangement.spacedBy(DesignTokens.space2), verticalArrangement = Arrangement.spacedBy(DesignTokens.space2)) {
        for (choice in choices) {
            val id = choice.optString("value")
            val picked = id == value
            val shape = RoundedCornerShape(DesignTokens.controlRadius)
            Box(Modifier.heightIn(min = 40.dp).clip(shape).background(if (picked) palette.accentDim else palette.surface)
                .border(1.dp, if (picked) palette.accent else palette.lineStrong, shape)
                .clickable(enabled = enabled, role = Role.RadioButton) { if (!picked) onPick(id) }.padding(horizontal = DesignTokens.space4),
                contentAlignment = Alignment.Center) {
                Text(choice.optString("label"), style = Type.callout, color = if (picked) palette.accent else if (enabled) palette.text else palette.muted)
            }
        }
    }
}

/** The tone a computer's page names for a dot or a figure, in this phone's palette. */
@Composable
fun toneColor(tone: String): Color {
    val palette = LocalPalette.current
    return when (tone) {
        "ok" -> palette.ok
        "ring", "busy", "accent" -> palette.accent
        "warn" -> palette.warning
        "danger" -> palette.danger
        "captain" -> palette.captain
        "fg-1" -> palette.text
        else -> palette.idle
    }
}

/** A list of rows in one panel with a hairline between them. */
@Composable
fun RowsPanel(rows: List<@Composable () -> Unit>) {
    val palette = LocalPalette.current
    Panel {
        rows.forEachIndexed { index, row ->
            if (index > 0) HorizontalDivider(color = palette.line)
            row()
        }
    }
}

/** A section's name over its rows. */
@Composable
fun SectionLabel(text: String) { Micro(text) }

/** Why the last change did not go through, in the words the computer gave. */
@Composable
fun ProblemLine(problem: com.getinfinitary.android.net.PhoneError?) {
    if (problem == null) return
    val words = problem.detail ?: stringResource(problem.words)
    Text(words, style = Type.callout, color = LocalPalette.current.warning)
}

fun JSONObject.list(name: String): List<JSONObject> = optJSONArray(name)?.objects() ?: emptyList()

fun JSONObject.text(name: String): String? = if (isNull(name)) null else optString(name).takeIf { it.isNotEmpty() }
