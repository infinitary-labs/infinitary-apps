package com.getinfinitary.android.ui

import androidx.test.core.app.ApplicationProvider
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/**
 * A task's record on Android reads the Mac's record the way the iPhone does (docs/ios.md, "Talk and tasks"): the bar
 * (`recordBarOf`, src/shared/recordBar.ts), the status words (`taskStatusOf`, src/shared/taskPresentation.ts) and the
 * Crewmate tab's lines (src/shared/crewTranscript.ts). Each task below is shaped as the computer's board sends it.
 */
@RunWith(RobolectricTestRunner::class)
class RecordRulesTest {
    private val context = ApplicationProvider.getApplicationContext<android.content.Context>()
    private fun task(json: String) = JSONObject(json)

    private val interrupted = """{"id":"t1","key":"INF-7","kind":"work","status":"active","activity":"interrupted","startedAt":1764000000000,"startPolicy":"when-ready"}"""

    @Test
    fun interruptedWorkIsMarkedInterruptedAndOffersContinue() {
        assertEquals(Mark.Interrupted, TaskRecord.status(task(interrupted)).mark)
        assertEquals("Interrupted", context.getString(Mark.Interrupted.word))
        assertEquals(TaskRecord.Bar(TaskRecord.End.Stop, TaskRecord.Next.Continue, false), TaskRecord.bar(task(interrupted)))
    }

    @Test
    fun continueRunsTheComputersOwnMoveOnTheTaskRunChannel() {
        assertEquals("continue-task", TaskRecord.Next.Continue.move)
        val (channel, args) = TaskCalls.run("t1", TaskRecord.Next.Continue.move!!)
        assertEquals("inf:task:run", channel)
        assertEquals("""["t1","continue-task"]""", args.toString())
    }

    @Test
    fun workThatIsRunningOrIdleOffersNoContinue() {
        assertNull(TaskRecord.bar(task("""{"kind":"work","status":"active","activity":"running","startedAt":1}"""))?.next)
        assertNull(TaskRecord.bar(task("""{"kind":"work","status":"active","activity":"idle","startedAt":1}"""))?.next)
    }

    @Test
    fun aWaitingDecisionOutranksAnInterruptionAndOffersShowTheCard() {
        val bar = TaskRecord.bar(task("""{"kind":"work","status":"active","activity":"interrupted","startedAt":1,"waitingCardId":"c9"}"""))
        assertEquals(TaskRecord.Next.ShowCard, bar?.next)
        assertEquals(TaskRecord.End.Stop, bar?.end)
    }

    @Test
    fun openWorkOnRequestOffersStartAndATryAgainAfterAFailedStart() {
        val onRequest = """"kind":"work","status":"open","startPolicy":"on-request","startedAt":null,"activity":null"""
        assertEquals(TaskRecord.Bar(TaskRecord.End.Drop, TaskRecord.Next.Start, false), TaskRecord.bar(task("{$onRequest}")))
        assertEquals(TaskRecord.Next.TryAgain, TaskRecord.bar(task("""{$onRequest,"startNotice":{"reason":"No computer is free"}}"""))?.next)
        assertEquals("Could not start. No computer is free", TaskRecord.startNotice(context, task("""{$onRequest,"startNotice":{"reason":"No computer is free"}}""")))
    }

    @Test
    fun startIsShownButBlockedWhileSomethingItWaitsOnIsOpen() {
        val bar = TaskRecord.bar(task("""{"kind":"work","status":"open","startPolicy":"when-ready","startedAt":null,"activity":null,"blockedBy":["INF-3"]}"""))
        assertEquals(TaskRecord.Bar(TaskRecord.End.Drop, TaskRecord.Next.Start, true), bar)
    }

    @Test
    fun workQueuedToStartByItselfOffersNoStart() {
        assertNull(TaskRecord.bar(task("""{"kind":"work","status":"open","startPolicy":"when-ready","startedAt":null,"activity":null}"""))?.next)
    }

