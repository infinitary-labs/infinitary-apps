package com.getinfinitary.kit

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestCoroutineScheduler
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.roundToInt

/**
 * Outside request #3449, the iPhone's `PhoneDictationTests`: answers spoken on a phone lost words and said things twice.
 * Each piece of a recording gives its words once and in order, and Send waits for them all (docs/android/dictation.md).
 */
class PhoneDictationTest {
    @Before fun words() = EnglishWords.use()

    private class Sound : PhoneCallAudio {
        var allows = true
        var opens = true
        var stops = 0
        var hear: ((FloatArray) -> Unit)? = null
        var lost: (() -> Unit)? = null
        override val speaking = false
        override val level = 0.0
        override suspend fun allowed() = allows
        override suspend fun start(hear: (FloatArray) -> Unit, lost: () -> Unit, played: (PhoneCallOutput) -> Unit) {
            if (!opens) throw IllegalStateException("the microphone stays shut")
            this.hear = hear; this.lost = lost
        }
        override fun play(pcm: ByteArray, reply: String?) {}
        override fun played(reply: String): PhoneCallPlayed? = null
        override fun cut() {}
        override fun stop() { stops += 1 }
    }

    private class Asked(val pcm: ByteArray) { val answer = CompletableDeferred<PhoneDictationAnswer>() }

    /** The computer: it holds each piece until the test answers it. */
    private class Home : PhoneDictationLink {
        override var takesSpeech = true
        var starts = 0
        val asked = ArrayDeque<Asked>()
        val kept = mutableMapOf<PhoneSpokenField, String>()
        override suspend fun startDictation() { starts += 1 }
        override suspend fun writeSpeech(pcm: ByteArray) = Asked(pcm).also(asked::add).answer.await()
        override fun spokenPlace(field: PhoneSpokenField) =
            if (field in kept) PhoneDictation.Place({ kept.getValue(field) }, { kept[field] = it }) else null
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    private class Bench(val field: PhoneSpokenField = PhoneSpokenField.Message) {
        private val scheduler = TestCoroutineScheduler()
        private val scope = CoroutineScope(StandardTestDispatcher(scheduler) + SupervisorJob())
        val home = Home()
        val sound = Sound()
        var text = ""
        val sent = mutableListOf<String>()
        private val resting = mutableListOf<CompletableDeferred<Unit>>()
        // Four samples are a piece, and no stretch is a pause.
        val dictation = PhoneDictation(scope, home, again = { CompletableDeferred<Unit>().also(resting::add).await() }, cutter = { PhoneRecordingPieces(4, 4) })
        val place = PhoneDictation.Place({ text }, { text = it }, { sent += text; text = "" })
        /** The view that keeps the field is there; it leaves with the field's text kept. */
        var here = false; private set
        fun come() { here = true; dictation.opens(field, place); settle() }
        fun leave() { here = false; dictation.closes(field, place); settle() }
        init {
            come()
            dictation.heard(PhoneDictationView(offered = true, modelReady = true))
        }
        fun settle() = scheduler.runCurrent()
        fun listen(caret: Int? = null) { dictation.start(field, caret, sound); settle() }
        fun speak(piece: Int, samples: Int = 4) { sound.hear?.invoke(FloatArray(samples) { (piece + 1) / 16f }); settle() }
        fun answer(with: PhoneDictationAnswer? = null) {
            val one = home.asked.removeFirst()
            one.answer.complete(with ?: PhoneDictationAnswer.Words("word${piece(one.pcm)}"))
            settle()
        }
        fun lose() { home.asked.toList().also { home.asked.clear() }.forEach { it.answer.completeExceptionally(PhoneError.Unavailable) }; settle() }
        fun rest() { resting.toList().also { resting.clear() }.forEach { it.complete(Unit) }; settle() }
        val rests get() = resting.size
        fun end() = scope.cancel()
        companion object {
            fun piece(pcm: ByteArray) = (ByteBuffer.wrap(pcm).order(ByteOrder.LITTLE_ENDIAN).short / 32768.0 * 16).roundToInt() - 1
        }
    }

