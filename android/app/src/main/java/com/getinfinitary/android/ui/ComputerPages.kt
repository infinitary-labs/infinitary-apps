package com.getinfinitary.android.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.RadioButtonDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.getinfinitary.android.net.SettingsPages
import kotlinx.coroutines.launch
import org.json.JSONObject

/**
 * The five pages of the computer's own Settings the phone shows (docs/android.md, "Settings pages in the computer's words"):
 * Intelligence, Automation, Usage, Projects and Runbooks. Each draws the rows the computer's own rules answered, in its
 * words and figures, and changes only through the computer's existing actions (`SettingsPages`).
 */

@Composable
fun IntelligencePage(page: JSONObject, back: () -> Unit) {
    val palette = LocalPalette.current
    SettingsPage(back) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(DesignTokens.space3)) {
            Text(page.optString("summary"), style = Type.callout, color = palette.secondary, modifier = Modifier.weight(1f))
            page.text("asOf")?.let { Text(it, style = Type.data, color = palette.muted) }
        }
        for (group in page.list("groups")) {
            Column(verticalArrangement = Arrangement.spacedBy(DesignTokens.space2)) {
                group.text("label")?.let { label ->
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(DesignTokens.space3)) {
                        SectionLabel(label)
                        Box(Modifier.weight(1f))
                        group.text("note")?.let { Text(it, style = Type.micro, color = palette.warning) }
                    }
                }
                group.text("line")?.let { Text(it, style = Type.caption, color = palette.secondary) }
                val empty = group.text("empty")
                if (empty != null) NoteLine(empty, palette.muted)
                else Panel {
                    group.list("rows").forEachIndexed { index, row ->
                        if (index > 0) HorizontalDivider(color = palette.line)
                        AccountRow(row)
                    }
                }
            }
        }
        Column(verticalArrangement = Arrangement.spacedBy(DesignTokens.space2)) {
            for (mark in page.list("marks")) {
                Row(horizontalArrangement = Arrangement.spacedBy(DesignTokens.space2)) {
                    AccountMark(mark.optString("mark"))
                    Text(mark.optString("words"), style = Type.caption, color = palette.secondary)
                }
            }
            NoteLine(page.optString("foot"))
        }
    }
}

@Composable
private fun AccountMark(mark: String) {
    val palette = LocalPalette.current
    if (mark.length == 1) Text(mark, style = Type.callout, color = palette.accent)
    else Text(mark, style = Type.micro, color = palette.secondary,
        modifier = Modifier.border(1.dp, palette.line, RoundedCornerShape(50)).padding(horizontal = 6.dp, vertical = 2.dp))
}

@Composable
private fun AccountRow(row: JSONObject) {
    val palette = LocalPalette.current
    Column(Modifier.fillMaxWidth().padding(horizontal = DesignTokens.space4, vertical = DesignTokens.space3), verticalArrangement = Arrangement.spacedBy(DesignTokens.space2)) {
        Row(horizontalArrangement = Arrangement.spacedBy(DesignTokens.space2), verticalAlignment = Alignment.CenterVertically) {
            Dot(toneColor(row.optString("dot")))
            Text(row.optString("provider"), style = Type.body, color = palette.text)
            for (mark in row.optJSONArray("marks")?.let { list -> (0 until list.length()).map { list.optString(it) } } ?: emptyList()) AccountMark(mark)
            Box(Modifier.weight(1f))
            row.optJSONObject("verdict")?.let { Text(it.optString("text"), style = Type.data, color = toneColor(it.optString("tone"))) }
        }
        Text(listOf(row.optString("name"), row.optString("sub")).filter { it.isNotEmpty() }.joinToString(" · "), style = Type.data, color = palette.secondary, maxLines = 2)
        for (meter in row.list("meters")) Meter(meter)
        row.optJSONObject("state")?.let { Text(it.optString("text"), style = Type.callout, color = if (it.optBoolean("danger")) palette.danger else palette.secondary) }
        row.text("signIn")?.let { Text(it, style = Type.callout, color = palette.text) }
    }
}

