package com.getinfinitary.android.ui

import android.content.Context
import com.getinfinitary.android.R
import com.getinfinitary.android.net.objects
import org.json.JSONArray
import org.json.JSONObject

/** A value the computer sent, or null when it is missing, JSON null or empty (Android's `optString` would read null as "null"). */
internal fun JSONObject.str(name: String): String? = if (isNull(name)) null else optString(name).ifEmpty { null }

/** The words a task is marked with, in the order of the Tasks panel's status words (src/shared/taskPresentation.ts). */
enum class Mark(val word: Int) {
    Backlog(R.string.phoneTaskFactsStatusBacklog), Queued(R.string.phoneTaskFactsStatusQueued), Starting(R.string.phoneTaskFactsStatusStarting),
    Working(R.string.phoneTaskFactsStatusWorking), Idle(R.string.phoneTaskFactsStatusIdle), Interrupted(R.string.phoneTaskFactsStatusInterrupted),
    Waiting(R.string.phoneTaskFactsStatusWaiting), Done(R.string.phoneTaskFactsStatusDone), Dropped(R.string.phoneTaskFactsStatusDropped),
}

/** The record's pill: a mark and the reason beside it, worded when read so it follows the phone's language. */
class RecordStatus(val mark: Mark, private val said: (Context) -> String = { "" }) {
    fun reason(context: Context): String = said(context)
}

/** Where the crewmate stands, as the Crewmate tab's status line says it (`crewmateState.ts`). */
enum class CrewState(val word: Int?) {
    Working(R.string.crewmateWorking), Paused(R.string.crewmatePaused), Waiting(R.string.crewmateWaiting), Idle(R.string.crewmateIdle), Closed(null),
}

/** What a task's Crewmate tab offers: Stop while its turn runs, Steer while there is a session to send to. */
data class TaskControls(val stop: Boolean, val steer: Boolean) {
    companion object {
        fun of(task: JSONObject, live: JSONObject? = null): TaskControls {
            val state = TaskRecord.crewState(task, live)
            val neverStarted = task.str("status") == "open" && task.isNull("startedAt")
            return TaskControls(stop = state == CrewState.Working, steer = state != CrewState.Closed && !neverStarted)
        }
    }
}

/**
 * The Mac's task record read from a task's own fields, as the iPhone reads it (`PhoneRecord`, ios/.../PhoneRecordRules.swift):
 * the pill's status, the record bar, the Crewmate tab's state and Drop task's question. Nothing here reads prose.
 */
object TaskRecord {
    private fun text(words: String): (Context) -> String = { words }
    private fun catalog(id: Int): (Context) -> String = { it.getString(id) }