    private enum class Event { Speak, Check, Send, Write, Fail, Drop, Hang, Back, Rest, Off, On, TryAgain, Leave, Come }
    private data class Budget(val pieces: Int = 3, val drops: Int = 1, val hangs: Int = 1, val fails: Int = 2, val offs: Int = 1, val leaves: Int = 1)
    private class Reached(val state: String, val can: List<Event>, val done: Boolean)

    /** Plays `trace` from the start and says the state it reaches and what can happen there. */
    private fun play(trace: List<Event>): Reached {
        var left = Budget(); var spoken = 0; var pressed = false; var refusedSincePress = false
        val bench = Bench(); val dictation = bench.dictation; val home = bench.home
        bench.listen()
        for (event in trace) {
            when (event) {
                Event.Speak -> { bench.speak(spoken); spoken += 1 }
                Event.Check -> dictation.finish()
                Event.Send -> { pressed = true; dictation.finish(sending = true) }
                Event.Write -> bench.answer()
                Event.Fail -> { left = left.copy(fails = left.fails - 1); bench.answer(PhoneDictationAnswer.Refused(PhoneDictationAnswer.Failure.Failed)) }
                // The connection goes with the piece's answer; the computer may have written it all the same.
                Event.Drop -> { left = left.copy(drops = left.drops - 1); home.takesSpeech = false; bench.lose() }
                Event.Hang -> { left = left.copy(hangs = left.hangs - 1); bench.lose() }
                Event.Back -> { home.takesSpeech = true; dictation.reached() }
                Event.Rest -> bench.rest()
                Event.Off -> {
                    left = left.copy(offs = left.offs - 1); dictation.heard(PhoneDictationView())
                    bench.settle()
                    if (home.asked.isNotEmpty()) bench.answer(PhoneDictationAnswer.Refused(PhoneDictationAnswer.Failure.Off))
                }
                Event.On -> dictation.heard(PhoneDictationView(offered = true, modelReady = true))
                Event.TryAgain -> dictation.tryAgain(bench.field)
                // A press of Send whose words had not all come goes with the view.
                Event.Leave -> { left = left.copy(leaves = left.leaves - 1); bench.leave(); if (bench.sent.isEmpty()) pressed = false }
                Event.Come -> bench.come()
            }
            bench.settle()
            if (pressed && dictation.shown.value.refusal(bench.field) != null) refusedSincePress = true
        }
        val after = "after $trace"
        val shown = dictation.shown.value
        val words = (bench.sent.joinToString("") + bench.text).split(" ").filter { it.isNotEmpty() }
        assertEquals(after, (0 until spoken).take(words.size).map { "word$it" }, words)
        val missing = spoken - words.size
        assertEquals(after, missing > 0 || shown.listening != null, shown.waits(bench.field))
        // A send takes every spoken word, and a press that nothing refused goes once they are in.
        assertTrue(after, bench.sent.size <= 1 && (bench.sent.isEmpty() || missing == 0))
        if (pressed && missing == 0 && !refusedSincePress) assertEquals(after, 1, bench.sent.size)

        val can = buildList {
            if (home.asked.isNotEmpty()) add(Event.Write)
            if (!home.takesSpeech) add(Event.Back)
            if (bench.rests > 0) add(Event.Rest)
            if (!shown.view.offered) add(Event.On)
            if (shown.refusal(bench.field) != null) add(Event.TryAgain)
            if (!bench.here) add(Event.Come)
            assertTrue("a piece nobody sends again $after", missing == 0 || isNotEmpty())
            if (shown.listening != null) { if (spoken < left.pieces) add(Event.Speak); add(Event.Check); add(Event.Send) }
            if (left.fails > 0 && home.asked.isNotEmpty()) add(Event.Fail)
            if (left.drops > 0 && home.takesSpeech) add(Event.Drop)
            if (left.hangs > 0 && home.asked.isNotEmpty()) add(Event.Hang)
            if (left.offs > 0 && shown.view.offered) add(Event.Off)
            if (left.leaves > 0) add(Event.Leave)
        }
        val state = "$left ${bench.here} $spoken $pressed $refusedSincePress ${bench.text}|${bench.sent}|${home.takesSpeech} ${bench.rests} " +
            "${home.asked.map { Bench.piece(it.pcm) }} ${shown.view.offered} ${shown.listening != null} ${dictation.sends != null} " +
            "${dictation.pieces.kept.map { "${it.number}${it.refused}${it.tried}" }}"
        bench.end()
        return Reached(state, can, missing == 0 && shown.listening == null)
    }

