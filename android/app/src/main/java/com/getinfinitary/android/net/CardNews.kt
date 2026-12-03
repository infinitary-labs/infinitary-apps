package com.getinfinitary.android.net

import com.getinfinitary.android.R
import org.json.JSONObject

/** Whether a notification is a card that arrived or the author's answer to the captain's reply. */
enum class NoticeKind { Card, Reply }

/**
 * One card-worthy moment, in the words the Mac's own notification shows (src/core/notifications.ts, `noticeFor`): the
 * title is what the card asks, the body is the card's name and, on a reply, the author's answer under it. A view of
 * another computer reads no task record, so there is no project in the title.
 */
data class CardNotice(val kind: NoticeKind, val cardId: String, val ask: Int, val name: String, val answer: String?) {
    val body: String get() = cutAtWord(if (answer.isNullOrEmpty()) name else "$name\n$answer", NOTICE_BODY_LIMIT)
}

/** What one cards broadcast brought: the moments worth a notification, and the cards whose notification has nothing left to say (they left the stage or were seen). */
data class CardNews(val notices: List<CardNotice>, val gone: List<String>)

/** The longest notification body, as the computer cuts its own (`NOTICE_BODY_LIMIT`, src/core/notifications.ts). */
const val NOTICE_BODY_LIMIT = 600

/**
 * Decides which cards broadcasts are news, by the rules of the computer's `CardNotifier`: the first snapshot only
 * seeds, a card is news when it first reaches the stage or when its author answers a reply the captain left under
 * it, and a body update alone is not news. Cards the computer read after a lost connection are compared with what
 * was seen before it, so a card that arrived meanwhile is news.
 */
class CardWatch {
    /** Each card on the stage, and whether it waits on its author's answer. */
    private val seen = mutableMapOf<String, Boolean>()
    /** Cards that left the stage to await their author's answer: their return is a reply, not a new card. */
    private var away = emptySet<String>()
    private var primed = false

    fun observe(cards: List<JSONObject>): CardNews {
        val live = mutableSetOf<String>()
        val leaving = cards.filter { !onStage(it) && !ended(it) }.map { it.optString("id") }
            .filter { seen.containsKey(it) || it in away }.toSet()
        val notices = mutableListOf<CardNotice>()
        val cleared = mutableSetOf<String>()
        for (card in cards.filter { onStage(it) && !ended(it) }) {
            val id = card.optString("id")
            live += id
            val before = seen[id]
            seen[id] = !card.isNull("awaiting")
            // The captain already saw this version, on this phone or at the computer: the notification would only repeat it.
            if (card.optBoolean("currentUpdateSeen")) cleared += id
            if (!primed) continue
            val becameReady = before == null || (before && card.isNull("awaiting"))
            if (!becameReady || id in cleared) continue
            val kind = if (before == null && id !in away) NoticeKind.Card else NoticeKind.Reply
            notices += notice(card, kind)
        }
        val gone = seen.keys.filter { it !in live }
        gone.forEach(seen::remove)
        away = leaving
        primed = true
        return CardNews(notices, gone + cleared)
    }
}

/** Whether the stage shows a card: every card but one awaiting its author's first close-out (`onStage`, src/shared/cards.ts). */
private fun onStage(card: JSONObject) = card.isNull("awaiting") || !card.isNull("sentBackAt")

private fun ended(card: JSONObject) = !card.isNull("ended") || !card.isNull("ending")

// A card's thread is not in the cards list: the session reads it for a reply and adds the author's answer (`withAnswer`).
private fun notice(card: JSONObject, kind: NoticeKind) =
    CardNotice(kind, card.optString("id"), askWord(card, kind), oneLine(card.optString("title")), null)

/** The notice once the card's thread is read: a reply names the author's answer under the captain's newest reply. */
fun CardNotice.withAnswer(messages: List<JSONObject>): CardNotice = copy(answer = authorAnswer(messages)?.let(::oneLine))

/** What the card asks, from typed facts alone (`askWord`, src/core/notifications.ts). */
private fun askWord(card: JSONObject, kind: NoticeKind): Int {
    val actions = card.optJSONArray("actions")?.objects() ?: emptyList()
    if (actions.any(::asksMerge)) return R.string.noticeReadyToMerge
    // A crewmate's card with a risk assessment and no choices: the story note of a task that merges on its own.
    if (card.optString("author") == "crewmate" && card.isNull("reviewTaskId") && !card.isNull("risk") && actions.isEmpty()) return R.string.mergesOnItsOwn
    if (kind == NoticeKind.Reply) return R.string.noticeReply
    return when {
        actions.isEmpty() -> R.string.uiCardKindNote
        card.optString("author") == "host" -> R.string.uiCardKindAttention
        else -> R.string.uiCardKindDecision
    }
}

/** A merge button, or the older settle and request-a-merge effects that read as one (`mergeEffectOf`, src/shared/cards.ts). */
private fun asksMerge(action: JSONObject): Boolean {
    val effect = action.optJSONObject("effect") ?: return false
    return when (effect.optString("kind")) {
        "merge" -> true
        "settle" -> effect.optString("mode") == "merge"
        "request_merge" -> effect.opt("review") is String
        else -> false
    }
}

/**
 * The author's newest thread message since the captain's newest reply; null when the author answered only by
 * revising the card. Host lines and revision lines are not an answer (`authorAnswer`, src/core/notifications.ts).
 */
internal fun authorAnswer(messages: List<JSONObject>): String? {
    val lastCaptain = messages.indexOfLast { it.optString("who") == "captain" }
    if (lastCaptain < 0) return null
    return messages.drop(lastCaptain + 1)
        .lastOrNull { it.optString("who") != "host" && it.isNull("revision") && it.optString("text").isNotBlank() }
        ?.optString("text")
}

private fun oneLine(text: String) = text.replace(Regex("\\s+"), " ").trim()

/** Cuts at a whole word with an ellipsis; text within the limit is kept whole. */
internal fun cutAtWord(text: String, limit: Int): String {
    if (text.length <= limit) return text
    val head = text.take(limit - 1)
    val space = head.indexOfLast { it.isWhitespace() }
    return (if (space > 0) head.take(space) else head).trimEnd() + "…"
}

/** The page on Home that holds the card a notification named, or null when the card is not on the stack. */
fun pageOf(stack: List<JSONObject>, cardId: String): Int? = stack.indexOfFirst { it.optString("id") == cardId }.takeIf { it >= 0 }
