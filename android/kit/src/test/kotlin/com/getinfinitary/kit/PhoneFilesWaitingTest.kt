package com.getinfinitary.kit

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestCoroutineScheduler
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import java.io.IOException
import java.time.LocalDateTime
import java.time.ZoneId

/**
 * A photo that waits in a card's field is told to every other screen, and what waits on another screen shows here
 * (docs/card-authoring.md, "Files that wait elsewhere"), as the iPhone's `PhoneFilesWaitingTests` checks.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class PhoneFilesWaitingTest {
    @Before fun words() = EnglishWords.use()

    /**
     * The first mate's computer as far as a phone's list goes: one connection at a time, and what its record holds of this
     * phone. A card that ends or opens anew takes what waited for it out of the record before the phone hears of it.
     */
    private class Home {
        private val scheduler = TestCoroutineScheduler()
        private val scope = CoroutineScope(SupervisorJob() + StandardTestDispatcher(scheduler))
        var reach = false
        /** What the record holds of this phone, by card; null from a connection's start until its first list. */
        var record: Map<String, Int>? = null
        /** Every list heard, as it came. */
        val heard = mutableListOf<List<JsonElement>>()
        val drafts = PhoneCardDrafts(
            // It keeps no words: each change is refused, so they stay on the phone alone.
            send = { _, _ -> json(mapOf("refused" to "closed")) },
            canSend = { reach },
            later = { PhoneDraftTimer {} },
            scope = scope,
            sendWaiting = { pages ->
                // The list takes a moment to arrive, as on a real connection.
                delay(1)
                if (!reach) throw IOException("link lost")
                heard += pages
                record = pages.flatMap { it["cards"].list }.associate { it["card"].text!! to it["pictures"].whole!! + it["files"].whole!! }
            },
        )

        fun welcome(knows: Boolean) {
            record = null
            reach = true
            drafts.saysWaiting(knows)
            drafts.reached()
        }

        fun settle() = scheduler.advanceUntilIdle()

        /** A list the phone has to say leaves, and has not arrived. */
        fun leave() = scheduler.runCurrent()

        fun end() = scope.cancel()
    }

    private fun card(id: String, opening: String = "open-1", ended: Boolean = false): PhoneCard = PhoneCard.read(json(buildMap {
        putAll(mapOf("id" to id, "lifecycleId" to opening, "title" to "Pick one", "author" to "firstmate", "body" to "<p>Pick one</p>", "actions" to emptyList<Any>()))
        if (ended) put("ended", mapOf("by" to "firstmate", "at" to 2000, "line" to "Your first mate ended this card. Nothing on it waits on you."))
    }))

    private fun elsewhere(device: String? = "mac-2", pictures: Int = 1) =
        mapOf("page" to "a", "device" to device, "name" to "MacBook Pro", "pictures" to pictures, "files" to 0)

    private fun draft(card: String, waiting: List<Any>): PhoneCardDraft = PhoneCardDraft.read(json(mapOf(
        "cardId" to card, "lifecycle" to "open-1", "revision" to 0, "answers" to emptyList<Any>(), "words" to "", "notes" to emptyList<Any>(), "waiting" to waiting,
    )))!!

    private fun PhoneCardDrafts.waiting(card: PhoneCard) = PhoneWaitingForCard.of(card, elsewhere.value[card.id])

    @Test fun saysWhatWaitsInTheComputersWords() {
        val readings = iosFixture("FilesWaiting.json").list
        assertTrue(readings.isNotEmpty())
        val now = LocalDateTime.of(2026, 10, 14, 15, 30).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli().toDouble()
        for (reading in readings) {
            val name = reading["name"].text
            val entries = reading["waiting"].list.map { one ->
                val ago = one["minutesAgo"].numeric
                PhoneWaitingElsewhere.read(if (ago == null) one else JsonObject(one as JsonObject + ("heardAt" to JsonPrimitive(now - ago * 60_000))))!!
            }
            val at = entries.firstNotNullOfOrNull { it.heardAt } ?: now
            val `when` = if (now - at < 86_400_000) PhoneFormats.time(at) else PhoneFormats.monthDayTime(at)
            val lines = PhoneWaitingLine.lines(entries, "phone-1", now)
            assertEquals(name, reading["lines"].list.map { it["words"].text!!.replace("{when}", `when`) }, lines.map { it.words })
            assertEquals(name, reading["lines"].list.map { it["filesOnly"] == JsonPrimitive(true) }, lines.map { it.filesOnly })
        }
    }

    /** The phone's own photos are in the field already, and what its last run held went with that run. */
    @Test fun saysNothingOfWhatItsOwnDeviceHolds() {
        val own = PhoneWaitingElsewhere.read(json(elsewhere(device = "phone-1")))!!
        assertEquals(emptyList<PhoneWaitingLine>(), PhoneWaitingLine.lines(listOf(own), "phone-1"))
    }

    @Test fun showsWhatWaitsForTheCardsPresentOpeningAndTakesItBack() {
        val home = Home()
        val card = card("a")
        home.drafts.cards(listOf(card))
        home.welcome(knows = true)
        home.drafts.welcome(listOf(draft("a", waiting = listOf(elsewhere()))), home.drafts.reading())
        assertEquals(listOf(1), home.drafts.waiting(card).map { it.pictures })
        assertEquals(emptyList<PhoneWaitingElsewhere>(), home.drafts.waiting(card("a", opening = "open-2")))
        // A live draft heard while a read was out is newer than what the read answers.
        val asked = home.drafts.reading()
        home.drafts.heard(draft("a", waiting = listOf(elsewhere(pictures = 2))))
        home.drafts.welcome(listOf(draft("a", waiting = listOf(elsewhere()))), asked)
        assertEquals(listOf(2), home.drafts.waiting(card).map { it.pictures })
        home.drafts.heard(draft("a", waiting = emptyList()))
        assertTrue(home.drafts.waiting(card).isEmpty())
        // A read that no longer names the card takes its line, and so does a computer that does not know the change.
        home.drafts.heard(draft("a", waiting = listOf(elsewhere())))
        home.drafts.welcome(emptyList(), home.drafts.reading())
        assertTrue(home.drafts.waiting(card).isEmpty())
        home.drafts.heard(draft("a", waiting = listOf(elsewhere())))
        home.welcome(knows = false)
        assertTrue(home.drafts.waiting(card).isEmpty())
        home.end()
    }

    /**
     * Words the computer refused stay on the phone alone, and a draft that only says what waits elsewhere holds none, so it
     * takes none of them away: neither live nor, once the card ended, as the next welcome reads it.
     */
    @Test fun aDraftThatOnlySaysWhatWaitsLeavesTheWordsOnlyThePhoneHolds() {
        val home = Home()
        home.drafts.cards(listOf(card("a")))
        home.welcome(knows = true)
        home.drafts.type("a", "After the tide")
        home.drafts.welcome(emptyList())
        home.settle()
        home.drafts.heard(draft("a", waiting = listOf(elsewhere())))
        assertEquals("After the tide", home.drafts.words.value["a"])
        home.drafts.cards(listOf(card("a", ended = true)))
        home.drafts.welcome(listOf(draft("a", waiting = listOf(elsewhere()))))
        assertEquals("After the tide", home.drafts.words.value["a"])
        home.end()
    }

    /** What happens between two events: every list arrives, one leaves and is still on its way, or nothing. */
    private enum class Pace { Settled, OnItsWay, AtOnce }

    private enum class Event { AddA, RemoveA, AddB, RemoveB, EndA, OpenAAnew, LeaveA, Drop, Welcome, WelcomeOlder, Type }

    /**
     * Three rules, tried on the real drafts in every order of four events from a joined phone with two cards, each order at
     * every [Pace], with the cards' fields behind the connection from the start and with none until one first says its photos:
     *
     * 1. While a computer that knows the change is in reach, its record of this phone is what this phone's fields hold for
     *    the cards it shows, from the welcome on, an empty list included.
     * 2. Typing says no list, and a computer that does not know the change is never sent one.
     * 3. A connection with no field behind it sends no list, so what the computer's record held stays.
     */
    @Test fun theComputerHoldsWhatTheFieldsHoldInEveryOrderOfFourEvents() {
        var orders = listOf(emptyList<Event>())
        repeat(4) { orders = orders.flatMap { before -> Event.entries.map { before + it } } }
        assertEquals(14_641, orders.size)
        for (order in orders) for (pace in Pace.entries) for (fields in listOf(true, false))
            play(order, pace, fields)?.let { fail("$it in $order, $pace, fields from the start: $fields") }
    }

    private fun play(order: List<Event>, pace: Pace, fields: Boolean): String? {
        val home = Home()
        val photos = mutableMapOf("a" to 0, "b" to 0)
        var opening = 1
        var ended = false
        var shown = true
        var knows = true
        var olderHeard = 0
        var said = false
        fun cards() {
            home.record = home.record?.minus("a")
            home.drafts.cards(listOfNotNull(if (shown) card("a", "open-$opening", ended) else null, card("b")))
        }
        fun broken(at: Int): String? {
            if (!said) return if (home.heard.isEmpty()) null else "event $at: a list went with no field behind it"
            if (!knows && home.heard.size != olderHeard) return "event $at: an older computer was sent a list"
            if (!home.reach || !knows) return null
            val held = photos.filter { (id, count) -> count > 0 && (id == "b" || shown) }
            return if (home.record == held) null else "event $at: the computer holds ${home.record}, the fields $held"
        }
        fun hold(id: String, count: Int) { said = true; photos[id] = count; home.drafts.photosWait(photos.toMap()) }
        try {
            cards()
            if (fields) hold("a", 0)
            home.welcome(knows = true)
            home.settle()
            broken(-1)?.let { return it }
            for ((at, event) in order.withIndex()) {
                val lists = home.heard.size
                when (event) {
                    Event.AddA -> hold("a", photos.getValue("a") + 1)
                    Event.RemoveA -> hold("a", 0)
                    Event.AddB -> hold("b", photos.getValue("b") + 1)
                    Event.RemoveB -> hold("b", 0)
                    Event.EndA -> if (shown && !ended) { ended = true; cards() }
                    Event.OpenAAnew -> { opening += 1; ended = false; shown = true; cards() }
                    Event.LeaveA -> { shown = false; cards() }
                    Event.Drop -> home.reach = false
                    // A connection ends before the next one is welcomed, and what was on its way ends with it.
                    Event.Welcome, Event.WelcomeOlder -> {
                        home.reach = false
                        home.settle()
                        knows = event == Event.Welcome
                        olderHeard = home.heard.size
                        home.welcome(knows)
                    }
                    Event.Type -> {
                        home.drafts.type("a", "word $at")
                        if (said) home.drafts.photosWait(photos.toMap())
                        if (pace == Pace.Settled) { home.settle(); if (home.heard.size != lists) return "event $at: typing said a list" }
                    }
                }
                when (pace) {
                    Pace.Settled -> { home.settle(); broken(at)?.let { return it } }
                    Pace.OnItsWay -> home.leave()
                    Pace.AtOnce -> {}
                }
            }
            home.settle()
            return broken(order.size)
        } finally { home.end() }
    }
}
