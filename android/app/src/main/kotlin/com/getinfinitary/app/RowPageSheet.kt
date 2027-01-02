package com.getinfinitary.app

import android.content.ClipData
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEvent
import androidx.compose.ui.input.key.key
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import com.getinfinitary.kit.PhoneMessages
import com.getinfinitary.kit.PhoneRowPage
import com.getinfinitary.kit.PhoneRowPages
import com.getinfinitary.kit.PhoneSession
import com.getinfinitary.kit.PhoneSettingRow
import com.getinfinitary.kit.PhoneSettingRow.Kind
import kotlinx.coroutines.launch

/** The shown computer's Settings pages that change things; none in the sample, which has no computer to change. */
val LocalRowPages = compositionLocalOf<PhoneRowPages?> { null }

/** Shows an open page over Settings, and has it read again when the computer is back, the app is in front or a setting changed. */
@Composable
internal fun RowPageSteps(session: PhoneSession, pages: PhoneRowPages, frosted: Boolean) {
    val page by pages.page.collectAsState()
    val revision by session.settingsRevision.collectAsState()
    val reach by session.reach.collectAsState()
    val reached by session.reachCount.collectAsState()
    LaunchedEffect(pages, revision, reach, reached) { pages.returned() }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { pages.returned() }
    DisposableEffect(pages) { onDispose { pages.close() } }
    page?.let { RowPageSheet(it, pages, frosted) }
}

/**
 * A Settings page that changes things (docs/android/settings-pages-that-change.md), drawn row by row as the computer's
 * script answers it, the iPhone's `PhoneRowPageSheet`. Every kind of row in the script's closed list is drawn here.
 */
@Composable
private fun RowPageSheet(page: PhoneRowPage, pages: PhoneRowPages, frosted: Boolean) {
    // Escape goes back a page before it closes the sheet, as Back does, and so does Ctrl+[.
    val keys = { event: KeyEvent, _: Boolean ->
        (page.under && (event.key == Key.Escape || PhoneKeyCommand.Back.matches(event))).also { if (it) pages.back() }
    }
    PhoneSheet(frosted, onClose = pages::close, tall = true, onKey = keys) {
        // The sheet's own Back puts it away; a page under another goes back to it first.
        BackHandler(enabled = page.under, onBack = pages::back)
        RowPageBody(page, pages::press, pages::seal, pages::back)
    }
}

/** One stretch of rows: those of a list share one card, the rest stand alone. */
private fun blocksOf(rows: List<PhoneSettingRow>): List<List<PhoneSettingRow>> = buildList<MutableList<PhoneSettingRow>> {
    for (row in rows) if (isListed(row) && lastOrNull()?.let { isListed(it.first()) } == true) last() += row else add(mutableListOf(row))
}

private fun isListed(row: PhoneSettingRow) = when (row.kind) {
    Kind.Line, Kind.Switch, Kind.Link -> true
    // A way in, and a thing to pick from a list, are rows; the rest of what presses is a button.
    Kind.Action -> row.opens || row.note != null
    else -> false
}

/** Where the keyboard goes as a question comes and goes: the row, and the focus it takes there. */
private class RowLanding(val row: String?, val focus: FocusRequester)

private val LocalRowLanding = compositionLocalOf<RowLanding?> { null }

@Composable
private fun Modifier.landsFor(row: PhoneSettingRow): Modifier {
    val landing = LocalRowLanding.current
    return if (landing != null && landing.row == row.id) focusRequester(landing.focus) else this
}

/** A question takes its button's place, so the keyboard goes with it: to No, and back to the button once it takes a press. */
@Composable
private fun rememberRowLanding(rows: List<PhoneSettingRow>): RowLanding {
    val focus = remember { FocusRequester() }
    val question = rows.firstOrNull { it.kind == Kind.Question }?.id
    var last by remember { mutableStateOf<String?>(null) }
    SideEffect { if (question != null) last = question }
    val row = question ?: last?.removePrefix("ask:")
    var due by remember { mutableStateOf(false) }
    LaunchedEffect(question) { due = row != null }
    val ready = rows.any { it.id == row && it.live }
    // A button's answer on its way leaves it unable to hold focus, so this waits for it. In touch mode no button takes focus.
    LaunchedEffect(due, ready) { if (due && ready) { runCatching { focus.requestFocus() }; due = false } }
    return RowLanding(row, focus)
}

