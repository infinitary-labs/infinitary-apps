package com.getinfinitary.android.net

import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** When the phone dials its computer again (docs/ios.md, "Reading and returning"; docs/android.md, "Reconnecting"). */
@RunWith(RobolectricTestRunner::class)
class SessionRulesTest {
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

    @Test
    fun aDialThatNeverReachedTheComputerTriesTheNextRouteAndWrapsAround() {
        val routes = listOf("100.101.102.103:47623", "192.168.1.20:47623", "studio.local:47623")
        assertEquals(routes + routes.first(), (0..3).map { routeAt(routes, it) })
    }
}
