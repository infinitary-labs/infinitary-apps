package com.getinfinitary.app

import android.app.Application
import com.getinfinitary.kit.PhoneContract
import com.getinfinitary.kit.PhoneJson
import com.getinfinitary.kit.PhoneRequest
import com.getinfinitary.kit.PhoneSession
import com.getinfinitary.kit.PhoneSwipeToDecide
import com.getinfinitary.kit.StandInComputer
import com.getinfinitary.kit.get
import com.getinfinitary.kit.list
import com.getinfinitary.kit.text
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * INF-17652's approved plan, from the captain's "when something new arrives in the background ... the UI thread needs to
 * stay focused on user interactions": what arrives draws the workspace and a card's page again only when it changes what
 * they show (docs/android.md, "What may run on the UI thread"). It counts draws on the iPhone kit's own Home fixture and
 * its recorded board, and never reads a clock.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = Application::class, sdk = [35], qualifiers = "w411dp-h891dp-xxhdpi")
class PhoneArrivalDrawsTest : PhoneScreenFixture() {
    private val drawn = mutableListOf<String>()
    private val home = StandInComputer.home.list
    private val shown = home.first()["id"].text!!
    private val board = StandInComputer.recorded("PhoneProjectFocus.generated.json")["board"] as JsonObject
    private val served = mutableMapOf<String, JsonElement>(PhoneRequest.`board`.raw to board)
    private var seq = 0

    private fun joined(swipe: Boolean): Pair<StandInComputer, PhoneSession> {
        val computer = StandInComputer(served)
        val saved = PreferencesSaved(context)
        PhoneSwipeToDecide.save(swipe, saved)
        val session = inReach(computer, appearance = PhoneAppearance(saved), drawn = { drawn += it })
        until { session.taskBoard.value != null }
        settle()
        return computer to session
    }

    private fun settle() { compose.waitForIdle(); frames(10) { false }; compose.waitForIdle() }

    /** What draws again as `arrives` lands in the session, by name, once the screen is still. */
    private fun draws(what: String, arrives: () -> Unit, landed: () -> Boolean): Set<String> {
        drawn.clear()
        arrives()
        until(landed)
        settle()
        return drawn.toSet().also { println("$what drew $it") }
    }

    private fun push(computer: StandInComputer, channel: String, payload: JsonElement) =
        computer.frame("t" to "push", "seq" to ++seq, "channel" to channel, "payload" to payload)

    private fun card(from: JsonElement, vararg changes: Pair<String, JsonElement>) = JsonObject((from as JsonObject) + changes)

    private fun thread(card: String, vararg lines: String) = PhoneJson.obj(
        "cardId" to JsonPrimitive(card),
        "messages" to JsonArray(lines.map { PhoneJson.obj("who" to JsonPrimitive("crewmate"), "text" to JsonPrimitive(it), "at" to JsonPrimitive(1_793_984_400_000L)) }),
    )

    private fun arrivals(swipe: Boolean) {
        val (computer, session) = joined(swipe)
        // A task no card on Home is about moves, as at every turn the crew takes.
        val moved = JsonObject(board + mapOf(
            "seq" to JsonPrimitive(90_001),
            "tasks" to JsonArray(board["tasks"].list.mapIndexed { index, task ->
                if (index == 0) JsonObject((task as JsonObject) + ("title" to JsonPrimitive("Chart the outer reef"))) else task
            }),
        ))
        assertEquals(emptySet<String>(), draws("a task update", { push(computer, "inf:tasks", moved) }, { session.taskBoard.value?.seq == 90_001 }))
        served[PhoneContract.feed] = JsonArray(listOf(PhoneJson.obj(
            "kind" to JsonPrimitive("task_report"), "at" to JsonPrimitive(1_793_984_400_000L), "taskKey" to JsonPrimitive("INF-1"),
            "text" to JsonPrimitive("Compared the pier's tide table."),
        )))
        assertEquals(emptySet<String>(), draws("an activity line",
            { push(computer, "inf:event", PhoneJson.obj("type" to JsonPrimitive("task_event"), "taskId" to JsonPrimitive("t-1"), "feed" to JsonPrimitive(true))) },
            { computer.answer(JsonArray(home)); session.feed.value == served[PhoneContract.feed] }))
        assertEquals(emptySet<String>(), draws("a message on another card",
            { push(computer, "inf:cards:thread", thread("c-elsewhere", "Read the harbour log.")) }, { session.threads.value.containsKey("c-elsewhere") }))

        // A new card draws the workspace, whose count it changes, and its own page at most, never the page on screen.
        val extra = card(home[1], "id" to JsonPrimitive("c-new"), "title" to JsonPrimitive("The new buoy is in"))
        val arrived = draws("a new card", { push(computer, "inf:cards", JsonArray(home + extra)) }, { session.cards.value.any { it.id == "c-new" } })
        assertTrue("the count of cards draws again", "workspace" in arrived)
        assertTrue("the card on screen drew again for another card: $arrived", shown !in arrived)

        // The other side of the rule: what the page shows, changed, draws it.
        assertTrue(shown in draws("a message on the card on screen",
            { push(computer, "inf:cards:thread", thread(shown, "The chart is redrawn.")) }, { session.threads.value.containsKey(shown) }))
        val changed = card(home.first(), "title" to JsonPrimitive("Chart the northern entrance again"))
        assertTrue(shown in draws("the card on screen, changed",
            { push(computer, "inf:cards", JsonArray(listOf(changed) + home.drop(1) + extra)) },
            { session.cards.value.first().title == "Chart the northern entrance again" }))
    }

    @Test fun anArrivalDrawsOnlyWhatItChangesInTheRow() = arrivals(swipe = false)
    @Test fun anArrivalDrawsOnlyWhatItChangesInTheDeck() = arrivals(swipe = true)
}