/** One allowance window as the computer's micro meter: its name, how much is left as a bar and a number, where the reset clock stands, and when it resets. */
@Composable
private fun Meter(meter: JSONObject) {
    val palette = LocalPalette.current
    val bar = toneColor(meter.optString("bar"))
    val fill = (meter.optDouble("fill") / 100).coerceIn(0.0, 1.0).toFloat()
    val clock = if (meter.isNull("clock")) null else (meter.optDouble("clock") / 100).coerceIn(0.0, 1.0).toFloat()
    Column {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(DesignTokens.space2)) {
            Text(meter.optString("label"), style = Type.micro, color = palette.secondary, maxLines = 1, modifier = Modifier.width(64.dp))
            Canvas(Modifier.weight(1f).height(8.dp).testTag("meter-${meter.optString("id")}")) {
                val h = 4.dp.toPx(); val top = (size.height - h) / 2
                drawRoundRect(palette.line, Offset(0f, top), Size(size.width, h), androidx.compose.ui.geometry.CornerRadius(h / 2))
                drawRoundRect(bar, Offset(0f, top), Size(size.width * fill, h), androidx.compose.ui.geometry.CornerRadius(h / 2))
                if (clock != null) drawRect(palette.text, Offset((size.width * clock).coerceAtMost(size.width - 1.5.dp.toPx()), 0f), Size(1.5.dp.toPx(), size.height))
            }
            Text(meter.optString("text"), style = Type.data, color = if (meter.optString("figure") == "fg-1") palette.text else toneColor(meter.optString("figure")).takeIf { meter.optString("figure") in setOf("warn", "danger") } ?: palette.muted,
                modifier = Modifier.width(40.dp))
        }
        meter.text("reset")?.let { Text(it, style = Type.micro, color = palette.muted, modifier = Modifier.padding(start = 72.dp)) }
    }
}

// Automation

@Composable
fun AutomationPage(page: JSONObject, settings: SettingsPages, open: (String) -> Unit, back: () -> Unit) {
    val palette = LocalPalette.current
    val scope = rememberCoroutineScope()
    var confirming by remember { mutableStateOf(false) }
    SettingsPage(back) {
        NoteLine(page.optString("lead"))
        page.text("unreadable")?.let { NoteLine(it, palette.warning) }
        page.text("empty")?.let { NoteLine(it, palette.muted) }
        val rules = page.list("rules")
        if (rules.isNotEmpty()) {
            Panel {
                rules.forEachIndexed { index, rule ->
                    if (index > 0) HorizontalDivider(color = palette.line)
                    Column(Modifier.fillMaxWidth().clickable { open(rule.optString("id")) }.padding(DesignTokens.space4).testTag("automation-rule-${rule.optString("id")}"),
                        verticalArrangement = Arrangement.spacedBy(DesignTokens.space2)) {
                        Row(horizontalArrangement = Arrangement.spacedBy(DesignTokens.space2), verticalAlignment = Alignment.CenterVertically) {
                            Dot(toneColor(rule.optString("tone")))
                            Text(rule.optString("title"), style = Type.body, color = palette.text, modifier = Modifier.weight(1f))
                            androidx.compose.material3.Icon(Icons.chevronRight, null, Modifier.size(18.dp), tint = palette.muted)
                        }
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(DesignTokens.space3)) {
                            Column(Modifier.weight(1f)) {
                                Text(rule.optString("when"), style = Type.caption, color = palette.secondary)
                                val next = rule.optJSONObject("next")
                                Text(listOfNotNull(next?.text("term"), next?.optString("value")).joinToString(" "), style = Type.caption, color = palette.secondary)
                            }
                            rule.optJSONObject("action")?.let { action ->
                                ChoiceButton(action.optString("label"), if (action.optString("id") == "review") Choice.Primary else Choice.Secondary,
                                    enabled = settings.canChangeNow && rule.optString("id") !in settings.changing) {
                                    if (action.optString("id") == "review") open(rule.optString("id")) else scope.launch { settings.setRule(rule.optString("id"), action.optString("id")) }
                                }
                            }
                        }
                    }
                }
            }
            val pause = page.optJSONObject("pauseAll")
            if (pause != null) {
                ChoiceButton(pause.optString("label"), Choice.Secondary, enabled = pause.optBoolean("enabled") && settings.canChangeNow && "pause-all" !in settings.changing) { confirming = true }
                if (confirming) AlertDialog(
                    onDismissRequest = { confirming = false }, containerColor = palette.panel,
                    title = { Text(pause.optString("ask"), style = Type.headline, color = palette.text) },
                    confirmButton = { TextButton({ confirming = false; scope.launch { settings.pauseAll() } }) { Text(pause.optString("label"), color = palette.danger) } },
                    dismissButton = { TextButton({ confirming = false }) { Text(androidx.compose.ui.res.stringResource(com.getinfinitary.android.R.string.phoneComputerKeep), color = palette.text) } },
                )
            }
        }
        ProblemLine(settings.problem)
        NoteLine(page.optString("foot"))
    }
}

