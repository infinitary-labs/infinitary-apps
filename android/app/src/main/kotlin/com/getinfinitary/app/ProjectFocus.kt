package com.getinfinitary.app

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.State
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.getinfinitary.kit.PhoneBoard
import com.getinfinitary.kit.PhoneCard
import com.getinfinitary.kit.PhoneCardLinks
import com.getinfinitary.kit.PhoneMessages
import com.getinfinitary.kit.PhoneProjectFocus
import com.getinfinitary.kit.PhoneSaved
import com.getinfinitary.kit.PhoneSession

/**
 * The phone's own project focus, picked from the Filter button (`PhoneProjectFocus`, docs/project-focus.md): it narrows
 * Tasks, Activity and Home's cards to one project. It is saved on the phone for the computer it was picked on, so a
 * relaunch opens on it; a project that leaves the board lets go by itself.
 */
@Stable
class ProjectFocus internal constructor(
    held: State<PhoneBoard?>,
    private val picked: State<String?>,
    private val through: State<PhoneProjectFocus.LetThrough>,
    private val newest: () -> PhoneBoard?,
    private val pick: (String?) -> Unit,
    private val point: (String) -> Unit,
) {
    // The board changes at every push while the crew works, and the workspace holds this: each part here draws its
    // readers again only when that part changes, so only a reader of `board` itself draws at every push.
    val board: PhoneBoard? by held
    private val read by derivedStateOf { board?.let(PhoneProjectFocus::pills) }
    val pills: PhoneProjectFocus.Pills get() = read ?: PhoneProjectFocus.Pills.none
    /** The project in focus, or null for All projects. */
    val focus: String? by derivedStateOf { picked.value?.let { PhoneProjectFocus.held(it, read) } }
    /** The project the message area's rounds are read for, or null for every project's while the board is not read. */
    val conversation: String? by derivedStateOf { if (board == null) null else focus }
    /** The Filter button shows only while there is a choice, two projects or more. */
    val offered: Boolean by derivedStateOf { pills.shown }
    val pill: PhoneProjectFocus.Pill? by derivedStateOf { focus?.let { id -> pills.projects.firstOrNull { it.id == id } } }
    /** The focused project's key, which every one of its tasks' keys starts with. */
    val key: String? by derivedStateOf { PhoneProjectFocus.key(focus, board) }
    val waitingElsewhere: Int by derivedStateOf { PhoneProjectFocus.waitingElsewhere(pills, focus) }

    /**
     * Focuses on a project, or on All projects with null. False, with nothing saved, when the session's own board no
     * longer offers the project: `board` follows it only once the screen has collected it, and a press can come first.
     */
    fun choose(project: String?): Boolean {
        if (project != null && newest()?.let(PhoneProjectFocus::pills)?.offers(project) != true) return false
        pick(project)
        return true
    }

    /** A card the person pointed at from Tasks or Activity comes forward on Home without moving the focus. */
    fun letThrough(card: String) = point(card)

    /** Home's cards without those the focus holds back. */
    fun cards(cards: List<PhoneCard>): List<PhoneCard> = PhoneProjectFocus.shown(cards, focus, if (focus == null) null else board, through.value)
}

@Composable
fun rememberProjectFocus(session: PhoneSession): ProjectFocus {
    val context = LocalContext.current
    val saved: PhoneSaved = remember { PreferencesSaved(context) }
    val board = session.taskBoard.collectAsState()
    val pin by session.mac.collectPart { it.pin }
    return remember(board, pin) {
        val picked = mutableStateOf(PhoneProjectFocus.saved(pin, saved))
        val through = mutableStateOf(PhoneProjectFocus.LetThrough())
        lateinit var focus: ProjectFocus
        focus = ProjectFocus(
            board, picked, through, newest = { session.taskBoard.value },
            pick = { project ->
                // As on the iPhone, a card pointed at stays only until the focus changes, so All projects and back holds it again.
                if (project != picked.value) through.value = PhoneProjectFocus.LetThrough()
                picked.value = project
                PhoneProjectFocus.save(project, pin, saved)
            },
            point = { card -> through.value = through.value.point(card, focus.focus) },
        )
        focus
    }
}

