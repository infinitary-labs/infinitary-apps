package com.getinfinitary.android.ui

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/**
 * Task actions: what a task's sheet offers and what each button sends. The grouping is `nowGroupOf`
 * (src/shared/nowPanel.ts); the channels and their argument order are `inf:task:run`, `inf:task:interrupt` and
 * `inf:task:steer` in src/shared/channels/talk.ts.
 */
@RunWith(RobolectricTestRunner::class)
class TaskActionsTest {
    private fun task(json: String) = JSONObject(json)

    @Test
    fun aRunningTaskOffersStopAndSteer() {
        assertEquals(TaskControls(stop = true, steer = true), TaskControls.of(task("""{"status":"active","activity":"running","startedAt":1}""")))
        assertEquals(TaskControls(stop = true, steer = true), TaskControls.of(task("""{"status":"active","activity":"starting","startedAt":1}""")))
    }

    @Test
    fun aTurnTheComputerStillHoldsKeepsStopOffered() {
        val idle = task("""{"status":"active","activity":"idle","startedAt":1}""")
        assertEquals(TaskControls(stop = false, steer = true), TaskControls.of(idle))
        assertEquals(TaskControls(stop = true, steer = true), TaskControls.of(idle, JSONObject("""{"text":"","since":1764000000000}""")))
    }

    @Test
    fun aNeverStartedOrFinishedTaskOffersNeitherStopNorSteer() {
        assertEquals(TaskControls(stop = false, steer = false), TaskControls.of(task("""{"status":"open","startedAt":null}""")))
        assertEquals(TaskControls(stop = false, steer = false), TaskControls.of(task("""{"status":"done","startedAt":1}""")))
    }

    @Test
    fun eachButtonSendsItsOwnChannelWithTheTaskIdFirst() {
        val (startChannel, startArgs) = TaskCalls.start("task-7")
        assertEquals("inf:task:run", startChannel)
        assertEquals("""["task-7","start-task"]""", startArgs.toString())
        assertEquals("""["task-7","continue-task"]""", TaskCalls.run("task-7", "continue-task").second.toString())
        val (stopChannel, stopArgs) = TaskCalls.stop("task-7")
        assertEquals("inf:task:interrupt", stopChannel)
        assertEquals("""["task-7"]""", stopArgs.toString())
        val (steerChannel, steerArgs) = TaskCalls.steer("task-7", "Use the smaller fix")
        assertEquals("inf:task:steer", steerChannel)
        assertEquals("""["task-7","Use the smaller fix"]""", steerArgs.toString())
    }

    @Test
    fun groupsTasksAsTheNowPanelDoes() {
        assertEquals(TaskGroup.Working, TaskGroup.of(task("""{"status":"active"}""")))
        assertEquals(TaskGroup.Waiting, TaskGroup.of(task("""{"status":"active","waitingCardId":"c1"}""")))
        assertEquals(TaskGroup.Backlog, TaskGroup.of(task("""{"status":"active","backlogSince":1764000000000}""")))
        assertEquals(TaskGroup.Queued, TaskGroup.of(task("""{"status":"open","startPolicy":"when-ready"}""")))
        assertEquals(TaskGroup.Backlog, TaskGroup.of(task("""{"status":"open","startPolicy":"on-request"}""")))
        assertEquals(TaskGroup.Queued, TaskGroup.of(task("""{"status":"open","startAttempt":{"phase":"preparing"}}""")))
        assertEquals(TaskGroup.Landed, TaskGroup.of(task("""{"status":"done","kind":"work"}""")))
        assertNull(TaskGroup.of(task("""{"status":"done","kind":"answer"}""")))
        assertNull(TaskGroup.of(task("""{"status":"dropped"}""")))
    }
}
