package com.getinfinitary.android.net

import android.content.Context
import com.getinfinitary.android.R
import org.json.JSONArray
import org.json.JSONObject

/**
 * The made-up computer the first screen offers beside the ways in (docs/android.md, "The sample"; the iPhone's
 * `PhoneSampleHome`). It answers the connection's frames on this phone, in the computer's own shapes, so the app's own
 * screens draw its cards, tasks and Activity and no network is touched. A card answered leaves the stack and its task
 * moves to Done, a reply or a message gets one fixed answer, and anything else is refused in words that say so.
 */
class SampleHome(private val context: Context, now: Long = System.currentTimeMillis()) {
    private val cards = mutableListOf<JSONObject>()
    private val tasks = mutableListOf<JSONObject>()
    private val feed = mutableListOf<JSONObject>()
    private val threads = mutableMapOf<String, MutableList<JSONObject>>()
    private var sequence = 0
    private var boardSeq = 1

    val mac: JoinedMac get() = mac(context)

    init {
        val at = now.toDouble()
        cards += listOf(
            card("sample-photo", "firstmate", "sample-1", at - 12 * MINUTE, R.string.phoneSampleCardPhotoTitle, R.string.phoneSampleCardPhotoBody,
                listOf(action("sunflowers", R.string.phoneSampleCardPhotoSunflowers, true), action("beds", R.string.phoneSampleCardPhotoBeds, false))),
            card("sample-friday", "firstmate", null, at - 30 * MINUTE, R.string.phoneSampleCardFridayTitle, R.string.phoneSampleCardFridayBody,
                listOf(action("friday", R.string.phoneSampleCardFridayYes, true), action("monday", R.string.phoneSampleCardFridayNo, false))),
            // A note with no choices carries its own Got it button, as a live note on a computer does.
            card("sample-swap", "crewmate", "sample-2", at - 55 * MINUTE, R.string.phoneSampleCardSwapTitle, R.string.phoneSampleCardSwapBody, emptyList())
                .put("noteDone", JSONObject().put("label", context.getString(R.string.devicesAppCardGotIt))),
        )
        tasks += listOf(
            task(1, R.string.phoneSampleTaskPhoto, "active", "idle", "when-ready", "sample-photo", 90.0, at),
            task(2, R.string.phoneSampleTaskSwap, "done", "idle", "when-ready", null, 180.0, at),
            task(3, R.string.phoneSampleTaskNewsletter, "active", "running", "when-ready", null, 40.0, at),
            task(4, R.string.phoneSampleTaskContact, "open", "idle", "on-request", null, 20.0, at),
        )
        feed += listOf(
            line("task_event", "GDN-4", R.string.phoneSampleLineContact, at - 20 * MINUTE),
            line("task_event", "GDN-3", R.string.phoneSampleLineNewsletter, at - 25 * MINUTE),
            line("firstmate_note", null, R.string.phoneSampleLinePhoto, at - 12 * MINUTE),
            line("task_event", "GDN-2", R.string.phoneSampleLineSwap, at - 60 * MINUTE),
        ).sortedByDescending { it.getDouble("at") }
    }

    /** Reads one frame from the phone and gives the frames the computer would answer with, in order. */
    fun hear(text: String): List<JSONObject> {
        val frame = runCatching { JSONObject(text) }.getOrNull() ?: return emptyList()
        return when (frame.optString("t")) {
            "hello" -> listOf(JSONObject().put("t", "welcome").put("epoch", "sample").put("seq", sequence).put("catchUp", "reload")
                .put("access", "full").put("protocolVersion", Session.PROTOCOL_VERSION).put("name", mac.name).put("changes", JSONArray()))
            "invoke" -> invoke(frame.optInt("id", -1), frame.optString("channel"), frame.optJSONArray("args") ?: JSONArray())
            else -> emptyList()
        }
    }