@Composable
fun RulePage(page: JSONObject, settings: SettingsPages, review: () -> Unit, back: () -> Unit) {
    val palette = LocalPalette.current
    val scope = rememberCoroutineScope()
    var shown by remember { mutableStateOf(setOf<Int>()) }
    SettingsPage(back) {
        Column(verticalArrangement = Arrangement.spacedBy(DesignTokens.space2)) {
            Text(page.optString("title"), style = Type.title, color = palette.text)
            Row(horizontalArrangement = Arrangement.spacedBy(DesignTokens.space2), verticalAlignment = Alignment.CenterVertically) {
                Dot(toneColor(page.optString("tone")))
                Text(page.optString("state"), style = Type.callout, color = palette.text)
            }
            for (note in page.optJSONArray("notes")?.let { list -> (0 until list.length()).map { list.optString(it) } } ?: emptyList()) NoteLine(note)
        }
        Facts(page.list("facts"))
        page.optJSONObject("action")?.let { action ->
            ChoiceButton(action.optString("label"), if (action.optString("id") == "pause") Choice.Secondary else Choice.Primary,
                enabled = settings.canChangeNow && page.optString("id") !in settings.changing) {
                if (action.optString("id") == "review") review() else scope.launch { settings.setRule(page.optString("id"), action.optString("id")) }
            }
        }
        ProblemLine(settings.problem)
        val history = page.optJSONObject("history")
        if (history != null) Column(verticalArrangement = Arrangement.spacedBy(DesignTokens.space2)) {
            SectionLabel(history.optString("title"))
            val runs = history.list("runs")
            if (runs.isEmpty()) { if (history.optBoolean("read")) NoteLine(history.optString("empty"), palette.muted) }
            else Panel {
                runs.forEachIndexed { index, run ->
                    if (index > 0) HorizontalDivider(color = palette.line)
                    val id = run.optInt("id")
                    Column(Modifier.fillMaxWidth().padding(horizontal = DesignTokens.space4, vertical = DesignTokens.space3)) {
                        Row(horizontalArrangement = Arrangement.spacedBy(DesignTokens.space2), verticalAlignment = Alignment.CenterVertically) {
                            Dot(toneColor(run.optString("tone"))); Text(run.optString("state"), style = Type.body, color = palette.text)
                        }
                        Text(run.optString("line"), style = Type.data, color = palette.secondary)
                        run.text("note")?.let { Text(it, style = Type.caption, color = palette.secondary) }
                        val led = run.optJSONArray("led")?.let { list -> (0 until list.length()).map { list.optString(it) } } ?: emptyList()
                        if (led.isNotEmpty()) {
                            Text(history.optString("ledTo"), style = Type.caption, color = palette.muted)
                            led.forEach { Text(it, style = Type.caption, color = palette.text) }
                        }
                        Text(run.optString("promptTitle"), style = Type.caption, color = palette.secondary,
                            modifier = Modifier.heightIn(min = 44.dp).clickable { shown = if (id in shown) shown - id else shown + id }.padding(vertical = 12.dp))
                        if (id in shown) Text(run.optString("prompt"), style = Type.data, color = palette.text,
                            modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(DesignTokens.controlRadius)).background(palette.surface).padding(DesignTokens.space3))
                    }
                }
            }
        }
        NoteLine(page.optString("foot"))
    }
}

