package com.getinfinitary.kit

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestCoroutineScheduler
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * `answers-between-parts`: the answer to a press goes ahead of a card list still on its way, which may take minutes on a
 * slow link. The rules, for a choice pressed on a card:
 *
 * 1. Once the computer took it, the card stays away until every list its answer went ahead of has landed, however long
 *    that takes: a list a newer one replaced, a drop, a replay and a reload included.
 * 2. Every press ends, and a card the computer's lists still hold then comes back.
 * 3. What waits for those lists to land (`passedLanded`) returns as they have, never before.
 *
 * The iPhone's `PhonePassedTests` holds the first two on its own ledger.
 */
class PhonePassedTest {
    @Before fun words() = EnglishWords.use()

    /**
     * Bounded check, on the real session over a stand-in computer and virtual time: every order of one press, one other
     * card list, two 15-second waits and one drop, whose next connection replays or reads everything again.
     */
    @Test fun aPressedCardStaysAwayUntilTheListsItsAnswerPassedHaveLanded() {
        for (shows in listOf(true, false)) {
            val found = EveryOrder({ PhonePassedOrders(shows) }, PhonePassedOrders::steps, PhonePassedOrders::take, PhonePassedOrders::atRest).run()
            assertNull("The lists ${if (shows) "drop" else "keep"} the card", found.broken)
            assertEquals(setOf("accepted, ahead", "accepted, in order", "lost, made", "lost, never made"), found.ends)
        }
    }
}

/**
 * The computer, the link and the phone's real session. The link delivers in order; only the answer to the press passes.
 * Where [shows] is false, the computer's lists go on holding the card it took the press on.
 */
@OptIn(ExperimentalCoroutinesApi::class)
internal class PhonePassedOrders(private val shows: Boolean) {
    enum class Step { List, Press, Take, Replace, Land, Answer, Wait, Drop, Replay, Reload }
    /** A push, or the card list a reload or a lost answer has the phone read. */
    private class OnItsWay(val seq: Int?, val holds: Boolean) { var by: Int? = null }

    private val time = TestCoroutineScheduler()
    private val scope = CoroutineScope(StandardTestDispatcher(time) + Job())
    private val dials = mutableListOf<StandInComputer>()
    private val session = PhoneSession(
        mac = JoinedMac(listOf("192.168.1.20:47623"), "a".repeat(43), "phone-1", "Studio"),
        dialer = { dials.removeFirstOrNull() ?: throw PhoneSocketEnded(null) },
        scope = scope, appVersion = "1.0.0", now = { time.currentTime }, wall = { time.currentTime }, random = { 1.0 },
        decoding = StandardTestDispatcher(time),
    )
    private var computer = dial()
    private var seq = 0
    private val link = mutableListOf<OnItsWay>()
    private var listed = false
    private var request: Int? = null
    private var taken = false
    private var answer: Int? = null
    private var heard: String? = null
    private var after = 0
    private var waits = 0
    private var dropped = false
    private var linked = true
    private var landed: Job? = null

    init {
        session.start(); time.runCurrent()
        computer.welcome(0, "reload"); time.runCurrent()
        computer.answer(); time.runCurrent()
        check(session.reach.value == PhoneReach.InReach)
    }

    private fun dial() = StandInComputer().also { dials += it }
    private val away: Boolean get() = session.cards.value.none { it.id == "c-chart" }
    private val list: JsonArray get() = JsonArray(StandInComputer.home.list.filter { !(taken && shows) || it["id"].text != "c-chart" })
    private fun push() { seq += 1; link += OnItsWay(seq, holds = !(taken && shows)) }

    fun steps(): List<Step> {
        if (!linked) return listOf(Step.Replay, Step.Reload)
        return buildList {
            if (!listed) add(Step.List)
            if (request == null && session.contact == PhoneReach.InReach) add(Step.Press)
            if (request != null && !taken && heard == null) add(Step.Take)
            if (link.count { it.seq != null && it.by == null } > 1) add(Step.Replace)
            if (link.isNotEmpty()) add(Step.Land)
            if (answer != null) add(Step.Answer)
            if (heard == "accepted" && waits < 2) add(Step.Wait)
            if (!dropped && request != null) add(Step.Drop)
        }.filterNot { it == Step.Drop && link.isEmpty() && heard != null }
    }

