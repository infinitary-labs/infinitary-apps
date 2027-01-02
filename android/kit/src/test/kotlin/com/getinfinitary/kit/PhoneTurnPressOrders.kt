package com.getinfinitary.kit

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive

/**
 * The first mate's side of the computer and the connection to it, as the bounded check of Try again and the interrupt
 * drives the real ledger. Three messages are set aside: the last turn holds the two newest, and only a page of the
 * conversation the oldest. No push tells of a Try again, so the phone reads after each answer and once by itself; what a
 * reading says is what the computer held as it served it, and readings land in the order asked. An interrupt's turn is
 * pushed as stopping, then as gone, and only then answered; it may also end by itself. A drop loses the answers and
 * readings under way and the presses not taken. The welcome after it replays the pushes that waited, and the phone then
 * reads again. The iPhone's `PhoneTurnPressOrders.swift` is the same.
 */
internal class PhoneTurnPressOrders(private val script: List<Move>) {
    enum class Move { Newest, Older, Past, Interrupt }
    sealed interface Step {
        data object Press : Step
        data object Take : Step
        data object Refuse : Step
        data object Over : Step
        data object Finish : Step
        data object Ask : Step
        data object Serve : Step
        data object Land : Step
        data class Answer(val id: Int) : Step
        data object Drop : Step
        data object Back : Step
    }
    enum class Heard { Accepted, Refused, Lost }
    private class Pressed(val id: Int, val move: Move) {
        var made = false
        var heard: Heard? = null
        var end: IntentEnd? = null
    }
    private enum class Turn { Running, Stopping, None }
    private data class Holding(val aside: Set<Move> = setOf(Move.Newest, Move.Older, Move.Past), val turn: Turn = Turn.Running)
    private class Reading(var holds: Holding?, var replayed: Boolean = false)

    private val ledger = PhoneIntentLedger()
    private val pressed = mutableListOf<Pressed>()
    private var home = Holding()
    private var seen = home
    private val readings = ArrayDeque<Reading>()
    private val going = ArrayDeque<Pressed>()
    private val answers = mutableListOf<Pair<Pressed, Boolean>>()
    private var linked = true
    private var dropped = false
    private var read = false
    private var welcome = 1
    private val interrupts get() = script[0] == Move.Interrupt

    // What the computer writes

    private fun ask(move: Move) = "ask-${move.name.lowercase()}"
    private fun round(move: Move, held: Holding, vararg more: Pair<String, JsonElement>): JsonElement = PhoneJson.obj(
        "you" to JsonPrimitive("Count the buoys"), "askId" to JsonPrimitive(ask(move)),
        "reply" to if (move in held.aside) PhoneJson.obj("text" to JsonPrimitive("Interrupted"), "interrupted" to JsonPrimitive(true)) else JsonNull,
        *more,
    )
    private fun turn(held: Holding) = round(Move.Newest, held, "previous" to round(Move.Older, held))
    private fun page(held: Holding) = listOf(PhoneConversationRound.read(
        round(Move.Past, held, "kind" to JsonPrimitive("message"), "id" to JsonPrimitive("a:1"), "at" to JsonPrimitive(1)),
    ))
    private fun running(held: Holding) =
        if (held.turn == Turn.None) null else PhoneFirstmateTurn("turn-1", offered = true, stopping = held.turn == Turn.Stopping)

    // The phone

    /** Whether the screen shows the message or the turn as if it had not been pressed. */
    private fun unpressed(move: Move): Boolean = when (move) {
        Move.Newest -> PhoneIntentFold.lastTurn(turn(seen), ledger.drawn)["reply"]["interrupted"].flag
        Move.Older -> PhoneIntentFold.lastTurn(turn(seen), ledger.drawn)["previous"]["reply"]["interrupted"].flag
        Move.Past -> PhoneIntentFold.rounds(page(seen), ledger.drawn).first().reply?.interrupted == true
        Move.Interrupt -> PhoneIntentFold.running(running(seen), ledger.drawn)?.stopping == false
    }

    private fun step(event: PhoneIntentLedger.Event) {
        for (ended in ledger.step(event)) pressed.firstOrNull { it.id == ended.intent.id }?.end = ended.end
    }

    private fun land(reading: Reading) {
        seen = reading.holds!!
        fun hear(snapshot: PhoneSnapshot) =
            step(PhoneIntentLedger.Event.Heard(snapshot, if (reading.replayed) PhoneIntentLedger.REPLAYED else welcome))
        if (interrupts) return hear(PhoneSnapshot.Running(running(seen)))
        hear(PhoneSnapshot.Turn(turn(seen)))
        if (Move.Past in script) hear(PhoneSnapshot.Page(page(seen)))
    }

