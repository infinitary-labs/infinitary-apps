package com.getinfinitary.app.journeys

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import androidx.test.uiautomator.Direction
import com.getinfinitary.app.PhoneCallSound
import com.getinfinitary.app.phoneCallSound
import com.getinfinitary.kit.PhoneCallAudio
import com.getinfinitary.kit.PhoneCallOutput
import org.junit.After
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The `dictation` part (scripts/android-test-plan.ts), what the iPhone's `testSpeakAnAnswer` checks for outside request
 * #3449, from people who answer cards by voice: "Starting to scroll the card closes the keyboard", so the keyboard's
 * dictation stops. They go on speaking while they read and move around the card, and end with words they can edit or send.
 *
 * Data: the test home with a long card, a card beside it and a task, and a stand-in for its speech helper that
 * writes the words this journey sets (tests/helpers/phoneDictation.ts). The speech is the call part's steady tone in place
 * of the microphone; this shows what the phone keeps, sends and draws, never how well speech is understood.
 * Completion: no microphone shows while the computer cannot write speech; the row stays while the card scrolls and turns
 * over, past the first piece; the words land in the field and go nowhere by themselves; speech a lost connection cut off
 * arrives once, and Send waits for it; another card and leaving the app end the listening and keep the words; the reply, a
 * note, the message box and a task's box each take speech; and it and a call never show together.
 */
@RunWith(AndroidJUnit4::class)
class DictationJourney : TalkJourney() {
    @After fun ownSoundAgain() { phoneCallSound = ::PhoneCallSound }

    @Test fun speaksAnAnswer() {
        phoneCallSound = { _, _ -> Heard(Tone { true }) }
        launchJoined()
        val cards = home("dictation-cards")
        val title = cards.getString("title")
        requireVisible(By.res("card-pager"), "the pager under two cards", REACH_MS)
        showCard(title)
        waitForShownBodyRevealed()
        reveal(REPLY, "the card's reply")
        requireAbsent(MICROPHONE, "A computer that cannot write speech offers no microphone")
        home("dictation-ready")
        reveal(REPLYS, "the microphone in the empty reply")
        appearances("dictation-offered", REPLYS, "the microphone")

        // Typed words come first, and the spoken ones go in where the cursor was left.
        reveal(REPLY, "the card's reply")
        tap(REPLY)
        requireThat(CardNodes.waitUntil(WAIT_MS) { imeUp() }, "The keyboard never came up for the reply")
        requireThat(waitForGone(MICROPHONE), "The keyboard has its own microphone")
        type(REPLY, "Yes.")
        // A flick that a busy emulator starts past the long-press time is no flick, so a reader's second one follows.
        repeat(3) {
            val at = cardScroller()!!.visibleBounds
            if (imeUp()) device.swipe(at.centerX(), at.top + at.height() * 45 / 100, at.centerX(), at.top + at.height() * 15 / 100, 20)
            CardNodes.waitUntil(3_000) { !imeUp() }
        }
        requireThat(CardNodes.waitUntil(WAIT_MS) { !imeUp() }, "Scrolling still closes the keyboard")

        speakWhileReading()
        speechOutlivesTheConnection()
        endingsKeepTheWords(title, cards.getString("other"))
        speakIntoANote(cards.getString("part"))
        callAndMicrophoneTakeTurns()
        speakOnHome()
        speakToATask(cards.getString("task"))

        home("dictation-off")
        requireThat(waitForGone(MICROPHONE), "Dictation switched off on the computer takes the microphone away")
        requireThat(heard().getInt("warmed") > 0, "Opening the microphone got the speech model ready")
    }

    private fun heard() = home("dictation-state", method = "GET")
    /** The words the computer writes for what is spoken from here on. */
    private fun says(words: String) { home("dictation-says", body = words) }
    private fun listen(microphone: BySelector = MICROPHONE) {
        tap(microphone)
        requireVisible(ROW, "the listening row")
    }
    private fun holds(field: BySelector, words: String, why: String, timeout: Long = 20_000) =
        requireSoon("$why: ${wordsIn(device.findObject(field))}", timeout) { wordsIn(device.findObject(field)).trim() == words }

