package com.getinfinitary.android.glance

import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.TextView
import androidx.test.core.app.ApplicationProvider
import com.getinfinitary.android.R
import com.getinfinitary.android.ui.DesignTokens
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/**
 * The widget as the launcher inflates it (docs/ios.md, "The Home Screen widget"): each size draws the facts of the
 * record in the iPhone's order. Waiting cards list in the medium and large sizes up to their limits with "+N more"
 * beyond them; with none waiting the first mate shows; with no computer joined the widget says to open Infinitary.
 */
@RunWith(RobolectricTestRunner::class)
class GlanceWidgetTest {
    private val context = ApplicationProvider.getApplicationContext<android.content.Context>()
    private val studio = GlanceComputer("EWYEB9cN7aueQ-3-92zsfCE0H58PPzZo7KnPANeYnnE", "Studio")
    private val at = 1_796_303_100.0
    private val now = (at * 1000).toLong() + 60_000

    private fun card(n: Int) = GlanceCard("c$n", "t$n", "WEB-$n", "Card $n", GlanceAsk.Decision, "Website")
    private val task = { n: Int -> GlanceTask("t$n", "WEB-$n", "Task $n") }

    private fun draw(glance: Glance?, size: GlanceSize): ViewGroup {
        val views = GlanceWidget.views(context, glance, size, now, DesignTokens.dark)
        return views.apply(context, FrameLayout(context)) as ViewGroup
    }

    private fun ViewGroup.texts(): List<String> {
        val found = mutableListOf<String>()
        fun walk(view: View) {
            if (view is TextView && view.visibility == View.VISIBLE && view.text.isNotEmpty()) found += view.text.toString()
            if (view is ViewGroup) (0 until view.childCount).forEach { walk(view.getChildAt(it)) }
        }
        walk(this)
        return found
    }

    private val waiting = Glance(studio, at, 3, 2, 5, (1..4).map { card(it) }, listOf(task(1), task(2)))

    @Test
    fun theSmallWidgetShowsTheWaitingCountTheFirstCardAndTheWorkingCount() {
        val texts = draw(waiting, GlanceSize.Small).texts()
        assertTrue(texts.toString(), texts.containsAll(listOf("3", "Waiting on you", "WEB-1 Card 1")))
        assertTrue(texts.any { it.endsWith("2 working") })
    }

    @Test
    fun theMediumWidgetListsTwoCardsAndCountsTheRestOfTheOpenOnes() {
        val texts = draw(waiting, GlanceSize.Medium).texts()
        assertTrue(texts.toString(), texts.contains("WEB-1 Card 1") && texts.contains("WEB-2 Card 2") && !texts.contains("WEB-3 Card 3"))
        assertTrue(texts.contains("+3 more"))
        assertTrue(texts.contains("Decision · Website"))
    }

    @Test
    fun theLargeWidgetListsThreeCardsTheWorkingTasksAndTheMessageBox() {
        val texts = draw(waiting, GlanceSize.Large).texts()
        assertTrue(texts.toString(), (1..3).all { texts.contains("WEB-$it Card $it") } && !texts.contains("WEB-4 Card 4"))
        assertTrue(texts.contains("+2 more"))
        assertTrue(texts.contains("WEB-1 Task 1") && texts.contains("WEB-2 Task 2"))
        assertTrue(texts.contains(context.getString(R.string.phoneComposerPlaceholder)))
        assertTrue(texts.contains("Studio · 10:06 AM") || texts.any { it.startsWith("Studio · ") })
    }

    @Test
    fun withNothingWaitingTheMediumWidgetSaysSoBesideTheWorkingTasks() {
        val quiet = Glance(studio, at, 0, 1, 0, emptyList(), listOf(task(7)))
        val texts = draw(quiet, GlanceSize.Medium).texts()
        assertTrue(texts.toString(), texts.contains("No cards waiting") && texts.contains("WEB-7 Task 7"))
        assertTrue(!texts.contains("Waiting on you"))
    }

    @Test
    fun aFirstMateNoteWaitingWithNoTaskStillListsCards() {
        val note = Glance(studio, at, 0, 0, 1, listOf(GlanceCard("n", null, null, "Welcome", GlanceAsk.Note, null)), emptyList())
        val texts = draw(note, GlanceSize.Medium).texts()
        assertTrue(texts.toString(), texts.contains("Welcome") && texts.contains("Note"))
    }

    @Test
    fun withNoComputerJoinedEverySizeSaysToOpenInfinitary() {
        for (glance in listOf(null, Glance.none(at))) for (size in GlanceSize.entries) {
            assertEquals(listOf(context.getString(R.string.phoneWidgetJoin)), draw(glance, size).texts())
        }
    }

    @Test
    fun theSizeFollowsTheRoomTheLauncherGives() {
        assertEquals(GlanceSize.Small, GlanceSize.of(110, 110))
        assertEquals(GlanceSize.Medium, GlanceSize.of(250, 110))
        assertEquals(GlanceSize.Large, GlanceSize.of(250, 250))
    }
}