    /** `taskStatusOf` for the cases a phone can read from a record without the computer's own place and posture words. */
    fun status(task: JSONObject): RecordStatus {
        val status = task.str("status")
        val closed = task.str("closedReason")
        val required = task.optJSONObject("requiredAction")
        val onRequest = task.str("startPolicy") == "on-request"
        if (status == "done") {
            return RecordStatus(Mark.Done, required?.str("result")?.let(::text) ?: if (closed == "answered") catalog(R.string.phoneTaskFactsClosedAnswered) else text(""))
        }
        if (status == "dropped") {
            return RecordStatus(Mark.Dropped, required?.str("result")?.let(::text) ?: if (closed == "failed") catalog(R.string.phoneTaskFactsClosedFailed) else text(""))
        }
        if (required != null) {
            return RecordStatus(Mark.Waiting, if (required.str("state") == "blocked") catalog(R.string.phoneTaskFactsWaitingPrerequisites) else text(""))
        }
        if (!task.isNull("answerNoteId")) return RecordStatus(Mark.Waiting, catalog(R.string.phoneTaskFactsAnswerReady))
        if (!task.isNull("waitingCardId")) {
            return RecordStatus(Mark.Waiting, catalog(if (task.optBoolean("waitingCardMerges")) R.string.phoneTaskFactsWaitingMerge else R.string.phoneTaskFactsDecisionReady))
        }
        val phase = task.optJSONObject("startAttempt")?.str("phase")
        if (phase == "preparing" || phase == "checking" || (status == "active" && task.str("activity") == "starting")) return RecordStatus(Mark.Starting)
        if (status == "active" && !task.isNull("backlogSince")) return RecordStatus(Mark.Backlog, catalog(R.string.phoneTaskFactsStartedInBacklog))
        if (!task.isNull("startNotice") && (status == "open" || status == "active")) {
            return RecordStatus(if (onRequest) Mark.Backlog else Mark.Queued, catalog(R.string.phoneTaskFactsCouldNotStart))
        }
        val flags = task.optJSONObject("flags")
        if (status == "open") {
            val mark = if (onRequest) Mark.Backlog else Mark.Queued
            val parts = task.optJSONObject("children")?.optInt("total") ?: 0
            val wait = task.optJSONObject("queueWait")?.str("line")
            return RecordStatus(mark) { context ->
                wait ?: when {
                    flags?.optBoolean("blocked") == true -> context.getString(R.string.phoneTaskFactsBlockedByAnother)
                    flags?.optBoolean("held") == true -> context.getString(R.string.phoneTaskFactsHeld)
                    parts > 0 -> context.resources.getQuantityString(R.plurals.phoneTaskFactsPartsDoWork, parts).fill("count" to parts.toString())
                    else -> context.getString(if (onRequest) R.string.phoneTaskFactsStartsOnStart else R.string.phoneTaskFactsStartsWhenReady)
                }
            }
        }
        val waits = task.optJSONArray("blockedBy")?.let { array -> (0 until array.length()).map { array.getString(it) } } ?: emptyList()
        val posture = task.optJSONObject("workPosture")
        val dependency = posture?.str("reason") == "dependency" && waits.isNotEmpty()
        val running = task.str("activity") == "running" || task.str("activity") == "starting"
        val reason: (Context) -> String = when {
            dependency -> { context ->
                if (waits.size == 1) context.getString(R.string.phoneTaskFactsWaitingOnKey).fill("key" to waits[0])
                else context.resources.getQuantityString(R.plurals.phoneTaskFactsWaitingOnTasks, waits.size).fill("count" to waits.size.toString())
            }
            // The posture's own words are the computer's; a phone leaves them out rather than word them differently.
            posture != null -> text("")
            running -> catalog(R.string.phoneTaskFactsStatusWorking)
            task.str("activity") == "interrupted" -> catalog(R.string.phoneTaskFactsWorkInterrupted)
            else -> catalog(R.string.phoneTaskFactsPostureInactive)
        }
        if (posture?.str("state") == "active" || (posture == null && running)) return RecordStatus(Mark.Working, reason)
        if (task.str("activity") == "interrupted") return RecordStatus(Mark.Interrupted, reason)
        return RecordStatus(Mark.Idle, reason)
    }

    /** The end slot at the bar's leading edge. */
    enum class End(val op: String) { Drop("drop-task"), Stop("stop-task"), Dismiss("dismiss-question") }

    /** The next slot at the bar's trailing edge; `move` is the computer's own move its button runs on `inf:task:run`. */
    enum class Next(val label: Int, val move: String?) {
        Start(R.string.recordStart, "start-task"), TryAgain(R.string.recordTryAgain, "start-task"), Starting(R.string.recordStarting, null),
        StartAgain(R.string.recordStartAgain, "start-again"), Continue(R.string.recordContinue, "continue-task"),
        ShowCard(R.string.recordShowCard, "show-card"), AnswerDone(R.string.cardAnswerDone, "answer-done"),
    }

    data class Bar(val end: End?, val next: Next?, val blocked: Boolean)

    /** `recordBarOf`: the open record's buttons, Start again on dropped work that may start again, nothing on a Done record. */
    fun bar(task: JSONObject): Bar? {
        val status = task.str("status")
        val kind = task.str("kind")
        val parts = task.optJSONObject("children")?.optInt("total") ?: 0
        if (status == "done") return null
        if (status == "dropped") return if (kind == "work" && task.isNull("replacedBy") && parts == 0) Bar(null, Next.StartAgain, false) else null
        if (!task.isNull("answerNoteId")) return Bar(End.Stop, Next.AnswerDone, false)
        val work = kind == "work"
        val unstarted = work && status == "open" && task.isNull("startedAt") && task.isNull("activity")
        val end = when {
            !work -> if (kind == "decision" && !task.isNull("waitingCardId")) End.Dismiss else null
            unstarted -> End.Drop
            status == "active" -> End.Stop
            else -> null
        }
        // The bar acts on this task, never on its parts, so its mark is the task's own.
        val mark = status(task).mark
        val parent = status == "open" && parts > 0
        // Start picks started work up from the backlog whatever it waits on: its crewmate goes on waiting.
        val backlog = status == "active" && !task.isNull("backlogSince")
        val blocked = !backlog && ((task.optJSONArray("blockedBy")?.length() ?: 0) > 0 || task.optJSONObject("flags")?.optBoolean("blocked") == true)
        val startable = backlog || (status == "open" && !parent && (task.str("startPolicy") == "on-request" || blocked))
        val required = task.optJSONObject("requiredAction")
        val next = when {
            mark == Mark.Waiting -> if (!task.isNull("waitingCardId") || (required != null && required.str("state") != "blocked")) Next.ShowCard else null
            mark == Mark.Starting -> Next.Starting
            !work -> null
            startable -> if (!task.isNull("startNotice")) Next.TryAgain else Next.Start
            mark == Mark.Interrupted -> Next.Continue
            else -> null
        }
        return Bar(if (mark == Mark.Starting) null else end, next, next == Next.Starting || ((next == Next.Start || next == Next.TryAgain) && blocked))
    }