/** The computer's review before a draft turns on: Turn on saves it through the computer's own action; Back leaves it a draft. */
@Composable
fun RuleReviewPage(page: JSONObject, settings: SettingsPages, back: () -> Unit) {
    val palette = LocalPalette.current
    val scope = rememberCoroutineScope()
    val review = page.optJSONObject("review") ?: return
    SettingsPage(back) {
        Column(verticalArrangement = Arrangement.spacedBy(DesignTokens.space2)) {
            Text(review.optString("title"), style = Type.title, color = palette.text)
            Text(page.optString("title"), style = Type.callout, color = palette.secondary)
        }
        Facts(review.list("facts"))
        Row(horizontalArrangement = Arrangement.spacedBy(DesignTokens.space3)) {
            ChoiceButton(review.optString("back"), Choice.Secondary, onClick = back)
            ChoiceButton(review.optString("turnOn"), Choice.Primary, enabled = review.optBoolean("canTurnOn") && settings.canChangeNow && page.optString("id") !in settings.changing) {
                scope.launch { if (settings.turnOn()) back() }
            }
        }
        ProblemLine(settings.problem)
    }
}

/** A page's facts: a term and its value, the prompt among them marked; a value that is a list is drawn one entry a line. */
@Composable
private fun Facts(facts: List<JSONObject>) {
    val palette = LocalPalette.current
    if (facts.isEmpty()) return
    Panel {
        facts.forEachIndexed { index, fact ->
            if (index > 0) HorizontalDivider(color = palette.line)
            Column(Modifier.fillMaxWidth().padding(horizontal = DesignTokens.space4, vertical = DesignTokens.space3)) {
                Text(fact.optString("term"), style = Type.caption, color = palette.muted)
                val lines = fact.optJSONArray("lines")?.let { list -> (0 until list.length()).map { list.optString(it) } }
                if (lines != null) lines.forEach { Text(it, style = Type.callout, color = palette.text) }
                else Text(fact.optString("value"), style = if (fact.optBoolean("prompt")) Type.data else Type.callout, color = palette.text)
            }
        }
    }
}

// Usage

@Composable
fun UsagePage(page: JSONObject, settings: SettingsPages, back: () -> Unit) {
    val palette = LocalPalette.current
    val scope = rememberCoroutineScope()
    SettingsPage(back) {
        Column(verticalArrangement = Arrangement.spacedBy(DesignTokens.space3)) {
            Pills(page.list("periods"), page.optString("period")) { scope.launch { settings.setUsage(it) } }
            Pills(page.list("units"), page.optString("unit")) { scope.launch { settings.setUsageUnit(it) } }
            Text(page.optString("label"), style = Type.data, color = palette.muted)
        }
        val empty = page.optJSONObject("empty")
        if (empty != null) Column(verticalArrangement = Arrangement.spacedBy(DesignTokens.space2)) {
            Text(empty.optString("title"), style = Type.headline, color = palette.text); NoteLine(empty.optString("line"))
        } else {
            Readouts(page.list("readouts"))
            Daily(page.optJSONObject("daily") ?: JSONObject())
            Models(page.optJSONObject("models") ?: JSONObject())
            Places(page.optJSONObject("where") ?: JSONObject())
        }
        page.optJSONObject("milestone")?.let { Column { Text(it.optString("title"), style = Type.callout, color = palette.text); Text(it.optString("note"), style = Type.caption, color = palette.secondary) } }
        NoteLine(page.optString("foot"))
    }
}

