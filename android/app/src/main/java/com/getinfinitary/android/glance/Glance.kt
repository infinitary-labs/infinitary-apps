package com.getinfinitary.android.glance

import android.net.Uri
import com.getinfinitary.android.net.objects
import com.getinfinitary.android.net.openStack
import com.getinfinitary.android.ui.TaskGroup
import org.json.JSONArray
import org.json.JSONObject

data class GlanceComputer(val pin: String, val name: String)

/** What a card asks, as a code the widget words: a merge, a choice among its buttons, or nothing but to be read. */
enum class GlanceAsk(val code: String) { Merge("merge"), Decision("decision"), Note("note") }

data class GlanceCard(val id: String, val task: String?, val key: String?, val title: String, val ask: GlanceAsk, val project: String?)

data class GlanceTask(val id: String, val key: String, val title: String)

/**
 * What the Home Screen widget and the shortcuts say, kept apart from the screens (docs/android.md, "The widget and
 * the shortcuts"; `PhoneGlance` on the iPhone). It holds only what Home already shows: the computer shown, when its
 * facts were true, the waiting and working totals of every project on it, how many cards of the open stack still wait,
 * up to four of them in Home's order and up to three working tasks.
 */
data class Glance(
    val computer: GlanceComputer?, val at: Double, val waiting: Int, val working: Int, val open: Int,
    val cards: List<GlanceCard>, val tasks: List<GlanceTask>,
) {
    /** The same facts, whenever they were written: a write that would change nothing is skipped. */
    fun sameFacts(other: Glance) = copy(at = 0.0) == other.copy(at = 0.0)

    fun toJson(): String = JSONObject()
        .put("v", VERSION)
        .put("computer", computer?.let { JSONObject().put("pin", it.pin).put("name", it.name) } ?: JSONObject.NULL)
        .put("at", at).put("waiting", waiting).put("working", working).put("open", open)
        .put("cards", JSONArray(cards.map {
            JSONObject().put("id", it.id).put("task", it.task ?: JSONObject.NULL).put("key", it.key ?: JSONObject.NULL)
                .put("title", it.title).put("ask", it.ask.code).put("project", it.project ?: JSONObject.NULL)
        }))
        .put("tasks", JSONArray(tasks.map { JSONObject().put("id", it.id).put("key", it.key).put("title", it.title) }))
        .toString()

    companion object {
        /** The record's shape; a reader skips a record of another shape and draws none. */
        const val VERSION = 1
        const val CARD_LIMIT = 4
        const val TASK_LIMIT = 3

        /** A record for a phone that shows no computer: nothing waits, nothing works, nothing is named. */
        fun none(at: Double) = Glance(null, at, 0, 0, 0, emptyList(), emptyList())

        /** The record kept as text, or null for one that is damaged or of another shape. */
        fun parse(text: String?): Glance? = runCatching {
            val record = JSONObject(text ?: return null)
            if (record.optInt("v") != VERSION) return null
            val computer = record.optJSONObject("computer")?.let { GlanceComputer(it.getString("pin"), it.getString("name")) }
            Glance(
                computer, record.getDouble("at"), record.getInt("waiting"), record.getInt("working"), record.getInt("open"),
                record.getJSONArray("cards").objects().take(CARD_LIMIT).map {
                    GlanceCard(it.getString("id"), it.optString("task").ifEmpty { null }, it.optString("key").ifEmpty { null },
                        it.getString("title"), GlanceAsk.entries.first { ask -> ask.code == it.getString("ask") }, it.optString("project").ifEmpty { null })
                },
                record.getJSONArray("tasks").objects().take(TASK_LIMIT).map { GlanceTask(it.getString("id"), it.getString("key"), it.getString("title")) },
            )
        }.getOrNull()

        /**
         * The record for [computer] from its board and its cards (`PhoneGlance.of`). The counts are every project on the
         * computer, so they match Tasks; the cards are Home's open stack, a card the first mate ended left out; the
         * working tasks are the ones the working count counts, the most recently written first.
         */
        fun of(computer: GlanceComputer, tasks: List<JSONObject>, projects: List<JSONObject>, cards: List<JSONObject>, at: Double): Glance {
            val byId = tasks.associateBy { it.optString("id") }
            val names = projects.associate { it.optString("id") to it.optString("name") }
            var waiting = 0
            var working = 0
            val working3 = mutableListOf<IndexedValue<JSONObject>>()
            for ((index, task) in tasks.withIndex()) {
                when (TaskGroup.of(task) ?: continue) {
                    TaskGroup.Waiting -> waiting++
                    TaskGroup.Working -> if (!rests(task)) { working++; working3 += IndexedValue(index, task) }
                    else -> {}
                }
            }
            val stack = openStack(cards).filter { it.isNull("ended") }
            return Glance(
                computer, at, waiting, working, stack.size,
                stack.take(CARD_LIMIT).map { card ->
                    val task = byId[card.optString("taskId")]
                    GlanceCard(card.optString("id"), card.optString("taskId").ifEmpty { null }, task?.optString("key")?.ifEmpty { null },
                        card.optString("title"), ask(card), task?.let { names[it.optString("projectId")] })
                },
                // Tasks written at the same moment keep the board's order, so the widget's rows hold still between writes.
                working3.sortedWith(compareByDescending<IndexedValue<JSONObject>> { written(it.value) }.thenBy { it.index })
                    .take(TASK_LIMIT).map { GlanceTask(it.value.optString("id"), it.value.optString("key"), it.value.optString("title")) },
            )
        }

        private fun ask(card: JSONObject): GlanceAsk {
            val actions = card.optJSONArray("actions")?.objects() ?: emptyList()
            if (actions.any { it.optJSONObject("effect")?.optString("kind") == "merge" }) return GlanceAsk.Merge
            return if (actions.isEmpty()) GlanceAsk.Note else GlanceAsk.Decision
        }

        private fun written(task: JSONObject): Double =
            task.optDouble("updatedAt").takeUnless { it.isNaN() } ?: task.optDouble("createdAt").takeUnless { it.isNaN() } ?: 0.0

        /**
         * The Mac's `workingRestOf`: only an active task the computer reads idle rests, never a timed wait. One resting on
         * others or put off by the captain's word is not working (`PhoneTaskList.rest`).
         */
        fun rests(task: JSONObject): Boolean {
            val posture = task.optJSONObject("workPosture") ?: return false
            if (task.optString("status") != "active" || posture.optString("state") != "idle") return false
            if (posture.optBoolean("maintainers") || !posture.isNull("outside")) return true
            return posture.optString("putOff") == "word"
        }
    }
}