    /** Reads down the card with the finger above the listening row, which floats over the card's foot and takes its own touches. */
    private fun readDownTo(target: BySelector, why: String) {
        val card = cardScroller()!!.visibleBounds
        repeat(15) {
            val row = device.findObject(ROW)?.visibleBounds?.top ?: card.bottom
            if (device.findObject(target)?.visibleBounds?.let { it.height() > 0 && it.centerY() in card.top until row } == true) return
            device.swipe(card.centerX(), card.top + card.height() * 60 / 100, card.centerX(), card.top + card.height() * 25 / 100, 20)
            CardNodes.awaitSettled()
        }
        requireVisible(target, why, 1_000)
    }

    /** The report itself: reading and moving around the card while speaking, for longer than one piece of sound. */
    private fun speakWhileReading() {
        reveal(REPLYS, "the microphone beside the typed words")
        says("Take the evening tide,")
        listen(REPLYS)
        requireAbsent(By.res("call-start"), "Call goes while the phone listens")
        picture("dictation-listening")
        repeat(2) { cardScroller()!!.scroll(Direction.UP, 0.8f) }
        requireVisible(CHECK, "the check at the card's top")
        picture("dictation-scrolled-to-the-top")
        readDownTo(By.res("thread-cue"), "the card's thread")
        requireVisible(CHECK, "the check after a scroll back")
        tap(By.res("thread-cue"))
        val back = requireVisible(By.res("card-back"), "the card's other side").visibleBounds
        requireVisible(CHECK, "the check on the card's other side")
        picture("dictation-card-turned-over")
        // A small phone keeps the back's head above the card's top edge; a drag down the margin brings it in.
        if (waitFor(By.res("thread-return"), 2_000) == null) device.swipe(back.left + 6, back.centerY(), back.left + 6, back.bottom - 4, 40)
        tap(By.res("thread-return"))
        requireThat(waitForGone(By.res("thread-return")), "The card never turned back")
        // A piece with no pause ends after 30 seconds, and the phone goes on listening.
        val first = CardNodes.observe(40_000, { heard().getInt("pieces") }, 1_000) { it == 1 }
        requireThat(first == 1, "The first piece never went while the phone listens: $first")
        requireVisible(CHECK, "the check after the first piece")
        says("and book the crane.")
        tap(CHECK)
        requireThat(waitForGone(ROW), "The row never left")
        reveal(REPLY, "the card's reply")
        holds(REPLY, "Yes. Take the evening tide, and book the crane.", "Both pieces land once, in order")
        reveal(REPLYS, "the microphone before Send")
        waitUntilEnabled(SEND, "Send, with nothing sent yet")
        appearances("dictation-words-to-send", SEND, "Send")
    }

    /** "The phone keeps each piece of sound until the computer's words for it arrive, and Send waits for them." */
    private fun speechOutlivesTheConnection() {
        says("Tell the pilot.")
        home("dictation-hold")
        reveal(REPLYS, "the reply's microphone")
        listen(REPLYS)
        tap(CHECK)
        val line = By.res("dictation-progress")
        reveal(line, "the line that words are on their way")
        requireSoon("Send waits for the spoken words") { device.findObject(SEND)?.let { !control(it).isEnabled } == true }
        picture("dictation-send-waits")
        CardNodes.observe(20_000, { heard().getInt("held") }, 1_000) { it == 1 }
        home("offline")
        requireVisible(By.res("dictation-progress").textContains("Test Mac mini"), "the line that the words wait for the computer", OUT_OF_REACH_MS)
        picture("dictation-out-of-reach")
        // The computer wrote the words with nobody to answer.
        home("dictation-answer")
        home("online")
        holds(REPLY, "Yes. Take the evening tide, and book the crane. Tell the pilot.", "The piece goes again and lands once", 40_000)
        requireThat(waitForGone(line), "The line stays once the words are in")
        waitUntilEnabled(SEND, "Send, once every word is in")
    }

    private fun endingsKeepTheWords(title: String, other: String) {
        says("Before noon.")
        reveal(REPLYS, "the reply's microphone")
        listen(REPLYS)
        showCard(other)
        requireThat(waitForGone(ROW), "Another card ends the listening")
        showCard(title)
        reveal(REPLY, "the card's reply")
        holds(REPLY, "Yes. Take the evening tide, and book the crane. Tell the pilot. Before noon.", "The words stay with the card they were spoken on")
        says("Mind the wind.")
        reveal(REPLYS, "the reply's microphone")
        stretches = 0
        listen(REPLYS)
        requireSoon("The phone never heard the tone", WAIT_MS) { stretches >= 5 }
        device.pressHome()
        waitForStop()
        bringBack()
        reach()
        requireThat(waitForGone(ROW), "Leaving the app ends the listening")
        reveal(REPLY, "the card's reply")
        holds(REPLY, "Yes. Take the evening tide, and book the crane. Tell the pilot. Before noon. Mind the wind.", "Leaving the app keeps what was heard; the computer: ${heard()}", 40_000)
    }

