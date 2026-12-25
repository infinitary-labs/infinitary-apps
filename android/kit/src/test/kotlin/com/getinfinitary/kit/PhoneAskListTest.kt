package com.getinfinitary.kit

import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * INF-16976's approved plan, part 2: the Tasks tab's Your asks draws "part 1's rows from the same read", and "the project
 * filter, tag row and search narrow it as they narrow Tasks", search "also matching the words". These replay the Mac
 * board's own reading of one answer (`boardAsksOf`), which scripts/generate-phone-scene.ts records. The iPhone's
 * `PhoneAskListTests`, on the same recording.
 */
class PhoneAskListTest {
    @Before fun words() = EnglishWords.use()

    @Test fun yourAsksReadsAsTheMacsBoard() {
        val fixture = iosFixture("PhoneAskList.generated.json")
        val asks = PhoneTaskAsks.read(fixture["asks"]!!)
        val board = PhoneBoard.read(fixture["board"]!!)
        val readings = fixture["readings"].list
        assertEquals(10, readings.size)
        for (reading in readings) {
            val name = reading["name"].text
            val rows = reading["rows"].list
            val list = PhoneAskList(asks, board, reading["query"].text!!, reading["tag"].text, reading["project"].text,
                reading["open"].list.map { it.text!! }.toSet(), fixture["now"].numeric!!)
            assertEquals("$name: the asks that show, newest first", rows.map { it["id"].text }, list.rows.map { it.id })
            for ((row, want) in list.rows.zip(rows)) {
                val ask = "$name ${row.id}"
                assertEquals("$ask: its words", want["words"].text, row.words)
                assertEquals("$ask: its done count", listOf(want["done"].whole, want["total"].whole), listOf(row.done, row.total))
                fun line(line: PhoneAskList.TaskLine) = listOf(line.task.key, line.status.mark, line.note, line.folded)
                val fold = row.fold?.let { listOf(listOf(it.count, it.open, it.keys)) }.orEmpty()
                val expected = want["lines"].list.map { line ->
                    if (line["fold"] != null) listOf(line["fold"].whole, line["open"].bool, line["keys"].text)
                    else listOf(line["key"].text, line["mark"].text, line["note"].text, line["folded"].bool)
                }
                assertEquals("$ask: its lines", expected, row.own.map(::line) + fold + row.folded.map(::line))
            }
        }
    }

    private fun TestScope.session(computer: StandInComputer) = PhoneSession(
        mac = JoinedMac(listOf("192.168.1.20:47623"), "a".repeat(43), "phone-1", "Studio"),
        dialer = { computer },
        scope = backgroundScope,
        appVersion = "1.0.0",
        now = { testScheduler.currentTime },
        wall = { testScheduler.currentTime },
        random = { 1.0 },
        decoding = StandardTestDispatcher(testScheduler),
    )

    private fun asked(computer: StandInComputer) = computer.invokes.count { it["channel"].text == PhoneRequest.`asks`.raw }

    /** The plan: "drawn from the same home read"; a release fact moves with no board push, so the computer says so. */
    @Test fun yourAsksIsReadAgainWhenTheComputerSaysItMoved() = runTest {
        val computer = StandInComputer(mapOf(PhoneRequest.`asks`.raw to iosFixture("PhoneAskList.generated.json")["asks"]!!))
        val session = session(computer)
        session.start(); runCurrent()
        computer.welcome(seq = 0, catchUp = "reload", changes = listOf(PhoneContract.taskAsksRead)); runCurrent()
        computer.answer(); runCurrent()
        assertTrue(session.homeListsAsks.value)
        backgroundScope.launch { session.followAsks() }
        runCurrent(); computer.answer(); runCurrent()
        assertEquals(listOf("ask-hours", "ask-map", "ask-rows", "ask-secrets"), session.taskAsks.value?.asks?.map { it.id }?.sorted())
        advanceTimeBy(10_000); runCurrent()
        assertEquals("Nothing moved, so nothing is asked again", 1, asked(computer))

        computer.frame("t" to "push", "seq" to 1, "channel" to "inf:event", "payload" to mapOf("type" to "task_asks")); runCurrent()
        advanceTimeBy(2_000); runCurrent()
        assertEquals("The computer said its answer changed", 2, asked(computer))
    }

    /** The plan: "A home without the read shows no switch", and is never asked for what it lacks. */
    @Test fun aComputerWithoutTheReadOffersNoSwitchAndIsNotAsked() = runTest {
        val computer = StandInComputer()
        val session = session(computer)
        session.start(); runCurrent()
        computer.welcome(seq = 0, catchUp = "reload"); runCurrent()
        computer.answer(); runCurrent()
        backgroundScope.launch { session.followAsks() }
        advanceTimeBy(5_000); runCurrent()
        assertEquals(PhoneReach.InReach, session.reach.value)
        assertFalse(session.homeListsAsks.value)
        assertEquals(0, asked(computer))
    }
}
