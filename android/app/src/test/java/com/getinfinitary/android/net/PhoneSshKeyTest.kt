package com.getinfinitary.android.net

import java.io.ByteArrayInputStream
import java.io.DataInputStream
import java.math.BigInteger
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECPoint
import java.security.spec.ECPublicKeySpec
import java.security.AlgorithmParameters
import java.security.spec.ECParameterSpec
import java.util.Base64
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The phone's own SSH key: the line a person copies to their account, and the signature the computer checks. The expected
 * line is what OpenSSH's `ssh-keygen` wrote for a throwaway P-256 key, and the signature bytes are worked out by hand from
 * RFC 5656, never produced by the code under test.
 */
class PhoneSshKeyTest {
    private val sshKeygenLine = "ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBCG3/59HmHd1EwxjSsp4CT4olIPuQcObs3FNetUPX+ZYH+jAbfvd2M+AHUVkvTZyiGIgLXfPPNZ67H7ggTW2b4E="

    private fun publicKeyOf(line: String): ECPublicKey {
        val point = DataInputStream(ByteArrayInputStream(Base64.getDecoder().decode(line.split(' ')[1]))).let { input ->
            repeat(2) { ByteArray(input.readInt()).also(input::readFully) }
            ByteArray(input.readInt()).also(input::readFully)
        }
        val params = AlgorithmParameters.getInstance("EC").apply { init(ECGenParameterSpec("secp256r1")) }.getParameterSpec(ECParameterSpec::class.java)
        val x = BigInteger(1, point.copyOfRange(1, 33))
        val y = BigInteger(1, point.copyOfRange(33, 65))
        return KeyFactory.getInstance("EC").generatePublic(ECPublicKeySpec(ECPoint(x, y), params)) as ECPublicKey
    }

    @Test
    fun writesTheLineAnAuthorizedKeysFileHolds() {
        val unrelated = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
        val key = PhoneSshKey(unrelated.private, publicKeyOf(sshKeygenLine))
        assertEquals("$sshKeygenLine infinitary-phone", key.line)
    }

    @Test
    fun writesASignatureAsSshSendsIt() {
        // DER: SEQUENCE { INTEGER r (high bit set, so a zero byte leads), INTEGER s (short) }.
        val r = ByteArray(33).also { it[1] = 0x81.toByte(); it[32] = 0x05 }
        val s = byteArrayOf(0x01, 0x02)
        val der = byteArrayOf(0x30, (2 + r.size + 2 + s.size).toByte(), 0x02, r.size.toByte()) + r + byteArrayOf(0x02, s.size.toByte()) + s
        val expectedInner = int(r.size) + r + int(s.size) + s
        val expected = int(19) + "ecdsa-sha2-nistp256".toByteArray() + int(expectedInner.size) + expectedInner
        assertTrue(expected.contentEquals(SshWire.signature(der)))
    }

    private fun int(value: Int) = byteArrayOf((value ushr 24).toByte(), (value ushr 16).toByte(), (value ushr 8).toByte(), value.toByte())
}