    private fun speakIntoANote(part: String) {
        reveal(By.res("point-at"), "Point at")
        tap(By.res("point-at"))
        CardNodes.toTop(device)
        reveal(By.text(part), "the card's first paragraph")
        tap(By.text(part))
        requireVisible(By.res("note-editor"), "the note editor")
        picture("dictation-note-offered")
        says("Which hour exactly?")
        device.findObject(By.res("note-editor")).findObject(MICROPHONE)?.click() ?: requireThat(false, "No microphone in the note")
        val row = requireVisible(ROW, "the listening row").visibleBounds
        val editor = requireVisible(By.res("note-editor"), "the note editor").visibleBounds
        requireThat(row.left >= editor.left && row.right <= editor.right, "The row $row stands in the note's field, not over its frame $editor")
        picture("dictation-note-listening")
        tap(CHECK)
        holds(By.res("note-comment"), "Which hour exactly?", "The note takes the words")
        tap(By.res("note-queue"))
        requireThat(waitForGone(By.res("note-editor")), "Queue leaves the note editor up")
        requireVisible(By.res("queued-notes-count"), "the queued note")
    }

    /** "It and a call never listen together: a call on this phone hides it." */
    private fun callAndMicrophoneTakeTurns() {
        reveal(REPLYS, "the reply's microphone")
        tap(By.res("call-start"))
        requireVisible(By.res("call-time"), "the call", 20_000)
        requireAbsent(MICROPHONE, "A call on this phone hides the microphone")
        picture("dictation-gone-during-a-call")
        tap(By.res("call-end"))
        requireVisible(MICROPHONE, "the microphone after the call", 15_000)
    }

    /** The message box with no card up, whose listening row also sends. */
    private fun speakOnHome() {
        // The home tells of the last turn together with this task.
        home("talk-fixture")
        home("empty-cards")
        requireThat(waitForGone(By.res("card-title"), 20_000), "The cards never left")
        requireVisible(MICROPHONE, "the microphone in the message box")
        requireVisible(By.res("call-start"), "Call beside the microphone")
        appearances("dictation-home", MICROPHONE, "the microphone in the message box")
        says("What waits on me today?")
        listen()
        picture("dictation-home-listening")
        tap(By.res("dictation-send"))
        val sent = CardNodes.observe(30_000, { home("talk-state", method = "GET").optJSONObject("lastTurn")?.optString("you") }, 1_000) { it == "What waits on me today?" }
        requireThat(sent == "What waits on me today?", "Send in the listening row never sent the words: $sent")
    }

    private fun speakToATask(task: String) {
        tab("tasks")
        tap(By.res("task-$task"))
        // A tab pressed while the record still settles can be undone by its first read, so the press repeats.
        requireSoon("The Crewmate tab shows the task's box") {
            device.hasObject(By.res("steer-box")) || run { device.findObject(By.res("record-tab-crewmate"))?.tapWhenStill(); false }
        }
        says("Check the chart first.")
        listen()
        picture("dictation-task-listening")
        tap(CHECK)
        holds(By.res("steer-box"), "Check the chart first.", "The task's box takes the words")
        appearances("dictation-task", MICROPHONE, "the microphone in the task's box")
    }

    /** The tone, which counts what the phone heard of it, so an ending never comes before the first sound. */
    private class Heard(private val tone: Tone) : PhoneCallAudio by tone {
        override suspend fun start(hear: (FloatArray) -> Unit, lost: () -> Unit, played: (PhoneCallOutput) -> Unit) {
            stretches = 0
            tone.start({ stretches += 1; hear(it) }, lost, played)
        }
    }

    private companion object {
        @Volatile private var stretches = 0
        val MICROPHONE: BySelector = By.res("dictate")
        /** The reply's own; a message box with room for one offers its microphone under the card too. */
        val REPLYS: BySelector = By.res("dictate").hasAncestor(By.res("card-row"))
        val ROW: BySelector = By.res("dictation-row")
        val CHECK: BySelector = By.res("dictation-finish")
        val REPLY: BySelector = By.res("card-reply")
        val SEND: BySelector = By.res("card-send")
    }
}