    fun take(step: Step): String? {
        when (step) {
            Step.List -> { listed = true; push() }
            Step.Press -> {
                scope.launch {
                    // A drop before the answer leaves the press lost, which is one of the ends checked.
                    try {
                        session.change(PhoneIntent.Kind.Choose("c-chart", "life-chart-1", "offer-chart-1"), PhoneCardRequest.`act`,
                            listOf(JsonPrimitive("c-chart"), JsonPrimitive("approve")))
                    } catch (_: PhoneError) {}
                }
                time.runCurrent()
                request = computer.invokes.last { it["channel"].text == PhoneCardRequest.`act`.raw }["id"].whole
                if (!away) return "The card did not leave at the tap"
            }
            Step.Take -> { taken = true; push(); answer = request }
            Step.Replace -> link.filter { it.seq != null }.let { pushes -> for (old in pushes.dropLast(1)) old.by = old.by ?: pushes.last().seq }
            Step.Land -> land(link.removeAt(0))
            Step.Answer -> {
                // Ahead of every push still on its way, the newest of which it names.
                after = link.mapNotNull { it.seq }.maxOrNull() ?: 0
                val fields = mapOf("t" to "result", "id" to answer, "ok" to true, "value" to mapOf("ok" to true)) +
                    if (after > 0) mapOf("after" to after) else emptyMap()
                computer.inbox.trySend("\n" + PhoneJson.write(StandInComputer.json(fields)))
                answer = null; heard = "accepted"
                time.runCurrent()
                landed = scope.launch { session.passedLanded() }
            }
            Step.Wait -> { waits += 1; pass() }
            Step.Drop -> {
                dropped = true; linked = false; answer = null
                if (heard == null) heard = "lost"
                val next = dial()
                computer.cancel(1001); computer = next
                time.advanceTimeBy(PhoneSession.PATIENCE_MS + 1)
            }
            Step.Replay, Step.Reload -> {
                linked = true
                if (step == Step.Reload) link.clear()
                computer.welcome(seq, if (step == Step.Reload) "reload" else "replay")
                time.runCurrent()
                if (computer.invokes.any { it["channel"].text == PhoneContract.cards }) link += OnItsWay(null, holds = !(taken && shows))
            }
        }
        time.runCurrent()
        return broken()
    }

    private fun land(next: OnItsWay) {
        next.by?.let { if (next.seq!! <= after) after = maxOf(after, it) }
        val cards = JsonArray(StandInComputer.home.list.filter { next.holds || it["id"].text != "c-chart" })
        when {
            next.seq == null -> computer.answer(cards)
            next.by != null -> computer.frame("t" to "push", "seq" to next.seq, "channel" to "inf:replaced", "payload" to null, "by" to next.by)
            else -> computer.frame("t" to "push", "seq" to next.seq, "channel" to "inf:cards", "payload" to cards)
        }
    }

    /** 15 seconds, in which the computer is heard, as its parts of a long list are. */
    private fun pass() = repeat(3) {
        computer.inbox.trySend("\n" + """{"t":"live","channel":"inf:tests:heard"}""")
        time.runCurrent()
        time.advanceTimeBy(PhoneSessionTapChanges.ACCEPTED_WAIT_MS / 3 + 1)
        time.runCurrent()
    }

    /** Every list the answer went ahead of, or the one that carries what it did, has landed; what is read later is not one. */
    private var arrived = false
    private val behind: Boolean get() = heard == "accepted" && !arrived

    private fun broken(): String? {
        if (heard == "accepted" && link.none { it.seq == null || it.seq <= after }) arrived = true
        if (taken && (shows || behind) && !away) return "The card came back"
        if (landed?.isCompleted == behind) return if (behind) "Said landed while a list is on its way" else "Never said landed"
        return null
    }

    fun atRest(): Pair<List<String>, String?> {
        if (linked) { pass(); pass() }
        val wrong = broken() ?: when {
            session.intents.value.isNotEmpty() -> "The press never ended"
            away != (taken && shows) -> "The card is ${if (away) "away" else "up"} at the end"
            else -> null
        }
        scope.cancel()
        val how = when {
            heard == "accepted" -> if (after > 0) "accepted, ahead" else "accepted, in order"
            else -> if (taken) "lost, made" else "lost, never made"
        }
        return listOf(how) to wrong
    }
}