    fun steps(): List<Step> {
        if (!linked) return listOf(Step.Back)
        val steps = mutableListOf<Step>()
        if (pressed.size < script.size && unpressed(script[pressed.size])) steps += Step.Press
        if (going.isNotEmpty()) { steps += Step.Take; steps += Step.Refuse }
        if (interrupts && home.turn == Turn.Running) steps += Step.Over
        if (home.turn == Turn.Stopping) steps += Step.Finish
        if (!interrupts && !read) steps += Step.Ask
        if (readings.any { it.holds == null }) steps += Step.Serve
        if (readings.firstOrNull()?.holds != null) steps += Step.Land
        answers.forEach { steps += Step.Answer(it.first.id) }
        if (!dropped && (going.isNotEmpty() || answers.isNotEmpty() || home.turn == Turn.Stopping)) steps += Step.Drop
        return steps
    }

    /** Takes one step, and answers what broke a rule on the way. */
    fun take(next: Step): String? {
        when (next) {
            Step.Press -> {
                val move = script[pressed.size]
                val kind = if (move == Move.Interrupt) PhoneIntent.Kind.InterruptTurn("turn-1") else PhoneIntent.Kind.TryAgain(ask(move))
                val press = Pressed(ledger.add(kind, 0), move)
                pressed += press; going += press
                if (unpressed(move)) return "$move was not drawn at the tap"
            }
            Step.Take -> {
                val press = going.removeFirst()
                press.made = true
                if (press.move == Move.Interrupt && home.turn == Turn.Running) {
                    home = home.copy(turn = Turn.Stopping)
                    readings += Reading(home)
                } else { home = home.copy(aside = home.aside - press.move); answers += press to true }
            }
            Step.Refuse -> answers += going.removeFirst() to false
            Step.Over, Step.Finish -> {
                home = home.copy(turn = Turn.None)
                readings += Reading(home)
                if (next == Step.Finish) pressed.first().takeIf { it.heard == null }?.let { answers += it to true }
            }
            Step.Ask -> { read = true; readings += Reading(null) }
            Step.Serve -> readings.first { it.holds == null }.holds = home
            Step.Land -> land(readings.removeFirst())
            is Step.Answer -> {
                val answer = answers.first { it.first.id == next.id }
                answers -= answer
                val (press, yes) = answer
                press.heard = if (yes) Heard.Accepted else Heard.Refused
                step(if (yes) PhoneIntentLedger.Event.Accepted(press.id, welcome) else PhoneIntentLedger.Event.Refused(press.id))
                if (yes && !interrupts) readings += Reading(null)
            }
            Step.Drop -> {
                linked = false; dropped = true
                if (!interrupts) readings.clear()
                answers.clear(); going.clear()
                pressed.filter { it.heard == null }.forEach { it.heard = Heard.Lost; step(PhoneIntentLedger.Event.Lost(it.id, welcome)) }
            }
            Step.Back -> {
                linked = true; welcome += 1
                readings.forEach { it.replayed = true }
                readings += Reading(home.takeIf { interrupts })
            }
        }
        return broken()
    }

    /** The rules that hold after every step. */
    private fun broken(): String? {
        for (press in pressed) {
            val unmade = press.end == IntentEnd.Refused || press.end == IntentEnd.Unconfirmed
            if (press.made && unmade) return "${press.move} was made, and ended ${press.end}"
            // A turn that ended by itself leaves nothing to take back.
            if (press.heard == Heard.Refused && press.end != IntentEnd.Refused && !(press.end == IntentEnd.Void && home.turn == Turn.None))
                return "${press.move} was refused, and ended ${press.end}"
            if (!unmade && unpressed(press.move)) return "${press.move} was taken back early"
        }
        return null
    }

    /** How the presses ended once everything has landed, and the rule that broke. */
    fun atRest(): Pair<List<String>, String?> = pressed.map { "${it.heard} ${it.end}" } to when {
        ledger.intents.isNotEmpty() -> "never ended: ${ledger.intents.map { it.kind }}"
        home.turn == Turn.None -> null
        else -> pressed.firstOrNull { it.heard == Heard.Lost && !it.made && it.end != IntentEnd.Unconfirmed }
            ?.let { "${it.move} was never made, and ended ${it.end}" }
    }

    companion object {
        fun everyOrder(script: List<Move>) =
            EveryOrder({ PhoneTurnPressOrders(script) }, PhoneTurnPressOrders::steps, PhoneTurnPressOrders::take, PhoneTurnPressOrders::atRest).run()
    }
}
