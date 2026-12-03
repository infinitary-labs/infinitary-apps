package com.getinfinitary.android.net

import org.json.JSONArray
import org.json.JSONObject

/**
 * What a card's field holds besides its words: pictures and queued notes (docs/android.md, "Photos and notes on a card").
 * The rules are the iPhone's (`PhoneChoiceCarry`, `PhoneCardHeld`, `PhoneCardNotes`), so a press carries the same value.
 */

/**
 * The changes this phone's hello lists: the computer reads them to send it notes in a thread, to take a press that carries
 * the field, to answer an automation that runs at several times, to group its crew as asked and to take a sign-in's return.
 */
val HELLO_CHANGES = listOf("card-annotations", "choice-attachments", "crew-grouping", "automation-several-times", "sign-in-return")

private const val CARD_ANNOTATIONS = "card-annotations"
private const val CHOICE_ATTACHMENTS = "choice-attachments"

/** Major 16 folded `card-annotations` in (`foldedInto16Since`, PhoneContract.generated.swift). */
private const val FOLDED_INTO_16_SINCE = 16

/** What the computer's welcome says it takes from this phone. */
data class HomeReads(val cardNotes: Boolean, val choiceAttachments: Boolean)

/** A computer on major 16 or later takes notes; one before lists them by name, and lists `choice-attachments` to take a press that carries the field. */
fun homeReads(welcome: JSONObject): HomeReads {
    val major = welcome.optString("protocolVersion").substringBefore('.').toIntOrNull() ?: 0
    val changes = welcome.optJSONArray("changes")?.let { list -> (0 until list.length()).map { list.optString(it) } } ?: emptyList()
    return HomeReads(major >= FOLDED_INTO_16_SINCE || CARD_ANNOTATIONS in changes, CHOICE_ATTACHMENTS in changes)
}

/** What a press does with the pictures and notes waiting in the card's field. */
sealed interface Carry {
    /** Only words wait, or nothing: the button sends as it always has. */
    data object Nothing : Carry
    /** The computer takes them with a press, and the footer names what goes. */
    data class Carries(val photos: Int, val notes: Int) : Carry
    /** The computer would refuse them, so the buttons wait until they go as a reply, the notes' first. */
    data class Holds(val notesFirst: Boolean) : Carry
}

val Carry.holds: Boolean get() = this is Carry.Holds

fun carryOf(photos: Int, notes: Int, homeTakes: Boolean): Carry = when {
    photos == 0 && notes == 0 -> Carry.Nothing
    !homeTakes -> Carry.Holds(notesFirst = notes > 0)
    else -> Carry.Carries(photos, notes)
}

/** The Mac's `CARD_FILES_FIRST` (src/shared/cards.ts): why a choice waits while only pictures wait against an older computer. */
const val FILES_FIRST = "Send the file as a reply first"

/** Puts the pictures and notes in a press's or reply's value, beside its words, only when something waits. */
fun addHeld(value: JSONObject, photos: List<JSONObject>, notes: List<JSONObject>): JSONObject {
    if (photos.isNotEmpty()) value.put("images", JSONArray(photos))
    if (notes.isNotEmpty()) value.put("notes", JSONArray(notes))
    return value
}

/** A choice's value: its answers with what waits beside them. */
fun heldValue(answers: JSONArray, photos: List<JSONObject>, notes: List<JSONObject>): JSONObject =
    addHeld(JSONObject().put("answers", answers), photos, notes)

/** The Mac's `sameNote`: one part, or one range of words, is one note. */
fun sameNote(a: JSONObject, b: JSONObject): Boolean =
    a.opt("key") == b.opt("key") && a.opt("start") == b.opt("start") && a.opt("span")?.toString() == b.opt("span")?.toString()

/** The queue with this note in it: a note on the same target takes the earlier one's place. */
fun queuing(note: JSONObject, queue: List<JSONObject>): List<JSONObject> {
    val at = queue.indexOfFirst { sameNote(it, note) }
    return if (at < 0) queue + note else queue.toMutableList().also { it[at] = note }
}

/** A note with its comment written, which is all native code adds to what the card's own page built. */
fun withComment(note: JSONObject, comment: String): JSONObject = JSONObject(note.toString()).put("comment", comment)

/** What names a queued note when its Edit could not show its part. */
fun noteId(note: JSONObject): String = "${note.opt("key")}|${note.opt("start")}|${note.opt("span")}"

/** The most a note's comment holds, the same as the card reply (`CARD_REPLY_MAX_CHARS`). */
const val COMMENT_MAX_CHARS = 4_000

/** The most a reply's words hold (`PhoneLimits.reply`). */
const val REPLY_MAX_CHARS = 4_000

/**
 * Whether a card takes the captain's replies, and so photos and notes: the first mate's own cards and the ones it
 * answers, and a crewmate's with its task (`takesReplies`, CardValues.swift).
 */
fun takesReplies(card: JSONObject): Boolean {
    if (card.opt("replies") == false) return false
    val author = card.optString("author")
    val answeredBy = card.optString("answeredBy")
    val hasTask = card.optString("taskId").isNotEmpty()
    return author == "firstmate" || answeredBy == "firstmate" || ((author == "crewmate" || answeredBy == "crewmate") && hasTask)
}

/** Whether a reply may go: its words, a picture or a note to send, and the words within the limit (`replyFits`, PhoneCards.swift). */
fun replyFits(words: String, photos: Int, notes: Int): Boolean = words.length <= REPLY_MAX_CHARS && (words.isNotBlank() || photos > 0 || notes > 0)