@Composable
private fun Readouts(readouts: List<JSONObject>) {
    val palette = LocalPalette.current
    readouts.firstOrNull()?.let { total ->
        Column {
            Text(total.optString("label"), style = Type.caption, color = palette.secondary)
            Text(total.optString("value"), style = Type.display, color = palette.text, maxLines = 1, modifier = Modifier.testTag("usage-total"))
            Text(total.optString("note"), style = Type.caption, color = palette.muted)
        }
    }
    Row(horizontalArrangement = Arrangement.spacedBy(DesignTokens.space3)) {
        for (readout in readouts.drop(1)) {
            Column(Modifier.weight(1f).clip(RoundedCornerShape(DesignTokens.controlRadius)).background(palette.panel).border(1.dp, palette.line, RoundedCornerShape(DesignTokens.controlRadius)).padding(DesignTokens.space3)) {
                Text(readout.optString("label"), style = Type.caption, color = palette.secondary)
                Text(readout.optString("value"), style = Type.title, color = palette.text)
                Text(readout.optString("note"), style = Type.caption, color = palette.muted)
            }
        }
    }
}

/** One bar a day against the period's largest day, today last and lighter because it is still filling. */
@Composable
private fun Daily(daily: JSONObject) {
    val palette = LocalPalette.current
    val bars = daily.list("bars")
    Column(verticalArrangement = Arrangement.spacedBy(DesignTokens.space2)) {
        Row(Modifier.fillMaxWidth()) { SectionLabel(daily.optString("title")); Box(Modifier.weight(1f)); Text(daily.optString("note"), style = Type.micro, color = palette.muted) }
        Text(daily.optString("peak"), style = Type.micro, color = palette.muted)
        Canvas(Modifier.fillMaxWidth().height(72.dp)) {
            if (bars.isEmpty()) return@Canvas
            val gap = if (bars.size > 60) 0f else 2.dp.toPx()
            val width = ((size.width - gap * (bars.size - 1)) / bars.size).coerceAtLeast(1f)
            drawRect(palette.line, Offset(0f, size.height - 1f), Size(size.width, 1f))
            bars.forEachIndexed { index, bar ->
                val share = bar.optDouble("share").toFloat()
                if (share <= 0f) return@forEachIndexed
                val h = ((size.height - 1f) * share).coerceAtLeast(2f)
                drawRect(palette.accent.copy(alpha = if (index == bars.size - 1) 0.45f else 1f), Offset(index * (width + gap), size.height - 1f - h), Size(width, h))
            }
        }
        Row(Modifier.fillMaxWidth()) { Text(daily.optString("first"), style = Type.micro, color = palette.muted); Box(Modifier.weight(1f)); Text(daily.optString("last"), style = Type.micro, color = palette.muted) }
    }
}

@Composable
private fun Models(models: JSONObject) {
    val palette = LocalPalette.current
    Column(verticalArrangement = Arrangement.spacedBy(DesignTokens.space2)) {
        SectionLabel(models.optString("title"))
        Panel {
            models.list("rows").forEachIndexed { index, model ->
                if (index > 0) HorizontalDivider(color = palette.line)
                Row(Modifier.fillMaxWidth().padding(horizontal = DesignTokens.space4, vertical = DesignTokens.space3), horizontalArrangement = Arrangement.spacedBy(DesignTokens.space3)) {
                    Column(Modifier.weight(1f)) { Text(model.optString("name"), style = Type.body, color = palette.text); Text(model.optString("line"), style = Type.caption, color = palette.secondary) }
                    Text(model.optString("value"), style = Type.data, color = palette.text)
                }
            }
        }
    }
}

