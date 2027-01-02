package com.getinfinitary.kit

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * A Try again on a message older than the last turn's two: only a page of the conversation says what became of it, so one
 * the computer answered, or whose answer was lost, is read back to there (`readTries` in
 * src/renderer/src/app/predictedCards.ts; the iPhone's `ReadOnlySession+Tries.swift`). Used on the session's one thread.
 */
class PhoneSessionTries internal constructor(
    private val scope: CoroutineScope,
    private val ledger: PhoneIntentLedger,
    private val strip: PhoneSessionStrip,
    private val syncedTurn: () -> JsonElement?,
    private val read: suspend (String, List<JsonElement>) -> JsonElement,
    private val saw: (PhoneSnapshot) -> Unit,
) {
    /** The Conversation sheets on screen, which read for a Try again themselves. */
    private var conversationsOpen = 0

    /** The messages such a Try again waits on. One still being sent is not read for: its answer comes first. */
    private val pastTurn: Set<String>
        get() = ledger.intents.filter { it.state != PhoneIntent.State.Sent }.mapNotNull { it.triedAsk }
            .filterNot { PhoneTryAgain.holds(syncedTurn(), it) }.toSet()

    /**
     * Reads back to them. An open Conversation reads its own rounds first, so a message it still holds as interrupted
     * never shows so again in between.
     */
    internal fun readBack() {
        if (pastTurn.isEmpty()) return
        if (conversationsOpen > 0) return strip.readAgain()
        scope.launch {
            strip.settled()
            val rounds = rounds()
            if (rounds.isNotEmpty()) heard(rounds)
        }
    }

    /** Their rounds as the computer holds them now, whatever project the conversation is read for; none when it cannot say. */
    suspend fun rounds(): List<PhoneConversationRound> {
        val sought = pastTurn.toMutableSet()
        val found = mutableListOf<PhoneConversationRound>()
        var before: PhoneConversationRound? = null
        try {
            while (sought.isNotEmpty()) {
                val query = buildMap<String, JsonElement> {
                    put("limit", JsonPrimitive(PhoneConversation.pageMost))
                    before?.let { put("before", JsonObject(mapOf("at" to JsonPrimitive(it.at), "id" to JsonPrimitive(it.id)))) }
                }
                val page = PhoneConversationPage.read(read(PhoneRequest.`conversation`.raw, listOf(JsonObject(query))))
                found += page.rounds.filter { it.askId in sought }
                sought -= page.rounds.mapNotNull { it.askId }.toSet()
                before = page.rounds.lastOrNull()
                if (!page.more || before == null) break
            }
        } catch (error: CancellationException) { throw error } catch (_: Exception) { return emptyList() }
        return found
    }

    /** Settles each Try again on the rounds just read, once the screen that read them holds them. */
    fun heard(rounds: List<PhoneConversationRound>) {
        if (ledger.drawn.any { it.triedAsk != null }) saw(PhoneSnapshot.Page(rounds))
    }

    fun conversationOpened() { conversationsOpen += 1 }

    /** A Try again the Conversation left waiting is read for here instead. */
    fun conversationClosed() {
        conversationsOpen = maxOf(0, conversationsOpen - 1)
        if (conversationsOpen == 0) readBack()
    }
}