    @Test
    fun aStartInFlightReadsStartingWithNoEndButton() {
        assertEquals(TaskRecord.Bar(null, TaskRecord.Next.Starting, true),
            TaskRecord.bar(task("""{"kind":"work","status":"open","startPolicy":"on-request","startedAt":null,"activity":null,"startAttempt":{"phase":"preparing"}}""")))
    }

    @Test
    fun droppedWorkMayStartAgainUnlessItHasPartsOrWasReplaced() {
        assertEquals(TaskRecord.Next.StartAgain, TaskRecord.bar(task("""{"kind":"work","status":"dropped","children":{"total":0}}"""))?.next)
        assertNull(TaskRecord.bar(task("""{"kind":"work","status":"dropped","children":{"total":2}}""")))
        assertNull(TaskRecord.bar(task("""{"kind":"work","status":"dropped","replacedBy":"t2","children":{"total":0}}""")))
        assertNull(TaskRecord.bar(task("""{"kind":"work","status":"done"}""")))
    }

    @Test
    fun theFirstMatesQuestionIsDeclinedNotDroppedAndItsWaitingCardCanBeShown() {
        assertEquals(TaskRecord.Bar(TaskRecord.End.Dismiss, TaskRecord.Next.ShowCard, false), TaskRecord.bar(task("""{"kind":"decision","status":"open","waitingCardId":"c1"}""")))
    }

    @Test
    fun dropTaskAsksInTheComputersWordsNamingWhoWaitsAndWhatKeepsWorking() {
        val unstarted = task("""{"id":"t4","key":"GDN-4","kind":"work","status":"open","startedAt":null,"activity":null,
            "dropEffects":{"parts":[{"key":"GDN-5","title":"a","started":false}],"waiting":[{"key":"GDN-6","title":"b"},{"key":"GDN-7","title":"c"}],"underway":[]}}""")
        assertEquals(
            "Drop GDN-4? It won't start, and there is no unfinished work to keep. Its record stays. " +
                "Its part GDN-5 stays planned. 2 tasks are still waiting on this work (GDN-6, GDN-7). Dropping this task will not start them.",
            TaskRecord.dropQuestion(context, unstarted, TaskRecord.End.Drop))
    }

    @Test
    fun dropTaskSendsTheEffectsTheCaptainReviewedAndRefusesWhenTheRecordChanged() {
        val unstarted = task("""{"id":"t4","key":"GDN-4","kind":"work","status":"open","startedAt":null,"activity":null,
            "dropEffects":{"parts":[],"waiting":[{"key":"GDN-6","title":"b"}],"underway":[{"key":"GDN-8","title":"d"}]}}""")
        assertEquals("""["t4","drop-task",{"parts":[],"waiting":["GDN-6"],"underway":["GDN-8"]}]""", TaskRecord.endCall(unstarted, TaskRecord.End.Drop).second.toString())
        val changed = task("""{"id":"t4","key":"GDN-4","kind":"work","status":"open","startedAt":null,"activity":null}""")
        assertEquals(com.getinfinitary.android.R.string.recordDropReviewStale, TaskRecord.dropRefusal(changed, TaskRecord.End.Drop))
        val started = task("""{"id":"t1","key":"INF-7","kind":"work","status":"active","startedAt":1}""")
        assertNull(TaskRecord.dropRefusal(started, TaskRecord.End.Stop))
        assertEquals("""["t1","stop-task"]""", TaskRecord.endCall(started, TaskRecord.End.Stop).second.toString())
        assertTrue(TaskRecord.dropQuestion(context, started, TaskRecord.End.Stop).startsWith("Drop INF-7? It ends the task and keeps a copy of its unfinished work."))
    }