@Composable
internal fun ColumnScope.RowPageBody(page: PhoneRowPage, onPress: (String, String) -> Unit, onSeal: (String, String) -> Unit, onBack: () -> Unit) {
    val palette = LocalPalette.current
    // A page under another starts at its own top, and keeps nothing typed on the last one.
    key(page.id) {
        CompositionLocalProvider(LocalRowLanding provides rememberRowLanding(page.rows)) { Column(
            Modifier.fillMaxWidth().weight(1f, fill = false).verticalScroll(rememberScrollState().also { PhoneMotion.Scroll(it) })
                .padding(horizontal = PhoneTheme.space5).padding(bottom = PhoneTheme.space5).testTag("row-page"),
            verticalArrangement = Arrangement.spacedBy(PhoneTheme.space4),
        ) {
            if (page.under) Row(
                Modifier.heightIn(min = 48.dp).clickable(role = Role.Button, onClick = onBack).testTag("row-page-back"),
                horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2), verticalAlignment = Alignment.CenterVertically,
            ) {
                BackChevron(16.dp, palette.accent)
                Text(PhoneMessages.`shellTopBarBack`(), style = PhoneFonts.body, color = palette.accent)
            }
            Text(page.title, style = PhoneFonts.title, color = palette.text, modifier = Modifier.semantics { heading() }.testTag("row-page-title"))
            val problem = page.problem
            if (problem != null && problem.row == null) Problem(problem.text)
            for (rows in blocksOf(page.rows)) key(rows.first().id) {
                Column(verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
                    if (isListed(rows.first())) Rows(rows) { Listed(it, onPress) } else Alone(rows.first(), onPress, onSeal)
                    if (problem != null && rows.any { it.id == problem.row }) Problem(problem.text)
                }
            }
        } }
    }
}

@Composable
private fun Problem(words: String) {
    Text(
        words, style = PhoneFonts.callout, color = LocalPalette.current.warning,
        modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }.testTag("row-page-problem"),
    )
}

// Rows of a list

@Composable
private fun Listed(row: PhoneSettingRow, onPress: (String, String) -> Unit) {
    val palette = LocalPalette.current
    val context = LocalContext.current
    val inset = Modifier.padding(horizontal = PhoneTheme.space4, vertical = PhoneTheme.space3)
    val arranged = Arrangement.spacedBy(PhoneTheme.space3)
    val full = Modifier.fillMaxWidth().heightIn(min = 48.dp)
    when (row.kind) {
        Kind.Switch -> Row(full.then(inset), horizontalArrangement = arranged, verticalAlignment = Alignment.CenterVertically) {
            Words(row.label.orEmpty(), row.note, Modifier.weight(1f))
            if (row.busy) Working()
            SettingsSwitch(row.on, row.live, row.label.orEmpty(), "row-${row.id}") { on -> onPress(row.id, if (on) "on" else "off") }
        }
        Kind.Action, Kind.Link -> Row(
            full.landsFor(row).clickable(enabled = row.live, role = Role.Button) { row.url?.let { openSignInPage(context, it) } ?: onPress(row.id, "") }
                .then(inset).testTag("row-${row.id}"),
            horizontalArrangement = arranged, verticalAlignment = Alignment.CenterVertically,
        ) {
            val color = when {
                row.off -> palette.muted
                row.tone == PhoneSettingRow.Tone.Danger -> palette.danger
                else -> palette.text
            }
            Words(row.label.orEmpty(), row.note, Modifier.weight(1f), color)
            if (row.busy) Working()
            row.value?.let { Value(it) }
            if (row.opens) RowChevron()
        }
        else -> Row(
            full.then(inset).semantics(mergeDescendants = true) {}.testTag("row-${row.id}"),
            horizontalArrangement = arranged, verticalAlignment = Alignment.CenterVertically,
        ) {
            Words(row.label.orEmpty(), row.note, Modifier.weight(1f))
            row.value?.let { Value(it) }
        }
    }
}

