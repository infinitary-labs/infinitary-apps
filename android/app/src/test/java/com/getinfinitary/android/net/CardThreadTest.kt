package com.getinfinitary.android.net

import com.getinfinitary.android.R
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/**
 * Card threads on Android: the rules of what is new behind a card's face are the iPhone's (`unread`, `updatedBehind`,
 * `latestLine` and `working` in PhoneCards.swift and CardValues.swift), and the typed numbers below are worked out
 * from those rules by hand, never read back from the code under test.
 */
@RunWith(RobolectricTestRunner::class)
class CardThreadTest {
    private fun line(who: String, text: String = "words") = JSONObject("""{"who":"$who","text":"$text","at":1764000000000}""")
    private val thread = listOf(line("captain", "Ship it"), line("crewmate", "Done, see the card"), line("host", "Checks passed"), line("crewmate", "Merged"))

    @Test
    fun repliesThatCameWhileTheFaceShowedAreTheAuthorsOnly() {
        // The captain had seen the first message: of the three after it, the host's and two crewmate lines are not the captain's own.
        assertEquals(3, unreplied(thread, 1))
        // The captain's own message is never new to them.
        assertEquals(0, unreplied(thread.take(1), 0))
    }

    @Test
    fun aThreadNotYetReadHasNothingNew() {
        assertEquals(0, unreplied(thread, null))
    }

    @Test
    fun theFirstReadCountsEveryMessageAsSeenAndTheBackKeepsUp() {
        val side = CardSide()
        side.heard(4, showsBack = false)
        assertEquals(4, side.readCount)
        // A reply lands while the face shows: it is new, and the count of seen does not move.
        side.heard(5, showsBack = false)
        assertEquals(4, side.readCount)
        assertEquals(1, unreplied(thread + line("crewmate", "One more"), side.readCount))
        // The back showing sees it.
        side.heard(5, showsBack = true)
        assertEquals(5, side.readCount)
    }

    @Test
    fun turningToTheBackRemembersTheOfferTheFaceShowed() {
        val side = CardSide()
        side.heard(4, false)
        side.turn(back = true, count = 4, offer = "offer-1")
        assertTrue(side.turned)
        assertEquals("offer-1", side.faceOffer)
        assertFalse(updatedBehind(true, side.faceOffer, "offer-1"))
        assertTrue(updatedBehind(true, side.faceOffer, "offer-2"))
        // A revision never marks a face that shows.
        assertFalse(updatedBehind(false, side.faceOffer, "offer-2"))
    }

    @Test
    fun theOfferIsTheCardsOwnOrItsBodyForAComputerThatSendsNone() {
        assertEquals("o-7", offerOf(JSONObject("""{"offerId":"o-7","body":"<p>a</p>"}""")))
        assertEquals("<p>a</p>", offerOf(JSONObject("""{"body":"<p>a</p>"}""")))
    }

    @Test
    fun theLatestLineSaysWorkingBeforeNewBeforeTheCount() {
        assertEquals(ThreadState.Working, threadState(thread, 1, working = true))
        assertEquals(ThreadState.New(3), threadState(thread, 1, working = false))
        assertEquals(ThreadState.Count(4), threadState(thread, 4, working = false))
        assertEquals(ThreadState.Count(4), threadState(thread, null, working = false))
    }

    @Test
    fun aFirstMateCardIsWorkedOnWhileTheFirstMateIsInATurn() {
        val card = JSONObject("""{"id":"c","author":"firstmate"}""")
        assertTrue(cardWorking(card, firstmateBusy = true, tasks = emptyList()))
        assertFalse(cardWorking(card, firstmateBusy = false, tasks = listOf(JSONObject("""{"id":"t","activity":"running"}"""))))
    }

    @Test
    fun aCardAnsweredByTheFirstMateFollowsItsTurnUnlessRepliesAreOff() {
        val answered = JSONObject("""{"id":"c","author":"crewmate","answeredBy":"firstmate","taskId":"t"}""")
        val tasks = listOf(JSONObject("""{"id":"t","activity":"running"}"""))
        assertFalse(cardWorking(answered, firstmateBusy = false, tasks = tasks))
        assertTrue(cardWorking(answered, firstmateBusy = true, tasks = tasks))
        val noReplies = JSONObject("""{"id":"c","author":"crewmate","answeredBy":"firstmate","taskId":"t","replies":false}""")
        assertTrue(cardWorking(noReplies, firstmateBusy = false, tasks = tasks))
    }

