package com.getinfinitary.android.ui

import android.content.Context
import android.text.format.DateFormat
import android.text.format.DateUtils
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.getinfinitary.android.R
import com.getinfinitary.android.net.RevisedPart
import com.getinfinitary.android.net.ThreadState
import com.getinfinitary.android.net.contributorWords
import com.getinfinitary.android.net.messageWords
import com.getinfinitary.android.net.revisedParts
import com.getinfinitary.android.net.threadCue
import com.getinfinitary.android.net.whoWords
import org.json.JSONObject
import java.util.Date

/** The words after a plural catalog entry's count, in the form the phone's language picks. */
internal fun Context.plural(id: Int, count: Int) = resources.getQuantityString(id, count).fill("count" to count.toString())

/** The revised line under a card's title: when the version on the stage was written and how much of it is new (`revisedLine`, PhoneCards.swift). */
fun revisedLine(context: Context, changes: JSONObject, now: Long = System.currentTimeMillis()): String {
    val at = changes.optDouble("at").toLong()
    val flags = DateUtils.FORMAT_SHOW_TIME or if (DateUtils.isToday(at)) 0 else DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_ABBREV_MONTH
    val time = DateUtils.formatDateTime(context, at, flags)
    return revisedParts(changes.optInt("added"), changes.optInt("removed"), changes.optBoolean("rewritten")).joinToString(" · ") { part ->
        when (part) {
            is RevisedPart.Revised -> context.getString(if (part.rewritten) R.string.cardRevisedRewritten else R.string.cardRevisedRevised).fill("time" to time)
            is RevisedPart.PartsNew -> context.plural(R.plurals.cardRevisedPartsNew, part.count)
            is RevisedPart.Removed ->
                if (part.afterNew) context.getString(R.string.cardRevisedRemoved).fill("count" to part.count.toString())
                else context.plural(R.plurals.cardRevisedPartsRemoved, part.count)
        }
    }
}

/** The words a thread's state shows at the face's foot: working, how many replies are new, or how many messages there are. */
fun threadStateWords(context: Context, state: ThreadState): String = when (state) {
    ThreadState.Working -> context.getString(R.string.cardThreadWorking)
    is ThreadState.New -> context.getString(R.string.cardThreadNewCount).fill("count" to state.count.toString())
    is ThreadState.Count -> context.plural(R.plurals.cardThreadMessageCount, state.count)
}

@Composable
private fun whoColor(who: String): Color {
    val palette = LocalPalette.current
    return when (who) { "captain" -> palette.captain; "host" -> palette.secondary; else -> palette.accent }
}

/** A small accent dot on the corner of the chevron: something is new behind it. */
@Composable
private fun Chevron(back: Boolean, marked: Boolean) {
    val palette = LocalPalette.current
    Box {
        Icon(if (back) Icons.chevronLeft else Icons.chevronRight, null, Modifier.size(18.dp), tint = palette.muted)
        if (marked) Box(Modifier.align(Alignment.TopEnd).size(6.dp).clip(CircleShape).background(palette.accent).testTag("thread-dot"))
    }
}

/**
 * The face's foot row, the iPhone's latest line: who wrote last in their color and the newest words on one line, then
 * working, the replies new since the back last showed, or how many messages there are. A tap turns the card over.
 */
@Composable
fun LatestLine(messages: List<JSONObject>, state: ThreadState, onTurn: () -> Unit) {
    val palette = LocalPalette.current
    val context = LocalContext.current
    val last = messages.last()
    val who = last.optString("who").ifEmpty { "host" }
    Row(Modifier.fillMaxWidth().defaultMinSize(minHeight = 48.dp).clickable(onClick = onTurn).padding(horizontal = DesignTokens.space4).testTag("thread-cue"),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(DesignTokens.space2)) {
        Text(whoWords(who)?.let(context::getString) ?: who, style = Type.data, color = whoColor(who))
        Text(threadCue(last, context.getString(R.string.shellLastTurnPictureOnly)), style = Type.caption, maxLines = 1, overflow = TextOverflow.Ellipsis,
            color = if (who == "host") palette.muted else palette.secondary, modifier = Modifier.weight(1f))
        Text(threadStateWords(context, state), style = Type.data, color = if (state is ThreadState.New) palette.accent else palette.muted)
        if (state == ThreadState.Working) CircularProgressIndicator(Modifier.size(12.dp), strokeWidth = 1.5.dp, color = palette.muted)
        Chevron(back = false, marked = state is ThreadState.New)
    }
}

