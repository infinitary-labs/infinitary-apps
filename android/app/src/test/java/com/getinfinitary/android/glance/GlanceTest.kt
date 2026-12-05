package com.getinfinitary.android.glance

import android.net.Uri
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/**
 * The Home Screen widget's record (docs/ios.md, "The Home Screen widget"; docs/android.md, "The widget and the
 * shortcuts"): what the board and cards say, in Home's order and within the iPhone's limits, with the taps' links
 * carrying ids only. Each row below is shaped as the computer's board and cards list send it.
 */
@RunWith(RobolectricTestRunner::class)
class GlanceTest {
    private val studio = GlanceComputer("EWYEB9cN7aueQ-3-92zsfCE0H58PPzZo7KnPANeYnnE", "Studio")

    private fun task(id: String, key: String, extra: String = "", status: String = "active", at: Long = 1_764_000_000_000) =
        JSONObject("""{"id":"$id","key":"$key","kind":"work","title":"Task $key","status":"$status","projectId":"p1","createdAt":${at - 1000},"updatedAt":$at$extra}""")

    private fun card(id: String, extra: String = "", actions: String = """[{"id":"ok","label":"Do it"},{"id":"no","label":"No"}]""") =
        JSONObject("""{"id":"$id","author":"crewmate","title":"Card $id","actions":$actions$extra}""")

    private val projects = listOf(JSONObject("""{"id":"p1","key":"WEB","name":"Website"}"""))
    private fun glance(tasks: List<JSONObject>, cards: List<JSONObject>) = Glance.of(studio, tasks, projects, cards, 1_764_000_000.0)

    @Test
    fun countsEveryTaskWaitingOrWorkingAndNamesTheirCards() {
        val tasks = listOf(
            task("t1", "WEB-1", ""","waitingCardId":"c1""""), task("t2", "WEB-2"), task("t3", "WEB-3"),
            task("t4", "WEB-4", status = "done"), task("t5", "WEB-5", ""","backlogSince":1764000000000"""),
        )
        val glance = glance(tasks, listOf(card("c1", ""","taskId":"t1"""")))
        assertEquals(1, glance.waiting)
        assertEquals(2, glance.working)
        assertEquals(1, glance.open)
        assertEquals(GlanceCard("c1", "t1", "WEB-1", "Card c1", GlanceAsk.Decision, "Website"), glance.cards.single())
    }

    @Test
    fun aTaskRestingOnOthersOrPutOffByYourWordIsNotWorking() {
        val idle = ""","workPosture":{"state":"idle","reason":"waiting",%s}"""
        val tasks = listOf(
            task("t1", "WEB-1"),
            task("t2", "WEB-2", idle.format(""""putOff":"word"""")),
            task("t3", "WEB-3", idle.format(""""outside":"the maintainers"""")),
            task("t4", "WEB-4", idle.format(""""putOff":"date"""")),
        )
        val glance = glance(tasks, emptyList())
        assertEquals(2, glance.working)
        assertEquals(listOf("WEB-1", "WEB-4"), glance.tasks.map { it.key })
    }

    @Test
    fun workingTasksListMostRecentlyWrittenFirstAndStopAtThree() {
        val tasks = (1..5).map { task("t$it", "WEB-$it", at = 1_764_000_000_000 + it * 1000L) }
        val glance = glance(tasks, emptyList())
        assertEquals(5, glance.working)
        assertEquals(listOf("WEB-5", "WEB-4", "WEB-3"), glance.tasks.map { it.key })
    }

    @Test
    fun cardsFollowHomesStackAndStopAtFourWhileOpenCountsThemAll() {
        val stack = (1..6).map { card("c$it") }
        val hidden = listOf(
            card("min", ""","minimized":true"""), card("end", ""","ending":{"at":1}"""),
            card("author-ended", ""","ended":{"at":1}"""), card("early", ""","awaiting":"answer""""),
        )
        val glance = glance(emptyList(), stack + hidden)
        assertEquals(6, glance.open)
        assertEquals(listOf("c1", "c2", "c3", "c4"), glance.cards.map { it.id })
    }

    @Test
    fun aCardAsksAMergeADecisionOrToBeRead() {
        val merge = """[{"id":"merge","label":"Merge","effect":{"kind":"merge","after":"close"}}]"""
        val glance = glance(emptyList(), listOf(card("a", actions = merge), card("b"), card("c", actions = "[]")))
        assertEquals(listOf(GlanceAsk.Merge, GlanceAsk.Decision, GlanceAsk.Note), glance.cards.map { it.ask })
    }

    @Test
    fun aFirstMateNoteWithNoTaskStillWaitsWithNoKeyOrProject() {
        val glance = glance(emptyList(), listOf(card("note", actions = "[]")))
        assertEquals(0, glance.waiting)
        assertEquals(GlanceCard("note", null, null, "Card note", GlanceAsk.Note, null), glance.cards.single())
    }

    @Test
    fun theRecordSurvivesBeingKeptAndAnotherShapeReadsAsNone() {
        val glance = glance(listOf(task("t1", "WEB-1", ""","waitingCardId":"c1""""), task("t2", "WEB-2")), listOf(card("c1", ""","taskId":"t1"""")))
        assertEquals(glance, Glance.parse(glance.toJson()))
        assertNull(Glance.parse(JSONObject(glance.toJson()).put("v", 2).toString()))
        assertNull(Glance.parse("not a record"))
        assertNull(Glance.parse(null))
    }

    @Test
    fun aRecordThatNamesNoComputerRoundTripsAsNone() {
        val none = Glance.none(1_764_000_000.0)
        assertNull(Glance.parse(none.toJson())!!.computer)
        assertEquals(none, Glance.parse(none.toJson()))
    }

    @Test
    fun aWriteThatChangesNothingButTheTimeHasTheSameFacts() {
        val before = glance(listOf(task("t1", "WEB-1")), emptyList())
        assertTrue(before.sameFacts(before.copy(at = before.at + 60)))
        assertTrue(!before.sameFacts(before.copy(working = 2)))
    }

    @Test
    fun linksCarryIdsOnlyAndReadBackToTheSameLink() {
        val card = GlanceLink.Card("card 1/x", studio.pin)
        assertEquals("infinitary://open/card/card%201%2Fx?computer=${studio.pin}", card.uri().toString())
        for (link in listOf(card, GlanceLink.Task("t1", studio.pin), GlanceLink.Message, GlanceLink.Home)) {
            assertEquals(link, GlanceLink.of(link.uri()))
        }
    }

    @Test
    fun aJoinLinkOrAnIncompleteLinkIsNotAGlanceLink() {
        assertNull(GlanceLink.of(Uri.parse("infinitary://join?pin=abc")))
        assertNull(GlanceLink.of(Uri.parse("infinitary://open/card/c1")))
        assertNull(GlanceLink.of(Uri.parse("infinitary://open/elsewhere")))
        assertNull(GlanceLink.of(Uri.parse("https://open/home")))
        assertNull(GlanceLink.of(null))
    }
}
