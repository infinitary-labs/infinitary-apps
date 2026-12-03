package com.getinfinitary.android.net

import com.getinfinitary.android.R
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/**
 * Join by its address, the goal's typed address: an account and a computer as the iPhone's `SSHAddress` reads them
 * (SSHJoin.swift), with the Mac's Tailscale address as one more host. Nothing an option or a shell could read as more is let in.
 */
@RunWith(RobolectricTestRunner::class)
class SshAddressTest {
    private fun refusal(text: String, port: String = ""): SshJoinError.Kind {
        try { SshAddress.parse(text, port) } catch (error: SshJoinError) { return error.kind }
        fail("Expected the address to be refused: $text $port")
        return SshJoinError.Kind.Failed
    }

    @Test
    fun readsAnAccountAndAComputerAtPort22() {
        val address = SshAddress.parse("  kun@studio.local \n")
        assertEquals("kun", address.user)
        assertEquals("studio.local", address.host)
        assertEquals(22, address.port)
        assertEquals("studio.local:22", address.trustName)
    }

    @Test
    fun readsTheMacsTailscaleAddressAndMagicDnsName() {
        assertEquals("100.101.102.103:22", SshAddress.parse("kun@100.101.102.103").trustName)
        assertEquals("macbook-pro.tail1a2b3.ts.net:2222", SshAddress.parse("kun@macbook-pro.tail1a2b3.ts.net", "2222").trustName)
    }

    @Test
    fun bracketsAnIpv6HostOnlyWhereAnAddressNeedsThem() {
        val address = SshAddress.parse("kun@[fd7a:115c:a1e0::1]", "22")
        assertEquals("fd7a:115c:a1e0::1", address.host)
        assertEquals("[fd7a:115c:a1e0::1]", address.dialHost)
        assertEquals("[fd7a:115c:a1e0::1]:22", address.trustName)
    }

    @Test
    fun refusesWhatIsNotOneAccountAndOneComputer() {
        assertEquals(SshJoinError.Kind.Address, refusal("studio"))
        assertEquals(SshJoinError.Kind.Address, refusal("kun@studio@other"))
        assertEquals(SshJoinError.Kind.Address, refusal("-oProxyCommand=x@studio"))
        assertEquals(SshJoinError.Kind.Address, refusal("kun@studio;reboot"))
        assertEquals(SshJoinError.Kind.Address, refusal("kun@-studio"))
        assertEquals(SshJoinError.Kind.Address, refusal("kun smith@studio"))
        assertEquals(SshJoinError.Kind.Address, refusal("@studio"))
    }

    @Test
    fun refusesAPortOutsideOneToSixtyFiveThousand() {
        assertEquals(SshJoinError.Kind.Port, refusal("kun@studio", "0"))
        assertEquals(SshJoinError.Kind.Port, refusal("kun@studio", "65536"))
        assertEquals(SshJoinError.Kind.Port, refusal("kun@studio", "ssh"))
    }

    @Test
    fun saysEachRefusalInTheCatalogsWords() {
        assertEquals(R.string.phoneSshJoinAddressInvalid, SshJoinError(SshJoinError.Kind.Address).words)
        assertEquals(R.string.phoneSshJoinPortInvalid, SshJoinError(SshJoinError.Kind.Port).words)
        assertEquals(R.string.phoneSshJoinHostChanged, SshJoinError(SshJoinError.Kind.HostChanged, "studio").words)
        // A refused key that cannot be let in by a password says to copy the key, as the iPhone does.
        assertEquals(R.string.phoneSshJoinKeyRefused, SshJoinError(SshJoinError.Kind.KeyRefused, takesPassword = true).words)
        assertEquals(R.string.phoneSshJoinKeyRefusedNoPassword, SshJoinError(SshJoinError.Kind.KeyRefused, takesPassword = false).words)
    }

    @Test
    fun readsTheLastAnswerLineAComputersLoginShellLeftAmongOthers() {
        val said = "Last login: today\ninfinitary-phone-link 1 link infinitary://join?as=view\nbye\n"
        assertEquals(listOf("1", "link", "infinitary://join?as=view"), SshJoin.answer(said))
        assertEquals(emptyList<String>(), SshJoin.answer("Welcome\n"))
        assertNull(null)
    }
}
