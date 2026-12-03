package com.getinfinitary.android.net

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Join by its address lists computers with Remote Login on and, on the person's yes, the ones that answer a sign-in. */
class NearbyRulesTest {
    private val studio = NearbyComputer("studio", "192.168.1.20", 22)

    @Test
    fun showsAnnouncedComputersThenOnlyAnswersNoAnnouncementResolvedTo() {
        val sameHost = NearbyComputer("192.168.1.20", "192.168.1.20", 22, swept = true)
        val other = NearbyComputer("192.168.1.31", "192.168.1.31", 22, swept = true)
        assertEquals(listOf(studio, other), NearbyRules.merged(listOf(studio), listOf(sameHost, other), setOf("192.168.1.20")))
    }

    @Test
    fun sweepsTheOtherAddressesOfAPrivateNetworkAndNoOthers() {
        val own = (192 shl 24) or (168 shl 16) or (1 shl 8) or 20
        val targets = NearbyRules.sweepTargets(own, 24)
        assertEquals(253, targets.size)
        assertEquals("192.168.1.1", targets.first())
        assertEquals("192.168.1.254", targets.last())
        assertFalse("192.168.1.20" in targets)
        // A public address, and Tailscale's shared range, are never swept.
        assertTrue(NearbyRules.sweepTargets((8 shl 24) or (8 shl 16) or (8 shl 8) or 8, 24).isEmpty())
        assertTrue(NearbyRules.sweepTargets((100 shl 24) or (101 shl 16) or (102 shl 8) or 103, 32).isEmpty())
    }

    @Test
    fun neverSweepsMoreThanTheTwoHundredFiftyFourAroundThePhone() {
        val own = (10 shl 24) or 5
        assertEquals(253, NearbyRules.sweepTargets(own, 8).size)
    }

    @Test
    fun anSshBannerBeginsWithSshDash() {
        assertTrue(NearbyRules.isBanner("SSH-2.0-OpenSSH_9.8\r\n".toByteArray(), 21))
        assertFalse(NearbyRules.isBanner("HTTP/1.1 400".toByteArray(), 12))
        assertFalse(NearbyRules.isBanner(ByteArray(255), -1))
    }
}