/** The back's head: the way back to the card, the thread's count and the card's title. */
@Composable
fun ThreadHead(title: String, count: Int, updated: Boolean, onReturn: () -> Unit) {
    val palette = LocalPalette.current
    val context = LocalContext.current
    Column(Modifier.fillMaxWidth().padding(horizontal = DesignTokens.space4)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Row(Modifier.defaultMinSize(minHeight = 48.dp).clickable(onClick = onReturn).testTag("thread-return"),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(DesignTokens.space2)) {
                Chevron(back = true, marked = updated)
                Text(context.getString(R.string.cardThreadCard).replaceFirstChar { it.uppercase() }, style = Type.callout, color = palette.secondary)
                // The word the dot stands for, which a screen reader says in place of the dot.
                if (updated) Text(context.getString(R.string.cardThreadCardUpdated), style = Type.data, color = palette.accent, modifier = Modifier.testTag("thread-updated"))
            }
            Box(Modifier.weight(1f))
            Micro(context.getString(R.string.cardThreadCount).fill("count" to count.toString()), modifier = Modifier.testTag("thread-count"))
        }
        Text(title, style = Type.caption, color = palette.muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/** The thread: each message under its writer's short name and time, then the working line while the author is at it. */
@Composable
fun ThreadMessages(messages: List<JSONObject>, working: Boolean, scroll: ScrollState, modifier: Modifier = Modifier) {
    val palette = LocalPalette.current
    val context = LocalContext.current
    // The thread opens at its foot, and follows the messages that arrive.
    LaunchedEffect(messages.size) { androidx.compose.runtime.withFrameNanos { }; scroll.scrollTo(Int.MAX_VALUE) }
    Column(modifier.verticalScroll(scroll).padding(DesignTokens.space4), verticalArrangement = Arrangement.spacedBy(DesignTokens.space3)) {
        for (message in messages) {
            val who = message.optString("who").ifEmpty { "host" }
            Column(Modifier.testTag("thread-message")) {
                Row(horizontalArrangement = Arrangement.spacedBy(DesignTokens.space2), verticalAlignment = Alignment.CenterVertically) {
                    Text(whoWords(who)?.let(context::getString) ?: who, style = Type.data, color = whoColor(who))
                    if (message.has("at")) Text(DateFormat.getTimeFormat(context).format(Date(message.optDouble("at").toLong())), style = Type.micro, color = palette.muted)
                }
                Text(messageWords(message), style = Type.callout, color = if (who == "host") palette.secondary else palette.text)
                val contributor = contributorWords(who == "host", message.optJSONObject("contributor")?.optString("label")?.ifEmpty { null }, message.optBoolean("clarification"))
                if (contributor != null) {
                    Text(context.getString(contributor).fill("label" to (message.optJSONObject("contributor")?.optString("label") ?: "")), style = Type.micro, color = palette.muted)
                }
            }
        }
        if (working) {
            Row(horizontalArrangement = Arrangement.spacedBy(DesignTokens.space2), verticalAlignment = Alignment.CenterVertically, modifier = Modifier.testTag("thread-working")) {
                Text(context.getString(R.string.cardThreadWorking), style = Type.data, color = palette.secondary)
                CircularProgressIndicator(Modifier.size(12.dp), strokeWidth = 1.5.dp, color = palette.muted)
            }
        }
    }
}