    @Test
    fun aCrewmatesCardIsWorkedOnWhileItsTaskRunsOrStarts() {
        val card = JSONObject("""{"id":"c","author":"crewmate","taskId":"t"}""")
        fun tasks(activity: String) = listOf(JSONObject("""{"id":"t","activity":"$activity"}"""))
        assertTrue(cardWorking(card, false, tasks("running")))
        assertTrue(cardWorking(card, false, tasks("starting")))
        assertFalse(cardWorking(card, false, tasks("idle")))
        assertFalse(cardWorking(card, false, emptyList()))
    }

    @Test
    fun aMergeCardNamesItsTaskByTheReviewField() {
        val card = JSONObject("""{"id":"c","author":"crewmate","reviewTaskId":"t"}""")
        assertTrue(cardWorking(card, false, listOf(JSONObject("""{"id":"t","activity":"running"}"""))))
    }

    @Test
    fun aPastCardIsNeverWorkedOn() {
        val card = JSONObject("""{"id":"c","author":"firstmate","ending":{"at":1}}""")
        assertFalse(cardWorking(card, firstmateBusy = true, tasks = emptyList()))
    }

    @Test
    fun aCaptainsLineWithSentFilesShowsItsOwnWords() {
        assertEquals("Look at this", messageWords(JSONObject("""{"who":"captain","text":"Look at this [2 files]","words":"Look at this"}""")))
        assertEquals("Look at this [2 files]", messageWords(JSONObject("""{"who":"crewmate","text":"Look at this [2 files]","words":"x"}""")))
    }

    @Test
    fun theCueIsOneLineOrWhatAPictureOnlyLineSent() {
        assertEquals("Two lines of words", threadCue(line("crewmate", "Two lines\\n  of   words"), "A picture"))
        val pictures = JSONObject("""{"who":"captain","text":"","words":"","sent":{"owner":"x","count":1}}""")
        assertEquals("A picture", threadCue(pictures, "A picture"))
    }

    @Test
    fun aLineIsCreditedToItsContributorAndWhetherItCameAfterTheCardClosed() {
        assertEquals(R.string.cardThreadRevisedBy, contributorWords(host = true, label = "Ana", clarification = false))
        assertEquals(R.string.cardThreadRevisedByAfterClose, contributorWords(true, "Ana", true))
        assertEquals(R.string.cardThreadWrittenBy, contributorWords(false, "Ana", false))
        assertEquals(R.string.cardThreadWrittenByAfterClose, contributorWords(false, "Ana", true))
        assertEquals(R.string.cardThreadWrittenAfterClose, contributorWords(false, null, true))
        assertNull(contributorWords(false, null, false))
    }

    @Test
    fun theRevisedLineNamesNewAndRemovedPartsAndSaysRewrittenAlone() {
        assertEquals(listOf(RevisedPart.Revised(false)), revisedParts(0, 0, false))
        assertEquals(listOf(RevisedPart.Revised(false), RevisedPart.PartsNew(1)), revisedParts(1, 0, false))
        assertEquals(listOf(RevisedPart.Revised(false), RevisedPart.Removed(2, afterNew = false)), revisedParts(0, 2, false))
        assertEquals(listOf(RevisedPart.Revised(false), RevisedPart.PartsNew(3), RevisedPart.Removed(1, afterNew = true)), revisedParts(3, 1, false))
        assertEquals(listOf(RevisedPart.Revised(true)), revisedParts(9, 9, true))
    }

    /** A push for a card's thread replaces what was read, and a read that began before the push is older than it. */
    @Test
    fun aThreadPushedWhileAReadWasOutStaysTheNewer() {
        val pushes = ThreadPushes()
        val read = pushes.beginRead("c")
        pushes.pushed("c")
        assertFalse(pushes.readIsCurrent("c", read))
        assertTrue(pushes.readIsCurrent("c", pushes.beginRead("c")))
    }
}
