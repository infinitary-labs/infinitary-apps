package com.getinfinitary.kit

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * The first mate's turn as this phone can interrupt it (docs/composer.md, "Interrupting your first mate"), the iPhone's
 * `PhoneFirstmateTurn`. The home decides all of it, so a phone's own clock never says when the button or the quiet line
 * shows.
 */
data class PhoneFirstmateTurn(
    /** What an interrupt names, so a late press ends no later turn. */
    val id: String,
    /** The Interrupt button stands in the message box; Ctrl+C presses it before that too. */
    val offered: Boolean,
    /** Whole minutes without a word, once the quiet line shows. */
    val quietMinutes: Int? = null,
    /** The person interrupted it and it has not ended yet. */
    val stopping: Boolean = false,
) {
    /** The same turn as an interrupt ends it, its quiet line gone (`foldRunning`, src/shared/turnIntents.ts). */
    internal val interrupted: PhoneFirstmateTurn get() = PhoneFirstmateTurn(id, offered = true, stopping = true)

    companion object {
        /** Null while there is nothing to interrupt, and for a home that offers no interrupt. */
        fun read(value: JsonElement?): PhoneFirstmateTurn? = PhoneFirstmateTurn(
            id = value["id"].text ?: return null,
            offered = value["offered"].bool == true,
            quietMinutes = value["quietMinutes"].whole?.toInt(),
            stopping = value["stopping"].bool == true,
        )
    }
}

/**
 * What the home said of its first mate on this connection. A push is newer than the read asked for as the connection
 * opened, whichever arrives first, so the read's answer fills only what no push said: the two halves are pushed apart,
 * and a home from before the turn's push sends no turn at all. A push the connection's welcome replays is older than
 * that read, so the answer takes its turn's place.
 */
internal data class PhoneFirstmateWords(
    val busy: Boolean? = null,
    val turn: PhoneFirstmateTurn? = null,
    val turnHeard: Boolean = false,
    /** The turn is a live push's or the read's own, newer than any replay. */
    val turnCurrent: Boolean = false,
) {
    /** Every half is said, so the read has nothing left to bring. */
    val whole: Boolean get() = busy != null && turnHeard

    fun heard(busy: Boolean) = copy(busy = busy)
    fun heard(turn: PhoneFirstmateTurn?, replayed: Boolean = false) = copy(turn = turn, turnHeard = true, turnCurrent = !replayed)
    fun answered(busy: Boolean?, turn: PhoneFirstmateTurn?): PhoneFirstmateWords {
        val told = if (this.busy == null && busy != null) heard(busy) else this
        return if (told.turnCurrent) told else told.heard(turn)
    }
}

/**
 * Whether an interrupt set aside a message the strip still shows. No event says another screen tried it again, but the
 * next turn's start does.
 */
internal fun waitsForTryAgain(lastTurn: JsonElement?): Boolean =
    lastTurn["reply"]["interrupted"].bool == true || lastTurn["previous"]["reply"]["interrupted"].bool == true

/** Try again on a message of the last turn (`markedTriedAgain`, src/shared/turnIntents.ts). */
internal object PhoneTryAgain {
    /** The last turn with the message `ask`, once set aside, back with the first mate and on its way. */
    fun marking(turn: JsonElement?, ask: String): JsonElement? {
        val shown = turn as? JsonObject ?: return turn
        if (shown["askId"].text == ask) return marking(shown)
        val previous = shown["previous"] as? JsonObject ?: return shown
        return if (previous["askId"].text == ask) JsonObject(shown + ("previous" to marking(previous))) else shown
    }

    private fun marking(round: JsonObject): JsonObject =
        if (round["reply"]["interrupted"].bool == true) JsonObject(round + mapOf("reply" to JsonNull, "sending" to JsonPrimitive(true))) else round

    /** Whether the last turn's two rounds hold the message `ask`, and so can say what became of it. */
    fun holds(turn: JsonElement?, ask: String): Boolean = round(turn, ask) != null

    /** What the last turn says of a Try again, or null when it holds no such message. */
    fun evidence(turn: JsonElement?, ask: String): IntentEvidence? =
        round(turn, ask)?.let { evidence(it["takenBack"].flag, it["reply"]["interrupted"].bool == true) }

    /** What a message's own round says of its Try again: taken back, still set aside, or back with the first mate. */
    fun evidence(takenBack: Boolean, interrupted: Boolean): IntentEvidence =
        if (takenBack) IntentEvidence.Void else if (interrupted) IntentEvidence.Lacks else IntentEvidence.Holds

    private fun round(turn: JsonElement?, ask: String): JsonElement? = when (ask) {
        turn["askId"].text -> turn
        turn["previous"]["askId"].text -> turn["previous"]
        else -> null
    }
}

/** The message Try again puts back while its interrupt still sets it aside; a round's `id` is only its page's. */
val PhoneConversationRound.waitsAsk: String?
    get() = askId.takeIf { reply?.interrupted == true && !takenBack }

/** The same for the reply this round shows: a call's turn may hold several messages. */
val PhoneShownRound.waitsAsk: String? get() = standing.lastOrNull { it.reply != null }?.waitsAsk