    /**
     * Every order of events up to the budget runs on the phone's real class; an order that reaches a state already tried
     * goes no further. The microphone and the computer are models.
     */
    @Test fun everyPieceGivesItsWordsOnceAndInOrderAndSendWaitsForThem() {
        val seen = mutableSetOf<String>(); val left = ArrayDeque(listOf(emptyList<Event>())); var ends = 0
        while (left.isNotEmpty()) {
            val trace = left.removeFirst()
            val reached = play(trace)
            if (!seen.add(reached.state)) continue
            // Nothing is left to say or send, so no later event changes the words.
            if (reached.done) { ends += 1; continue }
            reached.can.forEach { left += trace + it }
        }
        println("dictation orders: ${seen.size} states, $ends finished")
        assertTrue(seen.size > 1000 && ends > 100)
    }

    @Test fun wordsGoInAtTheCursorWithTheComputersSpacing() {
        data class Case(val text: String, val caret: Int, val spoken: String, val now: String, val next: Int)
        for ((text, caret, spoken, now, next) in listOf(
            Case("", 0, " Yes. ", "Yes. ", 5), Case("Ship it.", 8, "Then rest", "Ship it. Then rest ", 19),
            Case("Ship now", 4, "it", "Ship it now", 7), Case("(", 1, "maybe", "(maybe ", 7), Case("Ship, now", 4, "it", "Ship it, now", 7),
            Case("Ship", 4, " ", "Ship", 4), Case("👍🏽ok", 1, "a", "a 👍🏽ok", 2),
        )) assertEquals("$text + $spoken", PhoneSpokenWords.Put(now, next), PhoneSpokenWords.put(spoken, text, caret))
        assertEquals(11, PhoneSpokenWords.moved(4, "Ship now", "Please Ship now"))
        assertEquals(4, PhoneSpokenWords.moved(4, "Ship now", "Ship right now"))
    }

    /** Words land where the cursor stood, each piece after the one before, while the person types elsewhere. */
    @Test fun laterPiecesFollowTheCursor() {
        val bench = Bench()
        bench.text = "Ship on Friday"
        bench.listen(caret = 4)
        bench.speak(0); bench.answer()
        assertEquals("Ship word0 on Friday", bench.text)
        bench.text = "Yes. " + bench.text
        bench.speak(1); bench.answer()
        assertEquals("Yes. Ship word0 word1 on Friday", bench.text)
    }

    @Test fun everyEndingButTheCrossKeepsWhatWasHeard() {
        val reply = PhoneSpokenField.Reply("a")
        for (end in listOf<(Bench) -> Unit>({ it.dictation.shows("b") }, { it.sound.lost?.invoke() }, { it.dictation.finish() }, { it.dictation.heard(PhoneDictationView()) })) {
            val bench = Bench(reply)
            bench.listen()
            bench.dictation.shows("a")
            bench.speak(0, samples = 2)
            end(bench); bench.settle()
            val shown = bench.dictation.shown.value
            assertTrue(shown.listening == null && bench.sound.stops == 1 && shown.waits("a") && !shown.waits("b"))
            bench.speak(1); bench.answer()
            assertTrue(bench.text == "word0 " && bench.sent.isEmpty() && !bench.dictation.shown.value.waits(reply))
        }
        val bench = Bench()
        bench.listen()
        bench.speak(0); bench.answer()
        bench.speak(1, samples = 2)
        bench.dictation.cancel(); bench.settle()
        assertTrue(bench.text == "word0 " && !bench.dictation.shown.value.waits(PhoneSpokenField.Message) && bench.home.asked.isEmpty())
    }

