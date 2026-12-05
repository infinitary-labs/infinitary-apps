package com.getinfinitary.android.net

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.getinfinitary.android.R
import org.json.JSONObject

/**
 * A card's thread as the face's latest line and the back read it (docs/android.md, "Card threads"): the rules are the
 * iPhone's (`PhoneCardSide`, `latestLine` and `updatedBehind` in PhoneCards.swift), so the two phones mark the same
 * replies and revisions as unseen.
 */

/** What a card's thread has to say at the face's foot, after the newest words. */
sealed interface ThreadState {
    /** The card's author is at work on it. */
    data object Working : ThreadState
    /** Replies that came since the back last showed. */
    data class New(val count: Int) : ThreadState
    /** Nothing new: how many messages there are. */
    data class Count(val count: Int) : ThreadState
}

/** How many times each card's thread was pushed, so a read that began before a push is known to be older than it. */
class ThreadPushes {
    private val counts = mutableMapOf<String, Int>()
    fun pushed(id: String) { counts[id] = (counts[id] ?: 0) + 1 }
    fun beginRead(id: String): Int = counts[id] ?: 0
    fun readIsCurrent(id: String, began: Int): Boolean = (counts[id] ?: 0) == began
}

/** What one card remembers of its thread: how much of it the captain has seen on the back, and which offer the face showed then. */
class CardSide {
    /** The messages the captain has seen on the back; null until the thread is first read, so a thread read for the first time is not news. */
    var readCount by mutableStateOf<Int?>(null); private set
    /** The offer the face showed when the back last turned up: a revision since then is behind the thread. */
    var faceOffer by mutableStateOf<String?>(null); private set
    var turned by mutableStateOf(false); private set

    /** The thread now has `count` messages: the first read counts them as seen, and so does every one while the back shows. */
    fun heard(count: Int, showsBack: Boolean) {
        if (readCount == null || showsBack) readCount = count
    }

    /** The captain turned the card over, or back. */
    fun turn(back: Boolean, count: Int, offer: String) {
        turned = back
        if (back) { readCount = count; faceOffer = offer }
    }
}

/** What the card's face draws, which a revision changes: the card's own offer, or its body for a computer that sends none (`offer`, PhoneCards.swift). */
fun offerOf(card: JSONObject): String = card.optString("offerId").ifEmpty { card.optString("body") }

/** A card has a back once its thread has a message. */
fun hasBack(messages: List<JSONObject>) = messages.isNotEmpty()

/** The author's messages that came while the card showed its face. */
fun unreplied(messages: List<JSONObject>, readCount: Int?): Int =
    if (readCount == null) 0 else messages.drop(readCount).count { it.optString("who") != "captain" }

/** The back shows a revision the thread does not mention: the face it left is not the card's offer now. */
fun updatedBehind(showsBack: Boolean, faceOffer: String?, offer: String) = showsBack && faceOffer != null && faceOffer != offer

fun threadState(messages: List<JSONObject>, readCount: Int?, working: Boolean): ThreadState {
    val unread = unreplied(messages, readCount)
    return when {
        working -> ThreadState.Working
        unread > 0 -> ThreadState.New(unread)
        else -> ThreadState.Count(messages.size)
    }
}

/**
 * Whether the card's answerer is at work on it, as the computer's `entryWorking`: the first mate's turn on a card it
 * wrote or answers, otherwise the card's task running (`working`, CardValues.swift).
 */
fun cardWorking(card: JSONObject, firstmateBusy: Boolean, tasks: List<JSONObject>): Boolean {
    if (!card.isNull("ending")) return false
    val firstmateAnswers = card.opt("replies") != false && card.optString("answeredBy") == "firstmate"
    if (card.optString("author") == "firstmate" || firstmateAnswers) return firstmateBusy
    // The first mate's own answer names no task (`isFirstmateOwn`); any other card's task is the one it is about or reviews.
    val taskId = card.optString("taskId").ifEmpty { card.optString("reviewTaskId") }
    val activity = tasks.firstOrNull { it.optString("id") == taskId && taskId.isNotEmpty() }?.optString("activity")
    return activity == "running" || activity == "starting"
}

/** One part of the revised line under a card's title. */
sealed interface RevisedPart {
    data class Revised(val rewritten: Boolean) : RevisedPart
    data class PartsNew(val count: Int) : RevisedPart
    /** "N parts removed" when nothing is new, "N removed" after the new parts. */
    data class Removed(val count: Int, val afterNew: Boolean) : RevisedPart
}

/**
 * What the revised line says about the version on the stage (`revisedLine`, PhoneCardWords.generated.swift): that it was
 * revised or rewritten, and how many of its parts are new and how many are gone. A rewritten card counts nothing.
 */
fun revisedParts(added: Int, removed: Int, rewritten: Boolean): List<RevisedPart> {
    if (rewritten) return listOf(RevisedPart.Revised(true))
    return buildList {
        add(RevisedPart.Revised(false))
        if (added > 0) add(RevisedPart.PartsNew(added))
        if (removed > 0) add(RevisedPart.Removed(removed, afterNew = added > 0))
    }
}

/** The words a message shows: a captain's line that sent pictures or files shows its own words, never the line naming them. */
fun messageWords(message: JSONObject): String =
    if (message.optString("who") == "captain" && message.has("words")) message.optString("words") else message.optString("text")

/** The latest line's cue: the shown words on one line, or what a line sent when it sent only pictures. */
fun threadCue(message: JSONObject, pictureOnly: String): String {
    val shown = messageWords(message).replace(Regex("\\s+"), " ").trim()
    return if (shown.isEmpty() && !message.isNull("sent") && message.has("sent")) pictureOnly else shown
}

/** Who really wrote a line, and whether it came after the card closed ("Shared cards"); null for a line with nothing to credit. */
fun contributorWords(host: Boolean, label: String?, clarification: Boolean): Int? = when {
    label != null && host && !clarification -> R.string.cardThreadRevisedBy
    label != null && host -> R.string.cardThreadRevisedByAfterClose
    label != null && !clarification -> R.string.cardThreadWrittenBy
    label != null -> R.string.cardThreadWrittenByAfterClose
    clarification -> R.string.cardThreadWrittenAfterClose
    else -> null
}

/** The short word a message's writer is named by. */
fun whoWords(who: String): Int? = when (who) {
    "captain" -> R.string.cardThreadWhoCaptain
    "crewmate" -> R.string.cardThreadWhoCrewmate
    "firstmate" -> R.string.cardThreadWhoFirstmate
    "host" -> R.string.cardThreadWhoHost
    else -> null
}