    private fun invoke(id: Int, channel: String, args: JSONArray): List<JSONObject> {
        fun result(value: Any?) = JSONObject().put("t", "result").put("id", id).put("ok", true).put("value", value ?: JSONObject.NULL)
        val card = args.optString(0)
        val index = cards.indexOfFirst { it.getString("id") == card }
        when (channel) {
            "inf:cards:list" -> return listOf(result(JSONArray(cards)))
            "inf:feed:recent" -> return listOf(result(JSONArray(feed)))
            "inf:tasks:board" -> return listOf(result(board()))
            // A started task's record and Crewmate tab read these; an empty session keeps the tab from saying it cannot be read.
            "inf:tasks:detail" -> tasks.firstOrNull { it.getString("id") == card }?.let { return listOf(result(it)) }
            "inf:tasks:crewmate" -> return listOf(result(JSONObject().put("taskId", card).put("earlier", 0).put("lines", JSONArray()).put("revision", "")))
            "inf:tasks:crewmate:live" -> return listOf(result(JSONObject().put("taskId", card).put("text", "").put("since", JSONObject.NULL)))
            "inf:cards:thread" -> return listOf(result(JSONObject().put("cardId", card).put("messages", JSONArray(threads[card] ?: emptyList<JSONObject>()))))
            "inf:cards:act", "inf:cards:close", "inf:cards:note-done" -> if (index >= 0) {
                val answered = cards.removeAt(index)
                val out = mutableListOf(result(JSONObject()), push("inf:cards", JSONArray(cards)))
                if (finish(answered.optString("taskId"))) out += push("inf:tasks", board())
                return out
            }
            "inf:cards:reply" -> if (index >= 0) {
                val at = System.currentTimeMillis().toDouble()
                val said = args.optJSONObject(1)?.optString("text") ?: ""
                val thread = threads.getOrPut(card) { mutableListOf() }
                thread += JSONObject().put("who", "captain").put("text", said).put("at", at)
                thread += JSONObject().put("who", "firstmate").put("text", context.getString(R.string.phoneSampleReply)).put("at", at)
                return listOf(result(JSONObject()), push("inf:cards:thread", JSONObject().put("cardId", card).put("messages", JSONArray(thread))))
            }
            "inf:converse" -> {
                // Android's message box shows a refusal's words under it, so the one fixed answer is said there and nothing is sent.
                return listOf(JSONObject().put("t", "result").put("id", id).put("ok", false).put("error", context.getString(R.string.phoneSampleReply)))
            }
        }
        // The computer's own refusals are a line of words, which the phone shows as they are.
        return listOf(JSONObject().put("t", "result").put("id", id).put("ok", false).put("error", context.getString(R.string.phoneSampleRefused)))
    }

    private fun push(channel: String, payload: Any) = JSONObject().put("t", "push").put("seq", ++sequence).put("channel", channel).put("payload", payload)

    /** The task a card was about is done once the card is answered, as the crew would finish it. */
    private fun finish(id: String): Boolean {
        val index = tasks.indexOfFirst { it.getString("id") == id }
        if (index < 0) return false
        tasks[index].put("status", "done").put("activity", "idle").put("closedReason", "completed")
            .put("waitingCardId", JSONObject.NULL).put("closedAt", System.currentTimeMillis().toDouble())
        boardSeq++
        return true
    }

    private fun board() = JSONObject().put("seq", boardSeq).put("tasks", JSONArray(tasks)).put("links", JSONArray())
        .put("projects", JSONArray().put(JSONObject().put("id", "p-sample").put("key", "GDN").put("name", context.getString(R.string.phoneSampleProject)).put("archived", false)))

    private fun action(id: String, label: Int, default: Boolean) =
        JSONObject().put("id", id).put("label", context.getString(label)).apply { if (default) put("default", true) }

    private fun card(id: String, author: String, taskId: String?, at: Double, title: Int, body: Int, actions: List<JSONObject>) =
        JSONObject().put("id", id).put("author", author).put("createdAt", at).put("title", context.getString(title))
            .put("body", "<p>" + context.getString(body).replace("&", "&amp;").replace("<", "&lt;") + "</p>").put("actions", JSONArray(actions))
            .apply { if (taskId != null) put("taskId", taskId) }

    private fun task(number: Int, title: Int, status: String, activity: String, policy: String, waiting: String?, minutes: Double, now: Double): JSONObject {
        val words = context.getString(title)
        return JSONObject().put("id", "sample-$number").put("key", "GDN-$number").put("projectId", "p-sample").put("parentId", JSONObject.NULL)
            .put("kind", "work").put("title", words).put("goal", words).put("priority", 2).put("status", status).put("activity", activity)
            .put("closedReason", if (status == "done") "completed" else JSONObject.NULL).put("startPolicy", policy)
            .put("assignee", "crewmate").put("waitingCardId", waiting ?: JSONObject.NULL)
            .put("createdAt", now - minutes * MINUTE).put("updatedAt", now - minutes / 2 * MINUTE)
            .put("startedAt", if (status == "open") JSONObject.NULL else now - minutes / 2 * MINUTE)
            .put("closedAt", if (status == "done") now - minutes / 3 * MINUTE else JSONObject.NULL)
    }

    private fun line(kind: String, taskKey: String?, text: Int, at: Double) =
        JSONObject().put("kind", kind).put("text", context.getString(text)).put("at", at).apply { if (taskKey != null) put("taskKey", taskKey) }

    companion object {
        private const val MINUTE = 60_000.0

        /** A pin no real computer has, since a real one is a key's 43 letters, so nothing kept under a pin meets it. */
        const val PIN = "sample"

        fun mac(context: Context) = JoinedMac(emptyList(), PIN, PIN, context.getString(R.string.phoneSampleComputer))
    }
}
