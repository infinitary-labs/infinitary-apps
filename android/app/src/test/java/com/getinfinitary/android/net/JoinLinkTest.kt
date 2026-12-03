package com.getinfinitary.android.net

import com.getinfinitary.android.R
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/**
 * Pairing: the goal "automated tests for pairing". A join link is the only way in, so these hold the rules the iPhone's
 * JoinLink.swift and the computer's `parsePairingLink` (src/shared/devices.ts) set: what a link may carry and what is refused.
 */
@RunWith(RobolectricTestRunner::class)
class JoinLinkTest {
    private val key = "EWYEB9cN7aueQ-3-92zsfCE0H58PPzZo7KnPANeYnnE"
    private val code = "hwoCevg-RrOQRQz1rZFgKZu3oHrxs6foW9V3Bqnm15k"
    private val damaged = R.string.phoneJoinLinkDamaged
    private val unsupported = R.string.phoneJoinLinkUnsupported

    private fun parse(text: String) = JoinLink.parse(text, damaged, unsupported)

    private fun refusal(text: String): Int {
        try {
            parse(text)
        } catch (error: PhoneError) {
            return error.words
        }
        fail("Expected the link to be refused: $text")
        return 0
    }

    @Test
    fun readsAViewLinkWithItsRoutesInOrder() {
        val link = parse("  infinitary://join?as=view&at=studio.local:47623&key=$key&code=$code&also=192.168.1.20:47623,[fe80::1]:47623\n")
        assertEquals(listOf("studio.local:47623", "192.168.1.20:47623", "[fe80::1]:47623"), link.addresses)
        assertEquals("view", link.kind)
        assertEquals(key, link.pin)
        assertEquals(code, link.code)
        assertEquals("studio.local", link.computer)
    }

    @Test
    fun readsTheLinkTheComputerPutsInItsCode() {
        // The computer writes the link with URLSearchParams (buildPairingLink, src/shared/devices.ts), which encodes the
        // colon and brackets of each address; a camera scan hands the app exactly this text.
        val link = parse("infinitary://join?as=mac&at=192.168.1.20%3A47623&key=$key&code=$code&also=%5Bfe80%3A%3A1%5D%3A47623%2Cstudio.local%3A47623")
        assertEquals(listOf("192.168.1.20:47623", "[fe80::1]:47623", "studio.local:47623"), link.addresses)
        assertEquals("192.168.1.20", link.computer)
    }

    @Test
    fun namesAnIpv6ComputerWithoutItsBrackets() {
        assertEquals("fe80::1", parse("infinitary://join?as=mac&at=[fe80::1]:47623&key=$key&code=$code").computer)
    }

    @Test
    fun dropsARepeatedRoute() {
        val link = parse("infinitary://join?as=mac&at=studio.local:47623&key=$key&code=$code&also=studio.local:47623")
        assertEquals(listOf("studio.local:47623"), link.addresses)
    }

    @Test
    fun refusesALinkThatIsNotInfinitarys() {
        assertEquals(damaged, refusal("https://join?as=view&at=studio.local:47623&key=$key&code=$code"))
        assertEquals(damaged, refusal("infinitary://open?as=view&at=studio.local:47623&key=$key&code=$code"))
        assertEquals(damaged, refusal("infinitary://join/extra?as=view&at=studio.local:47623&key=$key&code=$code"))
    }

    @Test
    fun refusesAKeyOrCodeThatIsNot32BytesOfBase64url() {
        assertEquals(damaged, refusal("infinitary://join?as=view&at=studio.local:47623&key=short&code=$code"))
        assertEquals(damaged, refusal("infinitary://join?as=view&at=studio.local:47623&key=$key&code=${code}x"))
    }

    @Test
    fun refusesAMissingFieldAnUnknownFieldAndARepeatedField() {
        assertEquals(damaged, refusal("infinitary://join?as=view&key=$key&code=$code"))
        assertEquals(damaged, refusal("infinitary://join?as=view&at=studio.local:47623&key=$key&code=$code&extra=1"))
        assertEquals(damaged, refusal("infinitary://join?as=view&as=mac&at=studio.local:47623&key=$key&code=$code"))
        assertEquals(damaged, refusal("infinitary://join?as=phone&at=studio.local:47623&key=$key&code=$code"))
    }