    /**
     * A card that left the screen takes its words in the draft the session keeps. The message box takes its own at its
     * cursor once it is back, and those of a field that is gone after what it holds.
     */
    @Test fun wordsOutliveTheirFieldsView() {
        val reply = PhoneSpokenField.Reply("a")
        for ((field, kept) in listOf(reply to true, reply to false, PhoneSpokenField.Message to false)) {
            val bench = Bench(field)
            val own = field == PhoneSpokenField.Message
            var box = "Hello"
            if (!own) bench.dictation.opens(PhoneSpokenField.Message, PhoneDictation.Place({ box }, { box = it }))
            if (kept) bench.home.kept[field] = "Yes."
            bench.text = "Ship on Friday"
            bench.listen(caret = if (kept) null else 4)
            bench.speak(0)
            bench.speak(1, samples = 2)
            bench.leave()
            assertEquals(null, bench.dictation.shown.value.listening)
            assertEquals(if (kept || own) emptyList() else listOf(field), bench.dictation.adrift())
            bench.answer(); bench.answer()
            assertEquals(if (kept) "Yes. word0 word1 " else null, bench.home.kept[field])
            assertEquals(if (kept || own) "Hello" else "Hello\n\nword0 word1 ", box)
            assertTrue(bench.text == "Ship on Friday" && bench.dictation.shown.value.waits(field) == own)
            bench.come()
            assertEquals(if (own) "Ship word0 word1 on Friday" else "Ship on Friday", bench.text)
            assertTrue(!bench.dictation.shown.value.waits(field))
        }
    }

    /** Home, its message box alone or the panel goes out of sight: a field there ends and keeps its words, and others go on. */
    @Test fun aFieldOutOfSightStopsListening() {
        // Which of Home, its box and the panel going out of sight ends each.
        for ((field, by) in listOf(PhoneSpokenField.Reply("a") to setOf(0), PhoneSpokenField.Message to setOf(0, 1), PhoneSpokenField.Steer("t") to setOf(2)))
            for (hides in 0..2) {
                val ends = hides in by
                val bench = Bench(field)
                bench.listen()
                bench.speak(0, samples = 2)
                bench.dictation.hides(home = false, box = false, panel = false)
                assertEquals(field, bench.dictation.shown.value.listening)
                bench.dictation.hides(home = hides == 0, box = hides == 1, panel = hides == 2); bench.settle()
                assertEquals("$field $hides", ends, bench.dictation.shown.value.listening == null)
                assertEquals("$field $hides", ends, bench.home.asked.isNotEmpty())
            }
    }

    @Test fun aMicrophoneThatStaysShutSaysWhyAndGivesItBack() {
        for ((allows, opens, notice) in listOf(Triple(false, true, PhoneDictation.Notice.MicrophoneOff), Triple(true, false, PhoneDictation.Notice.NotOpened))) {
            val bench = Bench()
            bench.sound.allows = allows; bench.sound.opens = opens
            val owned = mutableListOf<Boolean>()
            bench.dictation.owns = { owned += it }
            bench.listen()
            val shown = bench.dictation.shown.value
            assertTrue(shown.listening == null && shown.notices == mapOf(PhoneSpokenField.Message to notice) && owned == listOf(true, false))
            assertEquals(if (allows) 1 else 0, bench.home.starts)
        }
    }

    @Test fun aPieceEndsAtAPauseFromTwentySecondsAndAtThirtyWithoutOne() {
        val speech = FloatArray(1600) { 0.25f }; val pause = FloatArray(1600) { 0.002f }
        fun tenths(at: (Int) -> FloatArray): Int = PhoneRecordingPieces().let { pieces ->
            (0 until 400).first { pieces.hear(at(it)) == PhoneRecordingPieces.Verdict.Piece } + 1
        }
        assertEquals(300, tenths { speech })
        // Breaths of 0.3 seconds at 15 and 22 seconds: only the second is far enough in.
        assertEquals(222, tenths { if (it in 150..152 || it in 220..222) pause else speech })
    }
}