    /** Why a start could not begin, said above the bar's buttons; null when none failed. */
    fun startNotice(context: Context, task: JSONObject): String? =
        task.optJSONObject("startNotice")?.let { context.getString(R.string.phoneRecordStartFailed).fill("reason" to it.optString("reason")) }

    /** The Crewmate tab's state: its turn running, the captain holding its browser, a card waiting on the captain, idle, or the task closed. */
    fun crewState(task: JSONObject, live: JSONObject?): CrewState {
        val status = task.str("status")
        if (status == "done" || status == "dropped") return CrewState.Closed
        val browser = task.optJSONObject("browser")
        if (browser?.str("state") == "open" && browser.str("control") == "captain") return CrewState.Paused
        // A Stop the computer still holds keeps the line on Working, its button saying Stopping, as the Mac's does.
        val activity = task.str("activity")
        if (activity == "running" || activity == "starting" || activity == "stopping" || live?.isNull("since") == false) return CrewState.Working
        if (!task.isNull("waitingCardId") || task.optJSONObject("flags")?.optBoolean("needsYou") == true || task.optBoolean("captainWait")) return CrewState.Waiting
        return CrewState.Idle
    }

    /** How long the turn has run: `42s`, `3m 05s`, `1h 07m`. */
    fun elapsed(context: Context, ms: Double): String {
        val seconds = maxOf(0, Math.floor(ms / 1000).toInt())
        if (seconds < 60) return context.getString(R.string.phoneRecordElapsedSeconds).fill("seconds" to seconds.toString())
        val minutes = seconds / 60
        if (minutes < 60) return context.getString(R.string.phoneRecordElapsedMinutes).fill("minutes" to minutes.toString(), "seconds" to "%02d".format(seconds % 60))
        return context.getString(R.string.phoneRecordElapsedHours).fill("hours" to (minutes / 60).toString(), "minutes" to "%02d".format(minutes % 60))
    }

    /** What pressing Drop task says first instead of asking: the record changed since it was read. */
    fun dropRefusal(task: JSONObject, end: End): Int? =
        if (end == End.Drop && task.optJSONObject("dropEffects") == null) R.string.recordDropReviewStale else null

    /** Drop task's one question: whether unfinished work is kept, then its parts, who still waits on it and what keeps working. */
    fun dropQuestion(context: Context, task: JSONObject, end: End): String {
        val effects = if (end == End.Drop) task.optJSONObject("dropEffects") else null
        val lead = context.getString(if (end == End.Stop) R.string.phoneRecordDropStarted else R.string.phoneRecordDropUnstarted).fill("key" to task.optString("key"))
        fun plural(id: Int, keys: List<String>) =
            if (keys.isEmpty()) null else context.resources.getQuantityString(id, keys.size).fill("count" to keys.size.toString(), "keys" to keys.joinToString(", "))
        val parts = effects?.optJSONArray("parts")?.objects() ?: emptyList()
        return listOfNotNull(
            lead,
            plural(R.plurals.phoneRecordDropPartsPlanned, parts.filter { !it.optBoolean("started") }.map { it.optString("key") }),
            plural(R.plurals.phoneRecordDropPartsStarted, parts.filter { it.optBoolean("started") }.map { it.optString("key") }),
            plural(R.plurals.phoneRecordDropWaiting, effects?.optJSONArray("waiting")?.objects()?.map { it.optString("key") } ?: emptyList()),
            plural(R.plurals.phoneRecordDropUnderway, effects?.optJSONArray("underway")?.objects()?.map { it.optString("key") } ?: emptyList()),
        ).joinToString(" ")
    }

