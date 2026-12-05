package com.getinfinitary.android.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.getinfinitary.android.R
import com.getinfinitary.android.net.PhoneError
import com.getinfinitary.android.net.Session
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

/** The Now panel's groups, in its order (src/shared/nowPanel.ts). */
enum class TaskGroup(val title: Int) {
    Waiting(R.string.taskGroupWaiting), Working(R.string.taskGroupWorking), Queued(R.string.taskGroupQueued),
    Backlog(R.string.taskGroupBacklog), Landed(R.string.taskGroupLanded);

    companion object {
        /** `nowGroupOf` in src/shared/nowPanel.ts, read the same way from a board row. */
        fun of(task: JSONObject): TaskGroup? {
            val status = task.optString("status")
            val waitingCard = !task.isNull("waitingCardId")
            if (!task.isNull("answerNoteId") || !task.isNull("minimizedCardId")) return Waiting
            if (!task.isNull("requiredAction") && (status == "open" || status == "active")) return Waiting
            val phase = task.optJSONObject("startAttempt")?.optString("phase")
            if ((phase == "preparing" || phase == "checking" || (status == "active" && task.optString("activity") == "starting")) &&
                status != "done" && status != "dropped" && !waitingCard
            ) return Queued
            return when (status) {
                "done" -> if (task.optString("kind") == "work" || !task.isNull("requiredAction")) Landed else null
                "active" -> if (waitingCard) Waiting else if (task.has("backlogSince")) Backlog else Working
                "open" -> if (waitingCard) Waiting else if (task.optString("startPolicy") == "on-request") Backlog else Queued
                else -> null
            }
        }
    }
}

/** The channel and arguments each task control sends, as the computer's `inf:task:*` channels read them. */
object TaskCalls {
    /** `inf:task:run`: a move on the task's record; Drop task also sends the effects the captain reviewed. */
    fun run(id: String, op: String, review: JSONObject? = null) =
        "inf:task:run" to JSONArray().put(id).put(op).apply { if (review != null) put(review) }
    fun start(id: String) = run(id, "start-task")
    fun stop(id: String) = "inf:task:interrupt" to JSONArray().put(id)
    fun steer(id: String, words: String) = "inf:task:steer" to JSONArray().put(id).put(words)
}

@Composable
fun TasksScreen(session: Session, openTask: String? = null, onTaskOpened: () -> Unit = {}, onShowCard: (String) -> Unit = {}) {
    val palette = LocalPalette.current
    var open by remember { mutableStateOf<String?>(null) }
    // A widget tap's task opens once the board holds it, so a cold launch waits for the board; when it never does, the tap ends here.
    LaunchedEffect(openTask, session.tasks.size, session.boardRead) {
        if (openTask == null) return@LaunchedEffect
        if (session.tasks.any { it.optString("id") == openTask }) { open = openTask; onTaskOpened() }
        else if (session.boardRead) onTaskOpened()
    }
    val grouped = session.tasks.filter { it.isNull("parentId") || session.tasks.none { parent -> parent.optString("id") == it.optString("parentId") } }
        .mapNotNull { task -> TaskGroup.of(task)?.let { it to task } }
        .groupBy({ it.first }, { it.second })
    if (grouped.isEmpty()) {
        Text(stringResource(R.string.phoneTasksEmpty), style = Type.body, color = palette.secondary, modifier = Modifier.padding(DesignTokens.space5))
        return
    }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = androidx.compose.foundation.layout.PaddingValues(DesignTokens.space4)) {
        for (group in TaskGroup.entries) {
            val rows = grouped[group]?.sortedByDescending { it.optDouble("updatedAt") } ?: continue
            item(key = group.name) {
                Row(Modifier.padding(top = DesignTokens.space4, bottom = DesignTokens.space2), verticalAlignment = Alignment.CenterVertically) {
                    Micro(stringResource(group.title), color = if (group == TaskGroup.Waiting) palette.warning else palette.muted)
                    Text("  ${rows.size}", style = Type.micro, color = palette.muted)
                }
            }
            items(rows, key = { it.optString("id") }) { task -> TaskRow(task, group) { open = task.optString("id") } }
        }
    }
    open?.let { id -> session.tasks.firstOrNull { it.optString("id") == id }?.let { TaskSheet(session, it, onShowCard) { open = null } } }
}

@Composable
private fun TaskRow(task: JSONObject, group: TaskGroup, onClick: () -> Unit) {
    val palette = LocalPalette.current
    Row(
        Modifier.fillMaxWidth().heightIn(min = 52.dp).clickable(onClick = onClick).padding(vertical = DesignTokens.space2),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(DesignTokens.space3),
    ) {
        Dot(when (group) {
            TaskGroup.Waiting -> palette.warning
            TaskGroup.Working -> palette.accent
            else -> palette.idle
        })
        Text(task.optString("key"), style = Type.data, color = palette.muted)
        Text(task.optString("title"), style = Type.callout, color = palette.text, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
    }
    HorizontalDivider(color = palette.line)
}