@Composable
private fun Words(label: String, note: String?, modifier: Modifier, color: Color = LocalPalette.current.text) {
    Column(modifier, verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(label, style = PhoneFonts.body, color = color)
        if (note != null) Text(note, style = PhoneFonts.caption, color = LocalPalette.current.secondary)
    }
}

@Composable
private fun Value(words: String) =
    Text(words, style = PhoneFonts.callout, color = LocalPalette.current.secondary, textAlign = TextAlign.End, modifier = Modifier.widthIn(max = 180.dp))

@Composable
private fun Working() = CircularProgressIndicator(Modifier.size(16.dp), color = LocalPalette.current.secondary, strokeWidth = 2.dp)

// Rows that stand alone

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Alone(row: PhoneSettingRow, onPress: (String, String) -> Unit, onSeal: (String, String) -> Unit) {
    val palette = LocalPalette.current
    val danger = row.tone == PhoneSettingRow.Tone.Danger
    when (row.kind) {
        Kind.Group -> Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            row.label?.let { Text(it, style = PhoneFonts.headline, color = palette.text, modifier = Modifier.semantics { heading() }) }
            row.note?.let { Text(it, style = PhoneFonts.caption, color = palette.secondary) }
        }
        Kind.Pick -> Options(row, onPress)
        Kind.Text, Kind.LongText, Kind.Sealed, Kind.Amount, Kind.Hours -> Field(row, onPress, onSeal)
        Kind.Action -> Box(Modifier.landsFor(row)) {
            PhoneButton(
                row.label.orEmpty(), primary = row.tone == PhoneSettingRow.Tone.Primary, danger = danger, enabled = row.live, tag = "row-${row.id}",
            ) { onPress(row.id, "") }
        }
        Kind.Question -> Column(verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
            Text(
                row.text.orEmpty(), style = PhoneFonts.callout, color = palette.text,
                modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }.testTag("row-question"),
            )
            FlowRow(horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
                PhoneButton(row.yes.orEmpty(), primary = !danger, danger = danger, tag = "row-question-yes") { onPress(row.id, "yes") }
                Box(Modifier.landsFor(row)) { PhoneButton(row.no.orEmpty(), tag = "row-question-no") { onPress(row.id, "no") } }
            }
        }
        Kind.Copy -> CopyRow(row)
        Kind.Progress -> Column(
            Modifier.semantics(mergeDescendants = true) {}.testTag("row-${row.id}"), verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2),
        ) {
            Row(horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2), verticalAlignment = Alignment.CenterVertically) {
                if (row.share == null) Working()
                Text(row.label.orEmpty(), style = PhoneFonts.callout, color = palette.secondary)
            }
            row.share?.let { share ->
                LinearProgressIndicator({ share.toFloat().coerceIn(0f, 1f) }, Modifier.fillMaxWidth(), color = palette.accent, trackColor = palette.line)
            }
        }
        else -> NoteLine(row.text.orEmpty(), if (row.tone == PhoneSettingRow.Tone.Warn) palette.warning else palette.secondary, "row-${row.id}")
    }
}

@Composable
private fun CopyRow(row: PhoneSettingRow) {
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    Column(verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
        row.label?.let { SectionLabel(it) }
        SelectionContainer {
            Text(
                row.text.orEmpty(), style = PhoneFonts.mono.copy(textDirection = TextDirection.Ltr, textAlign = TextAlign.Left),
                color = LocalPalette.current.text, modifier = Modifier.testTag("row-${row.id}"),
            )
        }
        PhoneButton(PhoneMessages.`cardNoteCopy`(), tag = "row-${row.id}-copy") {
            scope.launch { clipboard.setClipEntry(ClipEntry(ClipData.newPlainText(row.label.orEmpty(), row.text.orEmpty()))) }
        }
    }
}