    /** `inf:task:run`'s arguments for an end: Drop task sends the effects the captain reviewed, so the computer drops only what still matches. */
    fun endCall(task: JSONObject, end: End): Pair<String, JSONArray> {
        val effects = if (end == End.Drop) task.optJSONObject("dropEffects") else null
        fun keys(name: String) = JSONArray((effects?.optJSONArray(name)?.objects() ?: emptyList()).map { it.optString("key") })
        val review = effects?.let { JSONObject().put("parts", keys("parts")).put("waiting", keys("waiting")).put("underway", keys("underway")) }
        return TaskCalls.run(task.optString("id"), end.op, review)
    }
}

/** One line of a Crewmate transcript as the tab draws it (`crewTranscript.ts`); the crewmate's thinking never reaches a phone. */
data class CrewRow(
    val id: String, val label: String?, val text: String, val note: String? = null, val preview: String? = null,
    val fold: Fold? = null, val captain: Boolean = false, val tool: Boolean = false,
)

/** A tool call's result, folded under it to a count; its whole text is read when the fold opens. */
data class Fold(val ref: String, val lines: Int)

/**
 * A steer the captain sent that the transcript does not show yet: it reads Sending… where it will stand, until the transcript
 * holds more of the captain's messages than it showed at the tap (the iPhone's rule for a held steer, docs/ios.md, "Changes show at the tap").
 */
data class HeldSteer(val text: String, val seen: Int) {
    fun settled(lines: List<JSONObject>) = Transcript.captainSent(lines) > seen

    companion object {
        /** How long an accepted steer waits for the transcript that shows it before it is let go quietly. */
        const val WAIT_MS = 15_000L
    }
}

object Transcript {
    /** How many of the captain's own messages the session holds. */
    fun captainSent(lines: List<JSONObject>): Int = lines.count { it.optString("kind") == "sent" && it.optString("from") == "captain" }

    fun rows(context: Context, lines: List<JSONObject>): List<CrewRow> = lines.mapNotNull { row(context, it) }

    private fun row(context: Context, line: JSONObject): CrewRow? {
        val id = line.optString("id")
        fun said(key: Int) = context.getString(key)
        return when (line.optString("kind")) {
            "brief" -> CrewRow(id, said(R.string.crewmateBrief), line.optString("text"))
            "said" -> CrewRow(id, null, line.optString("text"))
            "tool" -> {
                val result = line.optJSONObject("result")
                CrewRow(id, line.optString("name"), line.optString("target"), note = line.optString("reading").ifEmpty { null },
                    preview = if (result == null) said(R.string.crewmateRunning) else result.optString("preview").ifEmpty { said(R.string.crewmateNoResult) },
                    fold = result?.takeIf { it.optInt("lines") > 1 }?.let { Fold(it.optString("ref"), it.optInt("lines")) }, tool = true)
            }
            "sent" -> {
                val from = line.optString("from")
                // With files, the captain's own words stand in for the text, which names the files after them.
                val words = line.str("words")?.takeIf { (line.optJSONArray("files")?.length() ?: 0) > 0 } ?: line.optString("text")
                val note = when {
                    line.optBoolean("undelivered") -> said(R.string.crewmateUndelivered)
                    line.optBoolean("queued") -> said(R.string.crewmateQueued)
                    else -> null
                }
                CrewRow(id, when (from) { "firstmate" -> said(R.string.crewmateFirstmate); "app" -> said(R.string.crewmateApp); else -> null },
                    words, note = note, captain = from == "captain")
            }
            "plan" -> CrewRow(id, null, (line.optJSONArray("items")?.objects() ?: emptyList()).joinToString("\n") {
                "${when (it.optString("state")) { "done" -> "✓"; "current" -> "▸"; "skipped" -> "–"; else -> "·" }} ${it.optString("label")}"
            }.ifEmpty { line.optString("text") })
            "report" -> CrewRow(id, line.optString("summary"), line.optString("text"))
            "card", "change" -> CrewRow(id, null, line.optString("title"))
            "stopped" -> CrewRow(id, null, said(when (line.optString("by")) {
                "captain" -> R.string.crewmateStoppedCaptain
                "firstmate" -> R.string.crewmateStoppedFirstmate
                else -> R.string.phoneWorkPlaceStopped
            }))
            "compacted" -> CrewRow(id, null, said(R.string.phoneWorkPlaceCompacted))
            "failed" -> CrewRow(id, null, line.optString("text"))
            else -> null
        }
    }
}