/** Where the widget's taps lead (`PhoneGlanceLink`): each link carries ids only, never a title. */
sealed interface GlanceLink {
    /** A waiting card on the computer named, opened on Home as a notification's tap opens it. */
    data class Card(val id: String, val computer: String) : GlanceLink
    /** A working task's record in Tasks, on the computer named. */
    data class Task(val id: String, val computer: String) : GlanceLink
    /** Home, with the message box ready to type. */
    data object Message : GlanceLink
    data object Home : GlanceLink

    fun uri(): Uri = Uri.Builder().scheme(SCHEME).authority(HOST).apply {
        when (this@GlanceLink) {
            is Card -> appendPath("card").appendPath(id).appendQueryParameter("computer", computer)
            is Task -> appendPath("task").appendPath(id).appendQueryParameter("computer", computer)
            Message -> appendPath("message")
            Home -> appendPath("home")
        }
    }.build()

    companion object {
        const val SCHEME = "infinitary"
        const val HOST = "open"

        /** The link a URI names, or null for any other URI, such as a join link. */
        fun of(uri: Uri?): GlanceLink? {
            if (uri == null || uri.scheme != SCHEME || uri.host != HOST) return null
            val path = uri.pathSegments
            val computer = uri.getQueryParameter("computer")
            return when {
                path.size == 2 && path[0] == "card" && path[1].isNotEmpty() && !computer.isNullOrEmpty() -> Card(path[1], computer)
                path.size == 2 && path[0] == "task" && path[1].isNotEmpty() && !computer.isNullOrEmpty() -> Task(path[1], computer)
                path == listOf("message") -> Message
                path == listOf("home") -> Home
                else -> null
            }
        }
    }
}