@Composable
private fun Places(places: JSONObject) {
    val palette = LocalPalette.current
    Column(verticalArrangement = Arrangement.spacedBy(DesignTokens.space2)) {
        SectionLabel(places.optString("title"))
        Panel {
            places.list("rows").forEach { place ->
                val top = place.optInt("depth") == 0
                Row(Modifier.fillMaxWidth().padding(start = if (top) DesignTokens.space4 else DesignTokens.space4 * 2, end = DesignTokens.space4, top = if (top) DesignTokens.space3 else DesignTokens.space2, bottom = if (top) DesignTokens.space3 else DesignTokens.space2),
                    horizontalArrangement = Arrangement.spacedBy(DesignTokens.space3)) {
                    Text(place.optString("name"), style = if (top) Type.body else Type.callout, color = if (top) palette.text else palette.secondary, modifier = Modifier.weight(1f))
                    Text(place.optString("value"), style = Type.data, color = if (top) palette.text else palette.secondary)
                }
            }
        }
        Text(places.optString("legend"), style = Type.caption, color = palette.muted)
    }
}

// Projects

@Composable
fun ProjectsPage(page: JSONObject, open: (String) -> Unit, back: () -> Unit) {
    val palette = LocalPalette.current
    // A project of several repositories is a list of its own, named above its rows; the personal workspace stands apart, since it is not one of the counted projects.
    val lists = mutableListOf<MutableList<JSONObject>>()
    for (project in page.list("projects").filterNot { it.optBoolean("personal") }) {
        val last = lists.lastOrNull()?.lastOrNull()
        if (last != null && last.optJSONObject("group")?.optString("id") == project.optJSONObject("group")?.optString("id") && project.optJSONObject("group") != null) lists.last().add(project) else lists.add(mutableListOf(project))
    }
    page.list("projects").filter { it.optBoolean("personal") }.takeIf { it.isNotEmpty() }?.let { lists.add(it.toMutableList()) }
    SettingsPage(back) {
        page.text("empty")?.let { NoteLine(it, palette.muted) }
        for (group in lists) {
            group.first().optJSONObject("group")?.let { named -> Column { SectionLabel(named.optString("name")); Text(named.optString("line"), style = Type.caption, color = palette.secondary) } }
            Panel {
                group.forEachIndexed { index, project ->
                    if (index > 0) HorizontalDivider(color = palette.line)
                    NavRow(project.optString("name"), project.text("line"), { open(project.optString("id")) }, Modifier.testTag("project-${project.optString("id")}"))
                }
            }
        }
        NoteLine(page.optString("foot"))
    }
}

@Composable
fun ProjectPage(project: JSONObject, settings: SettingsPages, back: () -> Unit) {
    val palette = LocalPalette.current
    val scope = rememberCoroutineScope()
    val id = project.optString("id")
    val enabled = settings.canChangeNow && id !in settings.changing
    fun configure(patch: JSONObject) { scope.launch { settings.configure(id, patch) } }
    SettingsPage(back) {
        Column(verticalArrangement = Arrangement.spacedBy(DesignTokens.space2)) {
            Text(project.optString("name"), style = Type.title, color = palette.text)
            project.text("path")?.let { Text(it, style = Type.data, color = palette.muted) }
        }
        val delivery = project.optJSONObject("delivery") ?: JSONObject()
        Heading(delivery.optString("title"), delivery.optString("description"))
        val fixed = delivery.text("fixed")
        if (fixed != null) NoteLine(fixed, palette.muted)
        else Panel {
            delivery.list("choices").forEachIndexed { index, choice ->
                if (index > 0) HorizontalDivider(color = palette.line)
                val picked = choice.optString("value") == delivery.optString("value")
                Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(enabled = enabled && !picked) { configure(JSONObject().put("delivery", choice.optString("value"))) }.padding(horizontal = DesignTokens.space4),
                    verticalAlignment = Alignment.CenterVertically) {
                    Text(choice.optString("label"), style = Type.body, color = palette.text, modifier = Modifier.weight(1f))
                    RadioButton(picked, null, colors = RadioButtonDefaults.colors(selectedColor = palette.accent, unselectedColor = palette.muted))
                }
            }
        }
        for (note in project.list("notes")) Text(note.optString("text"), style = Type.caption, color = if (note.optBoolean("warn")) palette.warning else palette.secondary)
        val asks = project.optJSONObject("asks") ?: JSONObject()
        Column {
            Text(asks.optString("title"), style = Type.headline, color = palette.text)
            Text(asks.optString("description"), style = Type.caption, color = palette.secondary)
        }
        SwitchRow(asks.optString("label"), asks.optBoolean("asksFirst"), enabled && !asks.optBoolean("fixed")) { configure(JSONObject().put("autonomy", !it)) }
        val rigor = project.optJSONObject("rigor") ?: JSONObject()
        Heading(rigor.optString("title"), rigor.optString("description"))
        val rigorFixed = rigor.text("fixed")
        if (rigorFixed != null) NoteLine(rigorFixed, palette.muted)
        else Pills(rigor.list("choices"), rigor.optString("value"), enabled) { configure(JSONObject().put("rigor", it)) }
        project.optJSONObject("cost")?.let { Cost(it, enabled) { patch -> configure(JSONObject().put("costLimit", patch)) } }
        ProblemLine(settings.problem)
    }
}