    @Test
    fun refusesARouteWithoutAUsablePort() {
        assertEquals(damaged, refusal("infinitary://join?as=view&at=studio.local&key=$key&code=$code"))
        assertEquals(damaged, refusal("infinitary://join?as=view&at=studio.local:0&key=$key&code=$code"))
        assertEquals(damaged, refusal("infinitary://join?as=view&at=studio.local:65536&key=$key&code=$code"))
    }

    @Test
    fun refusesMoreThanEightExtraRoutes() {
        val also = (1..9).joinToString(",") { "10.0.0.$it:47623" }
        assertEquals(damaged, refusal("infinitary://join?as=view&at=studio.local:47623&key=$key&code=$code&also=$also"))
    }

    @Test
    fun saysAWorkLinkOrARelayedLinkIsNotForThisPhone() {
        assertEquals(unsupported, refusal("infinitary://join?as=work&at=studio.local:47623&key=$key&code=$code"))
        assertEquals(unsupported, refusal("infinitary://join?as=view&at=studio.local:47623&key=$key&code=$code&via=relay.example:47623"))
    }

    @Test
    fun triesTheTypedAddressFirstAtTheLinksPortThenTailscaleThenTheRest() {
        // A Mac's link names its LAN address first and its Tailscale address among the others; a phone that typed the
        // Tailscale name still meets the Mac there before any other route (the goal's same-VPN case).
        val link = parse("infinitary://join?as=view&at=192.168.1.20:47623&key=$key&code=$code&also=100.101.102.103:47623,studio.local:47623")
        assertEquals(listOf("100.101.102.103:47623", "192.168.1.20:47623", "studio.local:47623"), link.routes)
        val typed = link.trying(link.typedAddress("macbook-pro.tail1a2b3.ts.net", damaged))
        assertEquals("macbook-pro.tail1a2b3.ts.net:47623", typed.first)
        assertEquals(listOf("macbook-pro.tail1a2b3.ts.net:47623", "100.101.102.103:47623", "192.168.1.20:47623", "studio.local:47623"), typed.routes)
        assertEquals("macbook-pro.tail1a2b3.ts.net", typed.computer)
    }

    @Test
    fun bracketsATypedIpv6HostAndRefusesOneThatIsNotAnAddress() {
        val link = parse("infinitary://join?as=view&at=192.168.1.20:47623&key=$key&code=$code")
        assertEquals("[fd7a:115c:a1e0::1]:47623", link.typedAddress("fd7a:115c:a1e0::1", damaged))
        try { link.typedAddress("studio/pair", damaged); fail("Expected a refusal") } catch (error: PhoneError) { assertEquals(damaged, error.words) }
    }

    @Test
    fun knowsTailscalesSharedRangeOnly() {
        assertTrue(PhoneAddresses.isTailscale("100.64.0.1:47623"))
        assertTrue(PhoneAddresses.isTailscale("100.127.255.254:47623"))
        assertFalse(PhoneAddresses.isTailscale("100.63.255.255:47623"))
        assertFalse(PhoneAddresses.isTailscale("100.128.0.1:47623"))
        assertFalse(PhoneAddresses.isTailscale("100.064.0.1:47623"))
        assertFalse(PhoneAddresses.isTailscale("studio.local:47623"))
    }

    @Test
    fun checksAddressesTheWayTheTransportDoesBeforeItDials() {
        assertTrue(JoinLink.validAddress("192.168.1.20:47623"))
        assertTrue(JoinLink.validAddress("[::1]:1"))
        assertFalse(JoinLink.validAddress("studio.local:47623/pair"))
        assertFalse(JoinLink.validAddress("-bad.local:47623"))
        assertFalse(JoinLink.validAddress("studio.local:99999"))
    }
}
