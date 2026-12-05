package com.getinfinitary.android.ui

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/**
 * Cards: what a choice sends. The computer reads the reply field's words as the card's Anything else answer
 * (`ANYTHING_ELSE`, src/shared/choiceCarried.ts), once, and never twice.
 */
@RunWith(RobolectricTestRunner::class)
class CardAnswersTest {
    private val reading = JSONObject(
        """{"answered":1,"of":1,"answers":[{"name":"scope","values":["small"],"changed":true},{"name":"anything_else","values":[],"changed":false,"written":"old"}]}""",
    )

    @Test
    fun carriesTheCardsOwnAnswersWhenTheReplyIsEmpty() {
        val answers = answersWith(reading, "   ")
        assertEquals(1, answers.length())
        assertEquals("scope", answers.getJSONObject(0).getString("name"))
    }

    @Test
    fun addsTheReplyAsTheAnythingElseAnswerAndDropsAStaleOne() {
        val answers = answersWith(reading, "Ship it after lunch")
        assertEquals(2, answers.length())
        val last = answers.getJSONObject(1)
        assertEquals("anything_else", last.getString("name"))
        assertEquals("Ship it after lunch", last.getString("written"))
        assertTrue(last.getBoolean("changed"))
        assertEquals(1, (0 until answers.length()).count { answers.getJSONObject(it).getString("name") == "anything_else" })
    }

    @Test
    fun aCardWithNoAnswersStillCarriesTheReply() {
        val answers = answersWith(JSONObject("{}"), "ok")
        assertEquals(1, answers.length())
        assertEquals("ok", answers.getJSONObject(0).getString("written"))
    }
}