/** The pill under the bar while a project is in focus: its name, × to show every project, and what waits elsewhere. */
@Composable
fun FocusRow(session: PhoneSession, focus: ProjectFocus, openFilter: () -> Unit) {
    val palette = LocalPalette.current
    val pill = focus.pill ?: return
    Row(
        Modifier.fillMaxWidth().padding(horizontal = PhoneTheme.space4, vertical = 4.dp).testTag("focus-row"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            Modifier.clip(RoundedCornerShape(18.dp)).background(palette.accentDim).border(1.dp, palette.accent, RoundedCornerShape(18.dp))
                .clickable(role = Role.Button, onClick = openFilter).padding(start = PhoneTheme.space3),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(pill.name, style = PhoneFonts.subheadline.ownDirectionFromLeading(), color = palette.text, maxLines = 1, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false))
            IconButton(
                onClick = { focus.choose(null) },
                modifier = Modifier.size(36.dp).testTag("focus-clear").semantics { contentDescription = PhoneMessages.`shellProjectShowAll`() },
            ) { Icon(PhoneIcons.close, contentDescription = null, tint = palette.secondary, modifier = Modifier.size(14.dp)) }
        }
        val elsewhere = focus.waitingElsewhere
        if (elsewhere > 0) {
            Spacer(Modifier.width(PhoneTheme.space2))
            Text(
                PhoneMessages.`phoneFilterWaitingElsewhere`(`count` = elsewhere), style = PhoneFonts.caption, color = palette.warning,
                maxLines = 1, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.clickable(onClick = { focus.choose(null) }).testTag("focus-elsewhere"),
            )
        }
    }
}

/**
 * Filter: All projects, then each project with what waits on you, works and stands idle in it. A pick applies at once.
 * Opened from the keys, it starts on the checked row, so the arrows move from it and Enter picks: the arrows search only
 * among the focused node's neighbours, so from the sheet itself, which holds focus otherwise, they reach no row.
 * The rows stay as they were when the sheet opened: tasks start and stop at any moment, and a project that moved forward
 * then would slide another row under the finger. A project archived or removed meanwhile keeps its row, off.
 */
@Composable
fun FilterSheet(session: PhoneSession, focus: ProjectFocus, frosted: Boolean, fromKeys: Boolean, onClose: () -> Unit) {
    val palette = LocalPalette.current
    val checked = remember { FocusRequester() }
    // Android can bring an open sheet back before the board is read, so the rows are held from the first board on.
    val known by remember(focus) { derivedStateOf { focus.board != null } }
    val pills = remember(focus, known) { focus.pills }
    PhoneSheet(frosted, onClose) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = PhoneTheme.space4)
                .padding(bottom = PhoneTheme.space5).testTag("filter-sheet"),
            verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2),
        ) {
            Text(PhoneMessages.`phoneFilterTitle`(), style = PhoneFonts.title, color = palette.text)
            Text(PhoneMessages.`phoneFilterProject`(), style = PhoneFonts.callout, color = palette.secondary)
            // Before the first board no row is offered: All projects would read zero and a press would clear the saved focus.
            if (!known) {
                CircularProgressIndicator(color = palette.accent, modifier = Modifier.size(24.dp).testTag("filter-reading"), strokeWidth = 2.dp)
            } else {
                FilterChoice(PhoneMessages.`shellProjectAll`(), counts(pills.waiting, pills.working, pills.idle), focus.focus == null, "filter-all", checked) {
                    focus.choose(null); onClose()
                }
                for (pill in pills.projects) {
                    FilterChoice(pill.name, counts(pill.waiting, pill.working, pill.idle), focus.focus == pill.id, "filter-${pill.id}", checked, enabled = focus.pills.offers(pill.id)) {
                        if (focus.choose(pill.id)) onClose()
                    }
                }
            }
        }
        if (fromKeys) LaunchedEffect(checked, known) { if (known) runCatching { checked.requestFocus() } }
    }
}

private fun counts(waiting: Int, working: Int, idle: Int): String =
    PhoneMessages.`phoneFilterCounts`(`waiting` = PhoneCardLinks.number(waiting), `working` = PhoneCardLinks.number(working), `idle` = PhoneCardLinks.number(idle))

/** One row of Filter; the chosen row carries `checked`, the requester the sheet opens on. */
@Composable
private fun FilterChoice(name: String, counts: String, chosen: Boolean, tag: String, checked: FocusRequester, enabled: Boolean = true, pick: () -> Unit) {
    val palette = LocalPalette.current
    val shape = RoundedCornerShape(PhoneTheme.controlRadius)
    Row(
        Modifier.fillMaxWidth().alpha(if (enabled) 1f else 0.4f).clip(shape).background(if (chosen) palette.accentDim else palette.raised)
            .border(1.dp, if (chosen) palette.accent else palette.line, shape)
            .then(if (chosen) Modifier.focusRequester(checked) else Modifier)
            // A row keeps focus under touch: a swipe on a sheet the keys opened would otherwise take it from the row and
            // leave nothing in the sheet focused, and Escape would reach no one.
            .focusProperties { canFocus = true }
            // A row that is off stays clickable for the same reason: a disabled one drops its focus.
            .clickable(role = Role.RadioButton, onClick = pick)
            .semantics { selected = chosen; if (!enabled) disabled() }
            .padding(PhoneTheme.space3).testTag(tag),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(name, style = PhoneFonts.body.ownDirectionFromLeading(), color = palette.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(counts, style = PhoneFonts.caption, color = palette.secondary)
        }
        if (chosen) Icon(PhoneIcons.check, contentDescription = null, tint = palette.accent, modifier = Modifier.size(18.dp))
    }
}