/** One choice as a list, the chosen one marked: a model's name needs its whole line, which segments cannot give. */
@Composable
private fun Options(row: PhoneSettingRow, onPress: (String, String) -> Unit) {
    val palette = LocalPalette.current
    Column(
        Modifier.selectableGroup().semantics { contentDescription = row.label.orEmpty() }, verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2),
    ) {
        row.note?.let { Text(it, style = PhoneFonts.caption, color = palette.secondary) }
        Rows(row.options) { option ->
            val on = option.id == row.value
            val live = row.live && !option.off
            Row(
                Modifier.fillMaxWidth().heightIn(min = 48.dp)
                    .selectable(on, enabled = live, role = Role.RadioButton) { if (!on) onPress(row.id, option.id) }
                    .padding(horizontal = PhoneTheme.space4, vertical = PhoneTheme.space3).testTag("row-${row.id}=${option.id}"),
                horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space3), verticalAlignment = Alignment.CenterVertically,
            ) {
                Words(option.label, option.note, Modifier.weight(1f), if (live || on) palette.text else palette.muted)
                if (on && row.busy) Working()
                Radio(on)
            }
        }
    }
}

/** What a field holds until it is sent: in memory alone, never in the window's saved state, since a key may be typed here. */
@Composable
private fun Field(row: PhoneSettingRow, onPress: (String, String) -> Unit, onSeal: (String, String) -> Unit) {
    val palette = LocalPalette.current
    val kept = when (row.kind) {
        Kind.Hours -> "${row.from.orEmpty()}-${row.to.orEmpty()}"
        Kind.Sealed -> ""
        else -> row.value.orEmpty()
    }
    var draft by remember { mutableStateOf<String?>(null) }
    val text = draft ?: kept
    val ready = row.live && (row.kind != Kind.Sealed || text.isNotEmpty())
    val type: (String) -> Unit = { next ->
        draft = next
        // A field with no button tells the page every keystroke, as a search does.
        if (row.send == null) onPress(row.id, next)
    }
    val save = {
        if (ready && row.send != null) {
            draft = null
            when (row.kind) {
                Kind.Sealed -> onSeal(row.id, text)
                Kind.Amount -> onPress(row.id, text.replace(',', '.'))
                else -> onPress(row.id, text)
            }
        }
    }
    val done = if (row.send == null) ImeAction.Search else ImeAction.Done
    Column(verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
        Text(row.label.orEmpty(), style = PhoneFonts.caption, color = palette.secondary)
        row.standing?.let { Text(it, style = PhoneFonts.callout, color = palette.text) }
        Row(horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2), verticalAlignment = Alignment.CenterVertically) {
            row.before?.let { Text(it, style = PhoneFonts.body, color = palette.muted) }
            if (row.kind == Kind.Hours) text.split("-").let { times ->
                // Typed as HH:MM, which the page checks before anything is sent.
                listOf("from", "to").forEachIndexed { side, name ->
                    PhoneField(
                        times.getOrElse(side) { "" }, { next -> type(if (side == 0) "$next-${times.getOrElse(1) { "" }}" else "${times[0]}-$next") },
                        "00:00", Modifier.weight(1f), tag = "row-${row.id}-$name", singleLine = true, enabled = row.live, label = row.label,
                    )
                }
            } else PhoneField(
                text, type, row.placeholder.orEmpty(), if (row.kind == Kind.Amount) Modifier.widthIn(max = 140.dp) else Modifier.weight(1f),
                tag = "row-${row.id}", singleLine = row.kind != Kind.LongText, minLines = if (row.kind == Kind.LongText) 3 else 1,
                enabled = !row.off || row.send == null, secret = row.kind == Kind.Sealed, label = row.label,
                keyboard = KeyboardOptions(
                    keyboardType = when (row.kind) {
                        Kind.Sealed -> KeyboardType.Password
                        Kind.Amount -> KeyboardType.Decimal
                        else -> KeyboardType.Text
                    },
                    autoCorrectEnabled = false, imeAction = if (row.kind == Kind.LongText) ImeAction.Default else done,
                ),
                actions = KeyboardActions(onDone = { save() }),
            )
            row.after?.let { Text(it, style = PhoneFonts.body, color = palette.muted) }
        }
        row.note?.let { Text(it, style = PhoneFonts.caption, color = palette.secondary) }
        row.send?.let { PhoneButton(it, enabled = ready, tag = "row-${row.id}-send", onClick = save) }
    }
}
