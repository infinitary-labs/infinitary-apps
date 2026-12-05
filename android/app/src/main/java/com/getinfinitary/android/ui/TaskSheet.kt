package com.getinfinitary.android.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.background
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.getinfinitary.android.R
import com.getinfinitary.android.net.PhoneError
import com.getinfinitary.android.net.Session
import com.getinfinitary.android.net.objects
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

/** The most a steer carries (`CARD_REPLY_MAX_CHARS`, src/shared/cards.ts), as `inf:task:steer` takes it. */
const val STEER_MAX_CHARS = 4_000

private enum class RecordTab(val title: Int) { Info(R.string.taskTabInfo), Crewmate(R.string.taskTabCrewmate) }

/** Whether a task has a Crewmate tab: a crewmate has started on it, so it has a session to read (`hasCrewmateTab`). */
fun hasCrewmateTab(task: JSONObject): Boolean = !task.isNull("startedAt")

/**
 * A task's record as a sheet, following the Mac's record card and the iPhone's (docs/android.md, "The task record"):
 * the status pill, Info, the Crewmate tab's transcript and its status line, and the record bar's moves. It reads the
 * record again each second while it is open and runs every move on the computer's own channels, never on a phone worker.
 */
@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
@Composable
fun TaskSheet(session: Session, row: JSONObject, onShowCard: (String) -> Unit, onDismiss: () -> Unit) {
    val palette = LocalPalette.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val id = row.optString("id")
    var detail by remember { mutableStateOf<JSONObject?>(null) }
    var crew by remember { mutableStateOf<List<JSONObject>?>(null) }
    var live by remember { mutableStateOf<JSONObject?>(null) }
    var unreadable by remember { mutableStateOf(false) }
    var now by remember { mutableStateOf(System.currentTimeMillis().toDouble()) }
    var tab by remember { mutableStateOf(RecordTab.Info) }
    var busy by remember { mutableStateOf<String?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    var dropping by remember { mutableStateOf<TaskRecord.End?>(null) }
    var stopping by remember { mutableStateOf(false) }
    var steer by remember { mutableStateOf("") }
    var held by remember { mutableStateOf<HeldSteer?>(null) }
    // The board row keeps the record current between reads; the record's own read adds what the board leaves out.
    val task = detail?.takeIf { it.optString("id") == id && it.optDouble("updatedAt", 0.0) >= row.optDouble("updatedAt", 0.0) } ?: row
    val crewmate = hasCrewmateTab(task)
    val state = TaskRecord.crewState(task, live)
    if (state != CrewState.Working) stopping = false

    suspend fun read() {
        runCatching { session.invoke("inf:tasks:detail", JSONArray().put(id)) as? JSONObject }.getOrNull()?.let { detail = it }
        if (tab == RecordTab.Crewmate && crewmate) {
            runCatching {
                val read = session.invoke("inf:tasks:crewmate", JSONArray().put(id)) as JSONObject
                val running = session.invoke("inf:tasks:crewmate:live", JSONArray().put(id)) as? JSONObject
                crew = read.optJSONArray("lines")?.objects() ?: emptyList(); live = running; unreadable = false
            }.onFailure { if (crew == null) unreadable = true }
        }
        now = System.currentTimeMillis().toDouble()
    }
    LaunchedEffect(id, tab) { while (true) { read(); delay(1_000) } }
    // The transcript that holds the steer retires it; an accepted one the transcript never shows is let go after a wait.
    LaunchedEffect(held, crew) { held?.let { if (it.settled(crew ?: emptyList())) held = null } }
    LaunchedEffect(held) { if (held != null) { delay(HeldSteer.WAIT_MS); held = null } }

    fun failure(error: Throwable) = (error as? PhoneError)?.let { it.detail ?: context.getString(it.words) } ?: context.getString(R.string.phoneSessionChangeFailed)

    /** One change; the record stays open after it, since it already shows the result. */
    fun send(control: String, call: Pair<String, JSONArray>, refused: (Throwable) -> Unit = {}, after: () -> Unit = {}) {
        if (busy != null) return
        busy = control; problem = null
        scope.launch {
            runCatching { session.change(call.first, call.second) }.onSuccess { after() }.onFailure { refused(it); problem = failure(it) }
            busy = null
            read()
        }
    }

    fun showCard() {
        if (busy != null) return
        busy = "show-card"; problem = null
        scope.launch {
            runCatching {
                session.change("inf:task:run", JSONArray().put(id).put("show-card"))
                val card = (session.invoke("inf:tasks:detail", JSONArray().put(id)) as? JSONObject)?.str("waitingCardId") ?: task.str("waitingCardId")
                if (card != null) { onShowCard(card); onDismiss() }
            }.onFailure { problem = failure(it) }
            busy = null
        }
    }

    ModalBottomSheet(onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = palette.panel) {
        Column(Modifier.fillMaxSize()) {
            Header(task, context, now)
            if (crewmate) TabStrip(tab) { tab = it }
            Box(Modifier.weight(1f).fillMaxWidth()) {
                when (tab) {
                    RecordTab.Info -> InfoTab(task, context)
                    RecordTab.Crewmate -> CrewTab(session, id, crew, live, unreadable, held?.text)
                }
            }
            HorizontalDivider(color = palette.line)
            Column(Modifier.fillMaxWidth().background(palette.panel).padding(DesignTokens.space4), verticalArrangement = Arrangement.spacedBy(DesignTokens.space3)) {
                problem?.let { Callout(it) }
                if (tab == RecordTab.Info) {
                    InfoBar(task, context, dropping, busy, session.canChange, onDrop = { end ->
                        TaskRecord.dropRefusal(task, end)?.let { problem = context.getString(it) } ?: run { dropping = end; problem = null }
                    }, onCancelDrop = { dropping = null }, onConfirmDrop = { end -> send("drop-confirm", TaskRecord.endCall(task, end)) { dropping = null } },
                        onDismissQuestion = { send("dismiss-question", TaskCalls.run(id, "dismiss-question")) },
                        onNext = { next ->
                            when (next) {
                                TaskRecord.Next.ShowCard -> showCard()
                                TaskRecord.Next.Starting -> {}
                                else -> send(next.move ?: "start-task", TaskCalls.run(id, next.move ?: "start-task"))
                            }
                        })
                } else {
                    CrewStatus(task, live, state, now, stopping, session.canChange && busy == null) {
                        stopping = true; send("stop", TaskCalls.stop(id))
                    }
                    if (state == CrewState.Closed) Text(stringResource(R.string.crewmateClosed), style = Type.callout, color = palette.muted)
                    else if (TaskControls.of(task, live).steer) Capsule(steer, { steer = it },
                        stringResource(if (state == CrewState.Working) R.string.crewmatePlaceholderWorking else R.string.crewmatePlaceholderIdle),
                        stringResource(R.string.phoneRecordSteer), enabled = session.canChange && busy == null) {
                        if (steer.length > STEER_MAX_CHARS) problem = context.getString(R.string.phoneRecordSteerTooLong)
                        else {
                            // The draft clears at the tap and the words stand in the transcript as Sending…; a refusal brings the draft back.
                            val words = steer
                            held = HeldSteer(words, Transcript.captainSent(crew ?: emptyList())); steer = ""
                            send("steer", TaskCalls.steer(id, words), refused = { error ->
                                // A lost answer may have gone through: it stays shown and the draft is not handed back to send twice.
                                if ((error as? PhoneError)?.words != R.string.phoneJoinUnconfirmed) { held = null; if (steer.isEmpty()) steer = words }
                            })
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun Header(task: JSONObject, context: android.content.Context, now: Double) {
    val palette = LocalPalette.current
    val status = TaskRecord.status(task)
    val reason = status.reason(context)
    val tone = when {
        status.mark == Mark.Waiting -> palette.accent
        status.mark == Mark.Interrupted || (status.mark == Mark.Dropped && task.str("closedReason") == "failed") -> palette.danger
        else -> palette.secondary
    }
    Column(Modifier.fillMaxWidth().padding(horizontal = DesignTokens.space5).padding(bottom = DesignTokens.space3)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(DesignTokens.space2)) {
            Dot(tone)
            Text(stringResource(status.mark.word), style = Type.callout, color = tone)
            if (reason.isNotEmpty()) Text("· $reason", style = Type.caption, color = palette.muted, modifier = Modifier.weight(1f, fill = false))
            Spacer(Modifier.weight(1f))
            Text(task.optString("key"), style = Type.data, color = palette.muted)
        }
        Spacer(Modifier.height(DesignTokens.space2))
        Text(task.optString("title"), style = Type.title, color = palette.text)
    }
}

@Composable
private fun TabStrip(tab: RecordTab, onTab: (RecordTab) -> Unit) {
    val palette = LocalPalette.current
    Row(Modifier.fillMaxWidth().padding(horizontal = DesignTokens.space5), horizontalArrangement = Arrangement.spacedBy(DesignTokens.space5)) {
        for (each in RecordTab.entries) {
            Column(Modifier.heightIn(min = 44.dp).clickable { onTab(each) }, verticalArrangement = Arrangement.Center) {
                Text(stringResource(each.title), style = Type.callout, color = if (each == tab) palette.accent else palette.secondary)
                Box(Modifier.padding(top = DesignTokens.space2).height(2.dp).fillMaxWidth().background(if (each == tab) palette.accent else palette.panel))
            }
        }
    }
    HorizontalDivider(color = palette.line)
}

/** Info follows the Mac's order for what a phone shows: what needs attention, the goal, then its facts. */
@Composable
private fun InfoTab(task: JSONObject, context: android.content.Context) {
    val palette = LocalPalette.current
    val status = TaskRecord.status(task)
    val failed = task.str("closedReason") == "failed"
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(DesignTokens.space5), verticalArrangement = Arrangement.spacedBy(DesignTokens.space4)) {
        if (failed || status.mark == Mark.Interrupted) {
            Column {
                Text(stringResource(if (failed) R.string.phoneRecordAttentionFailed else R.string.phoneRecordAttentionInterrupted), style = Type.callout, color = palette.danger)
                Text(task.str("problem") ?: stringResource(R.string.phoneRecordAttentionInterruptedGuidance), style = Type.callout, color = palette.secondary)
            }
        }
        task.str("goal")?.let { Fact(stringResource(R.string.phoneRecordGoal), it) }
        task.str("modelLabel")?.let { Fact(stringResource(R.string.phoneRecordModel), it) }
        val waits = task.optJSONArray("blockedBy")?.let { array -> (0 until array.length()).map { array.getString(it) } } ?: emptyList()
        if (waits.isNotEmpty()) Fact(stringResource(R.string.phoneRecordWaitsOn), waits.joinToString(", "))
    }
}

@Composable
private fun Fact(label: String, value: String) {
    val palette = LocalPalette.current
    Column {
        Micro(label)
        Spacer(Modifier.height(DesignTokens.space2))
        Text(value, style = Type.callout, color = palette.secondary)
    }
}

/** The record bar: Drop task or Decline at the leading edge, the next step at the trailing edge; Drop task asks once between them. */
@Composable
private fun InfoBar(
    task: JSONObject, context: android.content.Context, dropping: TaskRecord.End?, busy: String?, canChange: Boolean,
    onDrop: (TaskRecord.End) -> Unit, onCancelDrop: () -> Unit, onConfirmDrop: (TaskRecord.End) -> Unit,
    onDismissQuestion: () -> Unit, onNext: (TaskRecord.Next) -> Unit,
) {
    val palette = LocalPalette.current
    val bar = TaskRecord.bar(task)
    if (bar == null || (bar.end == null && bar.next == null)) return
    val enabled = canChange && busy == null
    val ending = dropping?.takeIf { it != TaskRecord.End.Dismiss && it == bar.end }
    if (ending != null) {
        Text(TaskRecord.dropQuestion(context, task, ending), style = Type.callout, color = palette.secondary)
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            ChoiceButton(stringResource(R.string.recordDropCancel), Choice.Secondary, enabled = busy == null) { onCancelDrop() }
            ChoiceButton(stringResource(R.string.recordDropTask), Choice.Danger, enabled = enabled) { onConfirmDrop(ending) }
        }
        return
    }
    TaskRecord.startNotice(context, task)?.let { Text(it, style = Type.callout, color = palette.warning) }
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
        when (bar.end) {
            TaskRecord.End.Dismiss -> ChoiceButton(stringResource(R.string.cardDecline), Choice.Secondary, enabled = enabled) { onDismissQuestion() }
            TaskRecord.End.Drop, TaskRecord.End.Stop -> ChoiceButton(stringResource(R.string.recordDropTask), Choice.Secondary, enabled = enabled) { onDrop(bar.end) }
            null -> Spacer(Modifier)
        }
        bar.next?.let { next ->
            ChoiceButton(stringResource(next.label), Choice.Primary, enabled = enabled && next != TaskRecord.Next.Starting && !bar.blocked) { onNext(next) }
        }
    }
}

/** The Crewmate tab's status line: Working with how long the turn has run and Stop, Paused, Waiting on you or Idle. */
@Composable
private fun CrewStatus(task: JSONObject, live: JSONObject?, state: CrewState, now: Double, stopping: Boolean, enabled: Boolean, onStop: () -> Unit) {
    val palette = LocalPalette.current
    val context = LocalContext.current
    val word = state.word ?: return
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        val since = live?.takeIf { !it.isNull("since") }?.optDouble("since")
        val duration = if (state == CrewState.Working && since != null) " · " + TaskRecord.elapsed(context, now - since) else ""
        Text(stringResource(word) + duration, style = Type.data, color = if (state == CrewState.Working) palette.accent else palette.secondary, modifier = Modifier.weight(1f))
        if (TaskControls.of(task, live).stop) {
            val stopped = stopping || task.str("activity") == "stopping"
            ChoiceButton(stringResource(if (stopped) R.string.crewmateStopping else R.string.crewmateStop), Choice.Secondary, enabled = enabled && !stopped) { onStop() }
        }
    }
}

/** The session as the Mac reads it, redacted; a result folds under its call and its whole text is read when the fold opens. */
@Composable
private fun CrewTab(session: Session, id: String, lines: List<JSONObject>?, live: JSONObject?, unreadable: Boolean, sending: String?) {
    val palette = LocalPalette.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val rows = remember(lines) { Transcript.rows(context, lines ?: emptyList()) }
    val opened = remember(id) { mutableStateMapOf<String, String>() }
    val liveWords = live?.str("text")?.takeIf { !live.isNull("since") }
    val listState = rememberLazyListState()
    var follow by remember { mutableStateOf(true) }
    LaunchedEffect(listState) { snapshotFlow { listState.isScrollInProgress }.collect { moving -> if (!moving) follow = !listState.canScrollForward } }
    val count = rows.size + (if (sending != null) 1 else 0) + if (liveWords != null) 1 else 0
    // It opens at its end and keeps the newest line in sight while the captain reads there; it stays where they scrolled otherwise.
    LaunchedEffect(count, liveWords) { if (follow && count > 0) listState.scrollToItem(count - 1) }
    if (lines == null && sending == null) {
        Text(stringResource(if (unreadable) R.string.crewmateUnreadable else R.string.crewmateEmpty), style = Type.callout, color = palette.muted, modifier = Modifier.padding(DesignTokens.space5))
        return
    }
    if (count == 0 || lines == null && sending == null) {
        Text(stringResource(R.string.crewmateEmpty), style = Type.callout, color = palette.muted, modifier = Modifier.padding(DesignTokens.space5))
        return
    }
    LazyColumn(Modifier.fillMaxSize(), state = listState, contentPadding = androidx.compose.foundation.layout.PaddingValues(DesignTokens.space4),
        verticalArrangement = Arrangement.spacedBy(DesignTokens.space3)) {
        items(rows, key = { it.id }) { row ->
            Column(Modifier.fillMaxWidth()) {
                row.label?.let { Text(it, style = Type.data, color = if (row.captain) palette.accent else palette.muted) }
                if (row.text.isNotEmpty()) Text(row.text, style = if (row.tool) Type.data else Type.callout, color = if (row.captain) palette.text else palette.secondary)
                row.note?.let { Text(it, style = Type.caption, color = palette.muted) }
                row.preview?.let { Text(it, style = Type.data, color = palette.muted) }
                row.fold?.let { fold ->
                    val whole = opened[row.id]
                    Text(if (whole == null) context.getString(R.string.crewmateOpen) else context.getString(R.string.crewmateFold), style = Type.data, color = palette.accent,
                        modifier = Modifier.heightIn(min = 44.dp).clickable {
                            if (whole != null) opened.remove(row.id)
                            else scope.launch {
                                val text = runCatching { (session.invoke("inf:tasks:crewmate:result", JSONArray().put(id).put(fold.ref)) as? JSONObject)?.optString("text") }.getOrNull()
                                opened[row.id] = text ?: context.getString(R.string.crewmateUnreadable)
                            }
                        })
                    whole?.let { Text(it, style = Type.data, color = palette.secondary) }
                }
            }
        }
        sending?.let { words ->
            item(key = "sending") {
                Column(Modifier.fillMaxWidth()) {
                    Text(words, style = Type.callout, color = palette.text)
                    Text(stringResource(R.string.phoneCommonSendingEllipsis), style = Type.caption, color = palette.muted)
                }
            }
        }
        liveWords?.let { words -> item(key = "live") { Text(words, style = Type.callout, color = palette.secondary) } }
    }
}
