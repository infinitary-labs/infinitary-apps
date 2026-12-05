package com.getinfinitary.android.net

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/**
 * Photos and notes on a card: what a reply and a choice carry to the computer, and when they wait. The values are the
 * ones `inf:cards:reply`, `inf:cards:act` and `inf:cards:note-done` read (`cardChromeValueSchema`,
 * src/shared/choiceCarried.ts; `turnImageSchema`, src/shared/cards.ts); the rules are the iPhone's `PhoneChoiceCarry`.
 */
@RunWith(RobolectricTestRunner::class)
class CardCarryTest {
    private val photo = JSONObject("""{"mimeType":"image/jpeg","data":"/9j/4AAQSkZJRg==","name":"Photo.jpg"}""")
    private val note = JSONObject("""{"start":0,"key":"p0","kind":"paragraph","excerpt":"The release window moves","comment":"","line":1}""")

    @Test
    fun aComputerOnMajorSixteenTakesNotesWithoutNamingThem() {
        val home = homeReads(JSONObject("""{"protocolVersion":"16.0.0","changes":[]}"""))
        assertTrue(home.cardNotes)
        // choice-attachments is a named change that major 16 did not fold in.
        assertFalse(home.choiceAttachments)
    }

    @Test
    fun anOlderComputerTakesWhatItsWelcomeListsByName() {
        val listed = homeReads(JSONObject("""{"protocolVersion":"15.2.0","changes":["card-annotations","choice-attachments"]}"""))
        assertTrue(listed.cardNotes); assertTrue(listed.choiceAttachments)
        val none = homeReads(JSONObject("""{"protocolVersion":"15.2.0","changes":[]}"""))
        assertFalse(none.cardNotes); assertFalse(none.choiceAttachments)
    }

    @Test
    fun thePhoneAsksForBothChangesInItsHello() {
        assertEquals(listOf("card-annotations", "choice-attachments", "crew-grouping", "automation-several-times", "sign-in-return"), HELLO_CHANGES)
    }

    @Test
    fun aChoiceWaitsOnAnOlderComputerWithTheNotesWordsFirst() {
        assertEquals(Carry.Holds(notesFirst = false), carryOf(photos = 1, notes = 0, homeTakes = false))
        assertEquals(Carry.Holds(notesFirst = true), carryOf(photos = 0, notes = 2, homeTakes = false))
        assertEquals(Carry.Holds(notesFirst = true), carryOf(photos = 2, notes = 1, homeTakes = false))
    }

    @Test
    fun aChoiceCarriesWhatWaitsOnAComputerThatTakesIt() {
        assertEquals(Carry.Carries(1, 1), carryOf(1, 1, homeTakes = true))
        assertEquals(Carry.Nothing, carryOf(0, 0, homeTakes = true))
        assertEquals(Carry.Nothing, carryOf(0, 0, homeTakes = false))
    }

    @Test
    fun aReplyCarriesItsPicturesAndNotesBesideItsWords() {
        val value = addHeld(JSONObject().put("text", "Look at this"), listOf(photo), listOf(note))
        assertEquals("image/jpeg", value.getJSONArray("images").getJSONObject(0).getString("mimeType"))
        assertEquals("p0", value.getJSONArray("notes").getJSONObject(0).getString("key"))
        assertEquals("Look at this", value.getString("text"))
    }

    @Test
    fun aReplyWithNothingWaitingAddsNoFields() {
        val value = addHeld(JSONObject().put("text", "Just words"), emptyList(), emptyList())
        assertFalse(value.has("images")); assertFalse(value.has("notes"))
    }

    @Test
    fun aChoiceCarriesItsAnswersWithWhatWaits() {
        val answers = JSONArray().put(JSONObject().put("name", "scope").put("values", JSONArray().put("small")))
        val value = heldValue(answers, listOf(photo), emptyList())
        assertEquals(1, value.getJSONArray("answers").length())
        assertEquals(1, value.getJSONArray("images").length())
        assertFalse(value.has("notes"))
    }

    @Test
    fun aNoteOnTheSamePartTakesTheEarlierOnesPlaceInTheQueue() {
        val other = JSONObject("""{"start":40,"key":"p1","kind":"paragraph","excerpt":"Four builds wait","comment":"later","line":3}""")
        val queue = queuing(note, listOf(note, other))
        val edited = queuing(withComment(note, "Move it earlier"), queue)
        assertEquals(2, edited.size)
        assertEquals("Move it earlier", edited[0].getString("comment"))
        assertEquals("p1", edited[1].getString("key"))
    }

    @Test
    fun wordsInOnePartAreADifferentNoteFromThePart() {
        val words = JSONObject("""{"start":0,"key":"p0","kind":"text","excerpt":"release","span":{"start":4,"end":11},"comment":"","line":1}""")
        assertFalse(sameNote(note, words))
        assertEquals(2, queuing(words, listOf(note)).size)
    }

    @Test
    fun aRepliesOwnWordsAreNotNeededWhenAPictureOrNoteGoes() {
        assertFalse(replyFits("   ", 0, 0))
        assertTrue(replyFits("", 1, 0))
        assertTrue(replyFits("", 0, 1))
        assertFalse(replyFits("x".repeat(4_001), 0, 0))
        assertTrue(replyFits("x".repeat(4_000), 0, 0))
    }

    @Test
    fun onlyACardItsAuthorAnswersTakesReplies() {
        assertTrue(takesReplies(JSONObject("""{"author":"firstmate"}""")))
        assertTrue(takesReplies(JSONObject("""{"author":"host","answeredBy":"firstmate"}""")))
        assertTrue(takesReplies(JSONObject("""{"author":"crewmate","taskId":"a99caa29"}""")))
        assertFalse(takesReplies(JSONObject("""{"author":"crewmate"}""")))
        assertFalse(takesReplies(JSONObject("""{"author":"host","taskId":"a99caa29"}""")))
        assertFalse(takesReplies(JSONObject("""{"author":"firstmate","replies":false}""")))
    }

    @Test
    fun aPictureIsScaledToTwoThousandFortyEightOnItsLongerSide() {
        assertEquals(2048 to 1536, PhonePhoto.scaled(4096, 3072))
        assertEquals(1536 to 2048, PhonePhoto.scaled(3000, 4000))
        assertEquals(800 to 600, PhonePhoto.scaled(800, 600))
    }

    @Test
    fun aPictureTheComputerWouldRefuseForItsSizeIsRefusedHere() {
        assertTrue(PhonePhoto.fits(5 * 1024 * 1024))
        assertFalse(PhonePhoto.fits(5 * 1024 * 1024 + 1))
    }
}
