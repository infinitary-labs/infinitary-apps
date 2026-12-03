package com.getinfinitary.android.glance

import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import com.getinfinitary.android.net.PhoneError
import com.getinfinitary.android.R
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.util.Locale
import java.util.TimeZone

/**
 * The three shortcuts (docs/ios.md, "Shortcuts"; docs/android.md, "The widget and the shortcuts"): what Check what's
 * waiting says, live and from the record, and what each end of a send says. A send goes once: it says Sent only after
 * the computer accepted, says nothing was sent while the computer is out of reach, and says the words may not have
 * arrived when the answer is lost after they left, never trying again.
 */
@RunWith(RobolectricTestRunner::class)
class ShortcutTest {
    private val context = ApplicationProvider.getApplicationContext<android.content.Context>()
    private val studio = GlanceComputer("EWYEB9cN7aueQ-3-92zsfCE0H58PPzZo7KnPANeYnnE", "Studio")
    private val zone = TimeZone.getTimeZone("America/Sao_Paulo")
    // 10:05 on 3 December 2026 in São Paulo.
    private val at = 1_796_303_100.0
    private val now = (at * 1000).toLong() + 60_000

    private fun card(id: String, title: String) = GlanceCard(id, "t-$id", "WEB-1", title, GlanceAsk.Decision, "Website")
    private fun said(glance: Glance?, live: Boolean) = Shortcut.said(context, glance, live, now, zone, Locale.US)

    @Test
    fun saysHowManyTasksWaitAndWorkAndNamesTheWaitingCards() {
        val glance = Glance(studio, at, 2, 3, 2, listOf(card("a", "Footer fix"), card("b", "Pick a size")), emptyList())
        assertEquals("2 tasks wait on you on Studio. Waiting: Footer fix and Pick a size. 3 tasks are working.", said(glance, live = true))
    }

    @Test
    fun countsTheCardsBeyondTheOnesTheRecordKeeps() {
        val glance = Glance(studio, at, 1, 1, 6, listOf("a", "b", "c", "d").map { card(it, "Card $it") }, emptyList())
        assertEquals("1 task waits on you on Studio. Waiting: Card a, Card b, Card c, Card d and 2 more cards. 1 task is working.", said(glance, live = true))
    }

    @Test
    fun saysNothingWaitsWhenNeitherATaskNorACardDoes() {
        assertEquals("Nothing waits on you on Studio. 0 tasks are working.", said(Glance(studio, at, 0, 0, 0, emptyList(), emptyList()), live = true))
    }

    @Test
    fun fromTheRecordItSaysTheComputerIsOutOfReachAndWhenItsFactsWereTrue() {
        val glance = Glance(studio, at, 1, 0, 1, listOf(card("a", "Footer fix")), emptyList())
        assertEquals("Studio is out of reach. As of 10:05 AM: 1 task waits on you on Studio. Waiting: Footer fix. 0 tasks are working.", said(glance, live = false))
    }

    @Test
    fun withNoComputerJoinedItSaysToOpenInfinitary() {
        val join = context.getString(R.string.phoneWidgetJoin)
        assertEquals(join, said(null, live = true))
        assertEquals(join, said(Glance.none(at), live = false))
    }

    @Test
    fun openAWaitingCardOpensTheFirstCardInTheRecordOrNothingWhenNoneWaits() {
        val glance = Glance(studio, at, 2, 0, 2, listOf(card("a", "One"), card("b", "Two")), emptyList())
        assertEquals(GlanceLink.Card("a", studio.pin), Shortcut.firstCard(glance))
        assertNull(Shortcut.firstCard(Glance(studio, at, 0, 0, 0, emptyList(), emptyList())))
        assertNull(Shortcut.firstCard(Glance.none(at)))
    }

    @Test
    fun theTimeCarriesTheDateWhenItIsNotToday() {
        assertEquals("10:05 AM", Shortcut.since((at * 1000).toLong(), now, zone, Locale.US))
        assertEquals("Dec 2, 10:05 AM", Shortcut.since((at * 1000).toLong() - 86_400_000, now, zone, Locale.US))
    }

    private suspend fun send(words: String, reach: () -> Boolean = { true }, canChange: Boolean = true, limit: Long = 300, invoke: suspend (JSONArray) -> Any? = { null }) =
        Shortcut.send(words, context, reach, canChange, invoke, limit)

    @Test
    fun aSendSaysSentOnlyAfterTheComputerAcceptedAndCarriesTheWordsAlone() = runBlocking {
        val seen = mutableListOf<JSONArray>()
        assertEquals(Shortcut.Sent.Accepted, send("Move the standup") { seen += it; JSONObject() })
        assertEquals("""[{"text":"Move the standup","images":[]}]""", seen.single().toString())
        assertEquals("Sent to Studio.", Shortcut.said(context, Shortcut.Sent.Accepted, "Studio"))
    }

    @Test
    fun aPhoneThatOnlyReadsSendsTheWordsAsOnePlainString() = runBlocking {
        val seen = mutableListOf<JSONArray>()
        send("Hello", canChange = false) { seen += it; null }
        assertEquals("""["Hello"]""", seen.single().toString())
    }

    @Test
    fun aSendWhileTheComputerIsOutOfReachGivesUpAtTheLimitAndSendsNothing() = runBlocking {
        var sends = 0
        assertEquals(Shortcut.Sent.OutOfReach, send("Hi", reach = { false }) { sends++; null })
        assertEquals(0, sends)
        assertEquals("Studio is out of reach. Nothing was sent.", Shortcut.said(context, Shortcut.Sent.OutOfReach, "Studio"))
    }

    @Test
    fun anAnswerLostAfterTheWordsLeftSaysTheyMayNotHaveArrivedAndIsNeverSentAgain() = runBlocking {
        var sends = 0
        val lost = send("Hi") { sends++; throw PhoneError(R.string.phoneJoinUnconfirmed) }
        assertEquals(Shortcut.Sent.Unconfirmed, lost)
        val late = send("Hi", limit = 100) { sends++; delay(5_000); null }
        assertEquals(Shortcut.Sent.Unconfirmed, late)
        assertEquals(2, sends)
        assertEquals("Studio did not answer in time, so the message may not have arrived. Check it before sending again.", Shortcut.said(context, Shortcut.Sent.Unconfirmed, "Studio"))
    }

    @Test
    fun aRefusalSaysWhyAndNoWordsOrTooManySendNothing() = runBlocking {
        assertEquals(Shortcut.Sent.Refused("Your first mate is busy."), send("Hi") { throw PhoneError(R.string.phoneSessionChangeFailed, "Your first mate is busy.") })
        assertEquals("Your first mate is busy.", Shortcut.said(context, Shortcut.Sent.Refused("Your first mate is busy."), "Studio"))
        var sends = 0
        assertEquals(Shortcut.Sent.NoWords, send("  \n") { sends++; null })
        assertEquals(Shortcut.Sent.TooLong, send("x".repeat(Shortcut.TEXT_MAX_CHARS + 1)) { sends++; null })
        assertEquals(0, sends)
    }

    @Test
    fun aComputerThatCameBackBeforeTheLimitTakesTheSend() = runBlocking {
        var reach = false
        val sent = async { send("Hi", reach = { reach }, limit = 2_000) { null } }
        delay(250); reach = true
        assertEquals(Shortcut.Sent.Accepted, sent.await())
    }
}
