package com.getinfinitary.android.net

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import com.trilead.ssh2.auth.SignatureProxy
import java.io.ByteArrayOutputStream
import java.io.DataOutputStream
import java.io.IOException
import java.math.BigInteger
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.util.Base64

/**
 * The key this phone signs in to its computer with over SSH (the iPhone's `PhoneSSHKey.swift`): a P-256 key made on this
 * phone, kept in the Android Keystore and never exported, so only its public line is ever shown or sent. It is a key of
 * its own, never the one the phone shows in TLS.
 */
class PhoneSshKey(private val privateKey: PrivateKey, private val publicKey: ECPublicKey) {
    /** The key's public line, as the computer's `authorized_keys` holds it. */
    val line: String get() = "$FORMAT ${Base64.getEncoder().encodeToString(blob())} $COMMENT"

    private fun blob(): ByteArray = SshWire.join(FORMAT.toByteArray(), CURVE.toByteArray(), SshWire.point(publicKey))

    /** What sshlib asks to sign the sign-in with: the Keystore signs, and the answer is written as SSH writes it. */
    fun proxy() = object : SignatureProxy(publicKey) {
        override fun sign(message: ByteArray, hashAlgorithm: String): ByteArray {
            if (hashAlgorithm != SHA256) throw IOException("This key signs with SHA-256 only")
            return try {
                val signer = Signature.getInstance("SHA256withECDSA")
                signer.initSign(privateKey)
                signer.update(message)
                SshWire.signature(signer.sign())
            } catch (error: java.security.GeneralSecurityException) {
                throw IOException(error)
            }
        }
    }

    companion object {
        const val FORMAT = "ecdsa-sha2-nistp256"
        const val CURVE = "nistp256"
        const val COMMENT = "infinitary-phone"
        private const val SHA256 = "SHA-256"
        private const val ALIAS = "com.getinfinitary.android.phone-ssh-key"

        fun loadOrCreate(): PhoneSshKey = try {
            val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            if (!store.containsAlias(ALIAS)) {
                val generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore")
                generator.initialize(
                    KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN)
                        .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                        .setDigests(KeyProperties.DIGEST_SHA256)
                        .build()
                )
                generator.generateKeyPair()
            }
            val entry = store.getEntry(ALIAS, null) as KeyStore.PrivateKeyEntry
            PhoneSshKey(entry.privateKey, entry.certificate.publicKey as ECPublicKey)
        } catch (error: java.security.GeneralSecurityException) {
            throw SshJoinError(SshJoinError.Kind.KeyStorage)
        }
    }
}

/** SSH's wire forms (RFC 4251, 4253 and 5656) for a P-256 key and its signature. */
object SshWire {
    /** A string: its length as four bytes, then its bytes. */
    fun string(bytes: ByteArray): ByteArray = ByteArrayOutputStream().also { out ->
        DataOutputStream(out).apply { writeInt(bytes.size); write(bytes) }
    }.toByteArray()

    fun join(vararg parts: ByteArray): ByteArray = ByteArrayOutputStream().also { out -> parts.forEach { out.write(string(it)) } }.toByteArray()

    /** The key's point as SEC 1 writes it, uncompressed: 0x04, then X and Y at 32 bytes each. */
    fun point(key: ECPublicKey): ByteArray {
        fun fixed(value: BigInteger): ByteArray {
            val raw = value.toByteArray().let { if (it.size > 1 && it[0] == 0.toByte()) it.copyOfRange(1, it.size) else it }
            return ByteArray(32 - raw.size) + raw
        }
        return byteArrayOf(4) + fixed(key.w.affineX) + fixed(key.w.affineY)
    }

    /**
     * A Java ECDSA signature (DER: a sequence of r and s) as SSH sends it: the key format, then one string that holds r
     * and s as two multiple-precision integers (an integer is a string of its two's-complement bytes).
     */
    fun signature(der: ByteArray): ByteArray {
        var at = 0
        fun length(): Int {
            val first = der[at++].toInt() and 0xFF
            if (first < 0x80) return first
            var size = 0
            repeat(first and 0x7F) { size = size shl 8 or (der[at++].toInt() and 0xFF) }
            return size
        }
        fun integer(): ByteArray {
            if (der[at++].toInt() != 0x02) throw IOException("Not a signature")
            val size = length()
            return der.copyOfRange(at, at + size).also { at += size }
        }
        if (der.isEmpty() || der[at++].toInt() != 0x30) throw IOException("Not a signature")
        length()
        val r = integer()
        val s = integer()
        return join(PhoneSshKey.FORMAT.toByteArray(), join(r, s))
    }
}
