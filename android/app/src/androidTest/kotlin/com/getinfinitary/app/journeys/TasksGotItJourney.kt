package com.getinfinitary.app.journeys

import android.graphics.Rect
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import kotlin.math.ceil

/**
 * The `tasks-got-it` part (scripts/android-test-plan.ts), what the iPhone's `testGotItOnEveryNote` checks: issue #3258,
 * one press on Tasks takes Got it on every note about merged work that needs nothing else, and leaves every other card.
 *
 * Data: four crewmates' notes about merged work, one of them put aside, beside a merged note with words not sent yet, one
 * with a line in its thread, a note about work that did not merge, a decision and a saved answer
 * (tests/helpers/phoneGotItAll.ts).
 * Completion: the search button and, under it, the Waiting on you header's count of the four notes sit below the last
 * card's notice; the computer refuses one of the four at the tap, whose note comes back with the button for it, below the
 * two-line notice that says why; a second tap takes the button away; the computer then holds the other five, and the
 * press closed no task.
 */
@RunWith(AndroidJUnit4::class)
class TasksGotItJourney : Journey() {
    @Test fun takesGotItOnEveryNote() {
        launchFresh()
        join()
        val fixture = home("got-it-all-fixture")

        tab("tasks")
        val button = By.res("got-it-all")
        requireVisible(By.copy(button).hasDescendant(By.text(fixture.getString("button"))), "The button counts the four notes", 20_000)
        listBelow(By.res("phone-notice").hasDescendant(By.text(fixture.getString("newest"))), button)
        picture("tasks-got-it")

        home("refuse-next-change", body = JSONObject().put("channel", "inf:cards:note-done").put("words", REFUSAL).toString())
        tap(button)
        listBelow(By.res("change-notice").hasDescendant(By.text(REFUSAL)), By.copy(button).hasDescendant(By.text(fixture.getString("last"))))
        picture("tasks-got-it-refused")
        assertTrue("The refusal's notice leaves by itself\n${dump()}", waitForGone(By.res("change-notice"), 15_000))
        tap(button)
        assertTrue("Nothing is left for the button to do\n${dump()}", waitForGone(button))
        val after = home("got-it-all-wait")
        assertEquals(words(fixture.getJSONArray("stays")), words(after.getJSONArray("open")))
        assertEquals(emptyList<String>(), words(after.getJSONArray("closed")))
        picture("tasks-got-it-pressed")
    }

    /**
     * Waits until the notice, the search button and the button stand still in that order, top to bottom: the list moves
     * down a frame after a notice shows. A new card's notice and the search button are 44 dp tall and pressable, and
     * Android reports each with its 48 dp touch area, 2 dp past either edge, so right as drawn they overlap by 4 dp. A
     * change's notice is not pressable and is reported as drawn, so there only the search button's 2 dp count.
     */
    private fun listBelow(notice: BySelector, button: BySelector) {
        val widened = ceil(4 * instrumentation.targetContext.resources.displayMetrics.density).toInt()
        var places = emptyList<Rect?>()
        val below = CardNodes.waitUntil(20_000) {
            val before = places
            places = listOf(notice, By.res("tasks-search-open"), button).map(::placeOf)
            val (over, search, counted) = places
            places == before && over != null && search != null && counted != null &&
                search.top >= over.bottom - widened && counted.top >= search.bottom
        }
        // Only a failure reads the screen out: a change's notice stays four seconds, and its picture comes next.
        if (!below) fail("The notice, the search button and the button stand in that order: $places\n${dump()}")
    }

    private fun words(list: JSONArray): List<String> = List(list.length()) { list.getString(it) }

    private companion object {
        /** Two lines on a phone, so its notice reaches lower than one line would. */
        const val REFUSAL = "The harbour office is still changing this note, so press Got it on it again in a moment."
    }
}
