package com.getinfinitary.kit

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import java.util.UUID

/**
 * What waits in a card's reply field on one page of another screen, as the first mate's computer names it in the card's
 * draft (docs/card-authoring.md, "Files that wait elsewhere").
 */
data class PhoneWaitingElsewhere(
    /** The id the page gave itself as it loaded. */
    val page: String,
    /** The paired device or browser that holds them; null for the first mate's own computer. */
    val device: String?,
    val name: String,
    val pictures: Int,
    val files: Int,
    /** When the device was last in reach, in ms; null while it is in reach now. */
    val heardAt: Double? = null,
) {
    companion object {
        /** An entry as the computer sent it; null for anything else in its place. */
        fun read(value: JsonElement): PhoneWaitingElsewhere? {
            val device = value["device"]
            if (device != null && device !is JsonNull && device.text == null) return null
            return PhoneWaitingElsewhere(
                value["page"].text ?: return null, device.text, value["name"].text ?: return null,
                value["pictures"].numeric?.toInt() ?: return null, value["files"].numeric?.toInt() ?: return null, value["heardAt"].numeric,
            )
        }
    }
}

/** What waits elsewhere for one card, with the card's opening it was said for. */
data class PhoneWaitingForCard(val lifecycle: String?, val waiting: List<PhoneWaitingElsewhere>) {
    companion object {
        /** What waits for the card's present opening; nothing said for another one. */
        fun of(card: PhoneCard, held: PhoneWaitingForCard?): List<PhoneWaitingElsewhere> =
            held?.takeIf { it.lifecycle == card.lifecycleId }?.waiting.orEmpty()
    }
}

/** One device's line above a card's field: its words, and whether files alone wait there. */
data class PhoneWaitingLine(val words: String, val filesOnly: Boolean) {
    companion object {
        /**
         * The computer's `waitingElsewhereLines`: one line per device where something waits, the last ending with what an
         * answer from here leaves behind. The phone is one page of its own device, so whatever its [own] device holds is in
         * this field already, or went with an earlier run of the app, and gets no line.
         */
        fun lines(waiting: List<PhoneWaitingElsewhere>, own: String, now: Double = System.currentTimeMillis().toDouble()): List<PhoneWaitingLine> {
            val devices = waiting.filter { it.device != own }.groupBy { it.device }.values
                .map { pages -> pages.first().copy(pictures = pages.sumOf { it.pictures }, files = pages.sumOf { it.files }) }
                .filter { it.pictures + it.files > 0 }
            return devices.mapIndexed { index, one ->
                val count = one.pictures + one.files
                val items = PhoneFormats.list(buildList {
                    if (one.pictures > 0) add(PhoneMessages.`cardCarriedPictures`(`count` = one.pictures))
                    if (one.files > 0) add(PhoneMessages.`cardFilesAll`(`count` = one.files))
                })
                val line = one.heardAt?.let {
                    PhoneMessages.`cardFilesWaitedOn`(`count` = count, `items` = items, `device` = one.name, `when` = PhoneFormats.since(it, now))
                } ?: PhoneMessages.`cardFilesWaitOn`(`count` = count, `items` = items, `device` = one.name)
                val words = if (index < devices.lastIndex) line else PhoneMessages.`cardFilesWaitLast`(
                    `line` = line, `without` = PhoneMessages.`cardFilesWaitWithout`(`count` = devices.sumOf { it.pictures + it.files }),
                )
                PhoneWaitingLine(words, filesOnly = one.pictures == 0)
            }
        }
    }
}

/**
 * Tells the first mate's computer how many photos wait in each card's field on this phone, whole each time
 * (`inf:cards:waiting`): at every welcome, an empty list included, and again when a count changes, or when a card that
 * holds some opens anew or ends, since the computer drops what waits for a card with the card's opening. Only counts go:
 * a photo stays here until the person sends it. Used on one thread, the session's.
 */
internal class PhonePhotosWaiting(
    private val send: suspend (List<JsonElement>) -> Unit,
    private val canSend: () -> Boolean,
    private val scope: CoroutineScope,
) {
    /** This run of the app: what an earlier run held went with it. */
    private val page = UUID.randomUUID().toString()
    /**
     * The photos in every card's field; null until the fields first say, since a connection with no field behind it, as the
     * one that reads the cards again while the app is out of sight, cannot tell whether a photo waits.
     */
    private var counts: Map<String, Int>? = null
    /** The cards last said, each with its count and opening; null before the first list. */
    private var told: List<Triple<String, Int, String>>? = null
    private var sending = false
    private var again = false

    /** The photos in every card's field, as they now stand. */
    fun holds(counts: Map<String, Int>, openings: Map<String, String>) { this.counts = counts; look(openings) }

    /** Says the list when it, or an opening it was said for, changed since it was last said. */
    fun look(openings: Map<String, String>) { if (held(openings) != told) tell(openings) }

    /** Says the list as it stands: a new connection knows nothing the last one was told. */
    fun tell(openings: Map<String, String>) {
        // Out of reach, or to a computer that does not know the request: the next welcome says it.
        if (counts == null || !canSend()) return
        told = held(openings)
        if (sending) { again = true; return }
        sending = true
        scope.launch {
            do {
                again = false
                if (canSend()) try { send(list()) } catch (stopped: CancellationException) { throw stopped } catch (_: Exception) {
                    // A refused list misses nothing here: the other screens show no line, as before.
                }
            } while (again)
            sending = false
        }
    }

    private fun held(openings: Map<String, String>): List<Triple<String, Int, String>> =
        counts.orEmpty().filter { (card, count) -> count > 0 && card in openings }.toSortedMap().map { (card, count) -> Triple(card, count, openings.getValue(card)) }

    private fun list(): List<JsonElement> {
        val cards = told.orEmpty().map { (card, count, _) ->
            PhoneJson.obj("card" to JsonPrimitive(card), "pictures" to JsonPrimitive(count), "files" to JsonPrimitive(0))
        }
        return if (cards.isEmpty()) emptyList() else listOf(PhoneJson.obj("page" to JsonPrimitive(page), "cards" to JsonArray(cards)))
    }
}
