package com.getinfinitary.android.net

import java.util.Base64
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The goal's "confirms the SSH fingerprint and refuses one that changed". The fingerprints below are what OpenSSH's
 * `ssh-keygen -lf` printed for two throwaway keys made for this test, so the phone's words match what a person compares.
 */
class HostKeyTest {
    private val ed25519Blob = Base64.getDecoder().decode("AAAAC3NzaC1lZDI1NTE5AAAAIMYvjo+PAQ26B3i4q33ZmU1ZsGsOj09ebyODKUYVtEKX")
    private val ecdsaBlob = Base64.getDecoder().decode("AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBCG3/59HmHd1EwxjSsp4CT4olIPuQcObs3FNetUPX+ZYH+jAbfvd2M+AHUVkvTZyiGIgLXfPPNZ67H7ggTW2b4E=")
    private val ed25519 = HostKey.of("ssh-ed25519", ed25519Blob)
    private val ecdsa = HostKey.of("ecdsa-sha2-nistp256", ecdsaBlob)
    private val address = SshAddress.parse("kun@100.101.102.103")

    @Test
    fun writesTheFingerprintAsSshKeygenPrintsIt() {
        assertEquals("SHA256:AF0DdZZh7KuYiFGDK6pBfLFXXcD2h3ayPxHi5+aR8Rw", ed25519.fingerprint)
        assertEquals("SHA256:fdQQBlIyvIoKhVPW6jNrr2L/bx+PX+7OzXk6HFPOqVI", ecdsa.fingerprint)
    }

    @Test
    fun anUnseenKeyIsSaidAndRefusedSoNothingIsSent() {
        val check = HostCheck(trusted = null)
        assertFalse(check.verifyServerHostKey("100.101.102.103", 22, "ssh-ed25519", ed25519Blob))
        assertEquals(ed25519, check.unknown)
        assertFalse(check.changed)
    }

    @Test
    fun theTrustedKeyGoesOn() {
        val check = HostCheck(trusted = ed25519)
        assertTrue(check.verifyServerHostKey("100.101.102.103", 22, "ssh-ed25519", ed25519Blob))
        assertNull(check.unknown)
        assertFalse(check.changed)
    }

    @Test
    fun aDifferentKeyIsRefusedAsChanged() {
        val check = HostCheck(trusted = ed25519)
        assertFalse(check.verifyServerHostKey("100.101.102.103", 22, "ecdsa-sha2-nistp256", ecdsaBlob))
        assertTrue(check.changed)
        assertNull(check.unknown)
    }

    @Test
    fun remembersAYesByAddressAndPortOnly() {
        val homes = TrustedHomes().trusting(ed25519, address)
        assertEquals(ed25519, homes.key(address))
        assertNull(homes.key(SshAddress.parse("kun@100.101.102.103", "2222")))
        assertNull(homes.key(SshAddress.parse("kun@100.101.102.104")))
        // The same computer typed again, with another account, is the same computer.
        assertEquals(ed25519, homes.key(SshAddress.parse("other@100.101.102.103")))
    }
}
