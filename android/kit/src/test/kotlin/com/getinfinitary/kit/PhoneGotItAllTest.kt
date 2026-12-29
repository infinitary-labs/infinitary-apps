package com.getinfinitary.kit

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test

/**
 * Issue #3258, "Clear many waiting note cards at once": its maintainers welcome one press that "takes only notes about
 * work that already merged" and "leaves out threads, unsent words and anything that still needs a press".
 *
 * The rule: Got it on every merge note presses a card if and only if it is a live note the computer marked for it, with no
 * choices, its author owes no answer, it is within the project focus, shown or put aside, and nothing on this phone waits unsent or on its
 * way for it. Checked on every combination of the values below, through the session's own press, as the Mac's
 * `gotItAll.test.ts` and the iPhone's `PhoneGotItAllTests` check it.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class PhoneGotItAllTest {
    private class Case(val name: String, val presses: Boolean, val fields: Map<String, Any?> = emptyMap())
    private class Held(val name: String, val presses: Boolean, val hold: TestScope.(PhoneSession, String) -> Unit)

    @Before fun words() = EnglishWords.use()

    /** A note's button as the computer sends it (`NoteDone`, src/shared/cardLeave.ts). */
    private fun button(label: String, word: String, closes: Boolean, together: Boolean = false): Map<String, Any?> = mapOf("noteDone" to buildMap {
        put("label", label); put("restWords", ""); put("closesTask", closes)
        put("said", mapOf("label" to mapOf("m" to word), "restWords" to mapOf("m" to "${word}Rest")))
        if (together) put("together", true)
    })
    private val gotIt = button("Got it", "cardGotIt", closes = false, together = true)

    private val buttons = listOf(
        Case("Got it on a merge note", true, gotIt),
        Case("Got it on any other note", false, button("Got it", "cardGotIt", closes = false)),
        Case("Done, closing its task", false, button("Done", "cardAnswerDone", closes = true)),
        Case("Done, its task held open", false, button("Done", "cardAnswerDone", closes = false)),
        Case("no button", false),
    )
    private val choices = listOf(
        Case("no choices", true),
        Case("choices", false, mapOf("actions" to listOf(mapOf("id" to "yes", "label" to "Yes", "default" to true)))),
    )
    private val endings = listOf(
        Case("live", true),
        Case("ended", false, mapOf("ended" to mapOf("by" to "crewmate", "at" to 1, "line" to "Its author closed it"))),
    )
    private val answers = listOf(
        Case("no answer owed", true),
        Case("an answer owed", false, mapOf("awaiting" to "answer")),
        Case("replied to and still shown", false, mapOf("awaiting" to "answer", "sentBackAt" to 1)),
        Case("closing out", false, mapOf("awaiting" to "close-out", "sentBackAt" to 1)),
    )
    /** The board's `t-1` is in the focused project and its `t-5` in another. */
    private val places = listOf(
        Case("shown", true, mapOf("taskId" to "t-1")),
        Case("put aside", true, mapOf("taskId" to "t-1", "minimized" to true)),
        Case("about no task", true),
        Case("in another project", false, mapOf("taskId" to "t-5")),
        Case("put aside in another project", false, mapOf("taskId" to "t-5", "minimized" to true)),
    )
    private fun reading(changed: Boolean, skipped: Boolean = false): JsonElement = json(listOf(mapOf(
        "name" to "when", "question" to "When", "values" to listOf("today"), "changed" to changed, "skipped" to skipped,
    )))
    private val held = listOf(
        Held("nothing", true) { _, _ -> },
        Held("only spaces", true) { session, id -> session.drafts.type(id, "  \n") },
        Held("a prefilled answer left as written", true) { session, id -> session.drafts.read(id, reading(changed = false)) },
        Held("a skipped question", true) { session, id -> session.drafts.read(id, reading(changed = true, skipped = true)) },
        Held("photos sent since", true) { session, id ->
            session.drafts.keep(id, PhoneCardDrafts.Kept.Photos, true)
            session.drafts.keep(id, PhoneCardDrafts.Kept.Photos, false)
        },
        Held("words", false) { session, id -> session.drafts.type(id, "Which one?") },
        Held("another screen's words, waiting on this field", false) { session, id ->
            session.drafts.typing(id, true)
            session.drafts.heard(PhoneCardDraft(id, revision = 1, words = "From the Mac"))
        },
        Held("a queued note", false) { session, id -> session.drafts.note(id, listOf(json(mapOf("id" to "n")))) },
        Held("a pick", false) { session, id -> session.drafts.read(id, reading(changed = true)) },
        Held("photos", false) { session, id -> session.drafts.keep(id, PhoneCardDrafts.Kept.Photos, true) },
        Held("a comment being written", false) { session, id -> session.drafts.keep(id, PhoneCardDrafts.Kept.Comment, true) },
        Held("a thrown choice waiting out its Undo", false) { session, id -> session.drafts.keep(id, PhoneCardDrafts.Kept.Choice, true) },
        Held("a reply on its way", false) { session, id ->
            backgroundScope.launch {
                runCatching {
                    session.change(PhoneIntent.Kind.Reply(id, "Which one?", 0), PhoneCardRequest.`reply`, listOf(JsonPrimitive(id), JsonPrimitive("Which one?")))
                }
            }
            runCurrent()
        },
    )

    private fun card(id: String, vararg parts: Map<String, Any?>): Map<String, Any?> = parts.fold(mapOf<String, Any?>(
        "id" to id, "title" to id, "author" to "crewmate", "body" to "<p>Read it.</p>", "actions" to emptyList<Any>(),
    )) { fields, part -> fields + part }

    /** A phone in reach of a computer holding `cards` on the project filter's board. */
    private fun TestScope.joined(cards: List<Map<String, Any?>>): Pair<StandInComputer, PhoneSession> {
        val computer = StandInComputer(mapOf(PhoneRequest.`board`.raw to iosFixture("PhoneProjectFocus.generated.json")["board"]!!))
        val session = PhoneSession(
            mac = JoinedMac(listOf("192.168.1.20:47623"), "a".repeat(43), "phone-1", "Studio"),
            dialer = { computer }, scope = backgroundScope, appVersion = "1.0.0",
            now = { testScheduler.currentTime }, wall = { testScheduler.currentTime }, random = { 1.0 },
            decoding = StandardTestDispatcher(testScheduler),
        )
        session.start()
        runCurrent()
        computer.welcome(0, "reload")
        runCurrent()
        computer.answer(json(cards))
        runCurrent()
        return computer to session
    }

    private fun presses(computer: StandInComputer) = computer.invokes.filter { it["channel"].text == PhoneCardRequest.`noteDone`.raw }

    @Test fun thePressTakesExactlyTheMarkedNotesThatNeedNothingButAGotItInEveryCombination() {
        val cards = mutableListOf<Map<String, Any?>>()
        val takes = mutableMapOf<String, Boolean>()
        for (button in buttons) for (choice in choices) for (ending in endings) for (answer in answers) for (place in places) {
            val parts = listOf(button, choice, ending, answer, place)
            val id = parts.joinToString { it.name }
            cards += card(id, *parts.map { it.fields }.toTypedArray())
            takes[id] = parts.all { it.presses }
        }
        assertEquals(5 * 2 * 2 * 4 * 5, takes.size)
        assertEquals(3, takes.values.count { it })

        for (held in held) runTest {
            val (computer, session) = joined(cards)
            session.drafts.welcome(emptyList())
            for (id in takes.keys) held.hold(this, session, id)
            val expected = takes.filterValues { it && held.presses }.keys.sorted()
            assertEquals(held.name, expected, session.notesToGotIt("p-inf").map { it.id }.sorted())
            session.pressEveryGotIt("p-inf")
            runCurrent()
            assertEquals(held.name, expected, presses(computer).map { it["args"].list.first().text.orEmpty() }.sorted())
        }
    }

    @Test fun eachNoteLeavesAtTheTapWithItsOwnVersionAndARefusedOneComesBackSayingWhy() = runTest {
        val changed = "This card changed. Look at it again."
        val (computer, session) = joined(listOf(
            card("read", gotIt, mapOf("lifecycleId" to "life-1", "offerId" to "offer-1")),
            card("changed", gotIt, mapOf("lifecycleId" to "life-2", "offerId" to "offer-2")),
        ))
        session.pressEveryGotIt(null)
        runCurrent()
        assertEquals("Both leave at the tap", emptyList<String>(), session.cards.value.map { it.id })
        val sent = presses(computer).associateBy { it["args"].list.first().text }
        assertEquals(listOf("life-1", "offer-1"), listOf("lifecycleId", "offerId").map { sent.getValue("read")["args"].list.last()[it].text })
        assertEquals(listOf("life-2", "offer-2"), listOf("lifecycleId", "offerId").map { sent.getValue("changed")["args"].list.last()[it].text })
        computer.frame("t" to "result", "id" to sent.getValue("read")["id"].whole, "ok" to true, "value" to emptyMap<String, Any>())
        computer.frame("t" to "result", "id" to sent.getValue("changed")["id"].whole, "ok" to true, "value" to mapOf("refusal" to changed))
        runCurrent()
        assertEquals(listOf("changed"), session.cards.value.map { it.id })
        assertEquals(changed, session.changeNotice.value?.words)
    }

    /** The Mac's window takes no change either while its first mate cannot make one. */
    @Test fun aPhoneOutOfReachOffersNothing() = runTest {
        val (_, session) = joined(listOf(card("read", gotIt)))
        assertEquals(listOf("read"), session.notesToGotIt(null).map { it.id })
        session.stop()
        runCurrent()
        assertEquals(emptyList<String>(), session.notesToGotIt(null).map { it.id })
    }
}
