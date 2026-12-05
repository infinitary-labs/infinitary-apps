package com.getinfinitary.android.net

import com.getinfinitary.android.R
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/**
 * Cards and task actions: the rules of what the phone shows on Home and of when it may change anything. The first
 * mate's rule for the cards that wait is the iPhone's `openStack` (ReadOnlySession.swift); the refusals are the words
 * docs/android.md names for a computer out of reach and for a phone that only reads.
 */
@RunWith(RobolectricTestRunner::class)
class SessionRulesTest {
    private fun card(id: String, extra: String = "") = JSONObject("""{"id":"$id"$extra}""")

    @Test
    fun homeShowsACardWaitingOnThePerson() {
        assertEquals(listOf("a"), openStack(listOf(card("a"))).map { it.getString("id") })
    }

    @Test
    fun homeHidesACardTheCrewIsStillWorkingOn() {
        assertEquals(emptyList<JSONObject>(), openStack(listOf(card("a", ""","awaiting":"crew""""))))
    }

    @Test
    fun homeShowsACardThatWasSentBackEvenWhileItAwaits() {
        val sentBack = card("a", ""","awaiting":"crew","sentBackAt":1764000000000""")
        assertEquals(listOf("a"), openStack(listOf(sentBack)).map { it.getString("id") })
    }

    @Test
    fun homeHidesAMinimizedCardAndAnEndingCard() {
        val cards = listOf(card("min", ""","minimized":true"""), card("end", ""","ending":{"at":1764000000000}"""), card("open"))
        assertEquals(listOf("open"), openStack(cards).map { it.getString("id") })
    }

    @Test
    fun homeKeepsTheComputersOrder() {
        assertEquals(listOf("b", "a", "c"), openStack(listOf(card("b"), card("a"), card("c"))).map { it.getString("id") })
    }

    @Test
    fun aChangeIsRefusedWhileTheComputerIsOutOfReachOrReaching() {
        assertEquals(R.string.phoneJoinUnavailable, changeRefusal(Reach.OutOfReach, "full"))
        assertEquals(R.string.phoneJoinUnavailable, changeRefusal(Reach.Reaching, "full"))
    }

    @Test
    fun aChangeIsRefusedForAPhoneThatOnlyReads() {
        assertEquals(R.string.phoneSessionUpdatePhone, changeRefusal(Reach.Live, "read"))
    }

    @Test
    fun aChangeGoesWhenTheComputerIsLiveAndGivesFullAccess() {
        assertNull(changeRefusal(Reach.Live, "full"))
    }

    // Reconnecting (docs/ios.md, "Reading and returning"): a connection that was in reach redials soon; one that never was backs off to 15 s.
    @Test
    fun aConnectionThatWasInReachRedialsAfterOneSecondEveryTime() {
        assertEquals(1_000L, redialWait(true, 500L))
        assertEquals(1_000L, redialWait(true, 15_000L))
    }

    @Test
    fun aConnectionThatNeverWasInReachBacksOffAndStopsAtFifteenSeconds() {
        assertEquals(listOf(1_000L, 2_000L, 4_000L, 8_000L, 15_000L, 15_000L), generateSequence(500L) { redialWait(false, it) }.drop(1).take(6).toList())
    }
}