@Composable
private fun Heading(title: String, description: String) {
    val palette = LocalPalette.current
    Column { Text(title, style = Type.headline, color = palette.text); Text(description, style = Type.caption, color = palette.secondary) }
}

@Composable
private fun Cost(cost: JSONObject, enabled: Boolean, set: (Any) -> Unit) {
    val palette = LocalPalette.current
    val usd = cost.optDouble("usd")
    var amount by remember(usd) { mutableStateOf(if (usd == Math.rint(usd)) usd.toLong().toString() else usd.toString()) }
    val entered = amount.replace(',', '.').toDoubleOrNull()?.takeIf { it.isFinite() && it > 0 }
    Heading(cost.optString("title"), cost.optString("description"))
    Pills(cost.list("choices"), cost.optString("value"), enabled) { choice ->
        set(when (choice) { "follow" -> JSONObject.NULL; "none" -> JSONObject().put("none", true); else -> JSONObject().put("usd", usd) })
    }
    if (cost.optString("value") == "amount") Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(DesignTokens.space2)) {
        Text("$", style = Type.body, color = palette.muted)
        OutlinedTextField(amount, { amount = it }, Modifier.width(140.dp).testTag("project-cost-amount"), textStyle = Type.data, singleLine = true, enabled = enabled,
            label = { Text(cost.optString("amountLabel"), style = Type.caption) }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
        Spacer(Modifier.weight(1f))
        ChoiceButton(cost.optString("save"), Choice.Secondary, enabled = enabled && entered != null && entered != usd) { set(JSONObject().put("usd", entered!!)) }
    }
}

// Runbooks

@Composable
fun RunbooksPage(page: JSONObject, settings: SettingsPages, back: () -> Unit) {
    val palette = LocalPalette.current
    val scope = rememberCoroutineScope()
    SettingsPage(back) {
        NoteLine(page.optString("lead"))
        for (group in page.list("groups")) {
            Column(verticalArrangement = Arrangement.spacedBy(DesignTokens.space2)) {
                SectionLabel(group.optString("label"))
                group.text("empty")?.let { NoteLine(it, palette.muted) }
                val books = group.list("books")
                if (books.isNotEmpty()) Panel {
                    books.forEachIndexed { index, book ->
                        if (index > 0) HorizontalDivider(color = palette.line)
                        val line = listOfNotNull(book.text("description"), book.text("error")).joinToString("\n")
                        SwitchRow(book.optString("name"), book.optBoolean("enabled"), settings.canChangeNow && book.optString("id") !in settings.changing,
                            Modifier.testTag("runbook-${book.optString("id")}"), line.ifEmpty { null }) { scope.launch { settings.setRunbook(book.optString("id"), it) } }
                    }
                }
            }
        }
        ProblemLine(settings.problem)
        NoteLine(page.optString("foot"))
    }
}
