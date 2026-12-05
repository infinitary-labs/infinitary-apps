package com.getinfinitary.android.net

import androidx.test.core.app.ApplicationProvider
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/**
 * The sample home: a made-up computer answered on this phone, so a person without Infinitary on a computer can look
 * around with no pairing or network (docs/ios.md, "The sample"; docs/android.md, "The sample"). The expectations are the
 * garden club's three cards and four tasks the iPhone's `PhoneSampleHome` holds.
 */
@RunWith(RobolectricTestRunner::class)
class SampleHomeTest {
    private val context = ApplicationProvider.getApplicationContext<android.content.Context>()
    private val home = SampleHome(context, now = 1_764_000_000_000)

    private fun ask(channel: String, vararg args: Any): JSONObject =
        home.hear(JSONObject().put("t", "invoke").put("id", 7).put("channel", channel).put("args", JSONArray(args.toList())).toString()).first()

    private fun ids(list: JSONArray) = (0 until list.length()).map { list.getJSONObject(it).getString("id") }

    @Test
    fun saysHelloAsAFullAccessComputerWithNoAddressToDial() {
        val welcome = home.hear("""{"t":"hello"}""").single()
        assertEquals("welcome", welcome.getString("t"))
        assertEquals("full", welcome.getString("access"))
        assertEquals("Sample computer", welcome.getString("name"))
        assertTrue(home.mac.addresses.isEmpty())
    }

    @Test
    fun holdsThreeCardsAndFourTasksAndAFourLineActivity() {
        assertEquals(listOf("sample-photo", "sample-friday", "sample-swap"), ids(ask("inf:cards:list").getJSONArray("value")))
        assertEquals(listOf("GDN-1", "GDN-2", "GDN-3", "GDN-4"),
            (0 until 4).map { ask("inf:tasks:board").getJSONObject("value").getJSONArray("tasks").getJSONObject(it).getString("key") })
        assertEquals(4, ask("inf:feed:recent").getJSONArray("value").length())
    }

    @Test
    fun answeringACardTakesItOffTheStackAndMovesItsTaskToDone() {
        val answers = home.hear(JSONObject().put("t", "invoke").put("id", 8).put("channel", "inf:cards:act")
            .put("args", JSONArray(listOf("sample-photo", "sunflowers"))).toString())
        assertTrue(answers.first().getBoolean("ok"))
        assertEquals(listOf("sample-friday", "sample-swap"), ids(ask("inf:cards:list").getJSONArray("value")))
        val task = ask("inf:tasks:board").getJSONObject("value").getJSONArray("tasks").getJSONObject(0)
        assertEquals("done", task.getString("status"))
    }

    @Test
    fun aReplyJoinsTheCardsThreadWithOneFixedAnswer() {
        ask("inf:cards:reply", "sample-friday", JSONObject().put("text", "Yes, Fridays"))
        val messages = ask("inf:cards:thread", "sample-friday").getJSONObject("value").getJSONArray("messages")
        assertEquals(listOf("captain", "firstmate"), (0 until messages.length()).map { messages.getJSONObject(it).getString("who") })
        assertEquals("Yes, Fridays", messages.getJSONObject(0).getString("text"))
        assertTrue(messages.getJSONObject(1).getString("text").startsWith("This is a sample"))
    }

    @Test
    fun anyOtherAskIsRefusedInWordsThatSayTheSampleCannotDoIt() {
        val refusal = ask("inf:task:run", "sample-4", "start-task")
        assertFalse(refusal.getBoolean("ok"))
        assertEquals("The sample can\u2019t do this. Join your own computer to try it.", refusal.getString("error"))
    }

    @Test
    fun aMessageToTheFirstMateGetsTheFixedAnswerAndNothingIsSent() {
        val answer = ask("inf:converse", JSONObject().put("text", "Hello"))
        assertFalse(answer.getBoolean("ok"))
        assertTrue(answer.getString("error").startsWith("This is a sample, so your message stayed on this phone."))
    }

    @Test
    fun theNoteWithNoChoicesCarriesItsOwnGotItButton() {
        val note = ask("inf:cards:list").getJSONArray("value").getJSONObject(2)
        assertEquals(0, note.getJSONArray("actions").length())
        assertEquals("Got it", note.getJSONObject("noteDone").getString("label"))
    }
}