    @Test
    fun theCrewmateTabsStatusLineFollowsTheTurnTheBrowserAndTheCaptainsWait() {
        assertEquals(CrewState.Working, TaskRecord.crewState(task("""{"status":"active","activity":"running"}"""), null))
        assertEquals(CrewState.Working, TaskRecord.crewState(task("""{"status":"active","activity":"stopping"}"""), null))
        assertEquals(CrewState.Working, TaskRecord.crewState(task("""{"status":"active","activity":"idle"}"""), JSONObject("""{"text":"","since":5}""")))
        assertEquals(CrewState.Paused, TaskRecord.crewState(task("""{"status":"active","activity":"running","browser":{"state":"open","control":"captain"}}"""), null))
        assertEquals(CrewState.Waiting, TaskRecord.crewState(task("""{"status":"active","activity":"idle","waitingCardId":"c1"}"""), JSONObject("""{"text":"","since":null}""")))
        assertEquals(CrewState.Idle, TaskRecord.crewState(task("""{"status":"active","activity":"idle"}"""), null))
        assertEquals(CrewState.Closed, TaskRecord.crewState(task("""{"status":"done","activity":"running"}"""), null))
    }

    @Test
    fun theTurnsLengthReadsInSecondsMinutesAndHours() {
        assertEquals("42s", TaskRecord.elapsed(context, 42_900.0))
        assertEquals("3m 05s", TaskRecord.elapsed(context, 185_000.0))
        assertEquals("1h 07m", TaskRecord.elapsed(context, 4_020_000.0))
    }

    @Test
    fun theTranscriptShowsEachKindOfLineInTheComputersOwnWords() {
        val lines = listOf(
            """{"id":"a","kind":"brief","at":1,"text":"Build the tab"}""",
            """{"id":"b","kind":"said","at":2,"text":"Reading the record"}""",
            """{"id":"c","kind":"tool","at":3,"name":"Read","target":"src/a.ts","reading":"Reads the file","result":{"ref":"r1","lines":40,"preview":"import x","error":false,"pictures":[]}}""",
            """{"id":"d","kind":"tool","at":4,"name":"Bash","target":"pnpm test","reading":"","result":null}""",
            """{"id":"e","kind":"sent","at":5,"from":"captain","text":"Use the smaller fix","queued":true}""",
            """{"id":"f","kind":"sent","at":6,"from":"firstmate","text":"Hold on","queued":false}""",
            """{"id":"g","kind":"stopped","at":7,"by":"captain"}""",
            """{"id":"h","kind":"thinking","at":8}""",
        ).map { JSONObject(it) }
        val rows = Transcript.rows(context, lines)
        assertEquals(listOf("a", "b", "c", "d", "e", "f", "g"), rows.map { it.id })
        assertEquals("The brief", rows[0].label)
        assertEquals(Fold("r1", 40), rows[2].fold)
        assertEquals("running…", rows[3].preview)
        assertEquals(true, rows[4].captain)
        assertEquals("queued", rows[4].note)
        assertEquals("First mate", rows[5].label)
        assertEquals("You stopped its turn.", rows[6].text)
    }

    // A steer reads Sending… until the transcript holds more of the captain's messages than it showed at the tap (docs/ios.md, "Changes show at the tap").
    private fun said(id: String, from: String) = JSONObject("""{"id":"$id","kind":"sent","at":1,"from":"$from","text":"Go"}""")

    @Test
    fun aSteerStaysSendingWhileTheTranscriptHoldsNoMoreOfTheCaptainsMessages() {
        val shown = listOf(said("a", "captain"), said("b", "firstmate"))
        val held = HeldSteer("Hold on", Transcript.captainSent(shown))
        assertEquals(1, held.seen)
        assertEquals(false, held.settled(shown))
        assertEquals(false, held.settled(shown + said("c", "firstmate")))
    }

    @Test
    fun aSteerIsSettledOnceTheTranscriptHoldsAnotherCaptainMessage() {
        val held = HeldSteer("Hold on", 1)
        assertEquals(true, held.settled(listOf(said("a", "captain"), said("c", "captain"))))
    }
}
