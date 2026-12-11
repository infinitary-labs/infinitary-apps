package com.getinfinitary.app

import android.content.Context
import android.content.pm.PackageManager
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import com.getinfinitary.kit.PhoneError
import com.getinfinitary.kit.PhoneMessages
import com.getinfinitary.kit.PhoneSshKey
import com.getinfinitary.kit.PhoneSshSigner
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec

/**
 * The phone's own SSH key, which a computer lets in for a join by its address (docs/android.md, "Joining by its
 * address"): a P-256 key made once in Android Keystore, in StrongBox where the phone has it, that signs there and never
 * leaves it. It is apart from the key a computer pins, so letting it into an account there grants nothing else.
 */
class PhoneSshKeys(private val context: Context) : PhoneSshSigner {
    private val store by lazy { KeyStore.getInstance(STORE).apply { load(null) } }

    override val publicKey: ECPublicKey get() = entry().certificate.publicKey as ECPublicKey

    override fun sign(data: ByteArray): ByteArray =
        Signature.getInstance("SHA256withECDSA").apply { initSign(entry().privateKey); update(data) }.sign()

    /** The key as SSH names it; a phone whose Keystore cannot make or read it says so in the sheet's words. */
    fun key(): PhoneSshKey = try {
        entry()
        PhoneSshKey(this)
    } catch (_: Exception) {
        throw PhoneError.Refused(PhoneMessages.`phoneSSHKeyStorageFailed`())
    }

    @Synchronized
    private fun entry(): KeyStore.PrivateKeyEntry =
        store.getEntry(ALIAS, null) as? KeyStore.PrivateKeyEntry ?: make().let { store.getEntry(ALIAS, null) as KeyStore.PrivateKeyEntry }

    private fun make() {
        val strong = context.packageManager.hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE)
        try {
            generate(strong)
        } catch (_: StrongBoxUnavailableException) {
            // A phone can name StrongBox and still refuse a key there; the phone's trusted environment holds it instead.
            generate(false)
        }
    }

    private fun generate(strongBox: Boolean) {
        val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN)
            .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
            // ecdsa-sha2-nistp256 signs SHA-256 of what SSH hands it (RFC 5656 6.2.1).
            .setDigests(KeyProperties.DIGEST_SHA256)
            .setIsStrongBoxBacked(strongBox)
            .build()
        KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, STORE).apply { initialize(spec) }.generateKeyPair()
    }

    private companion object {
        const val STORE = "AndroidKeyStore"
        const val ALIAS = "infinitary-phone-ssh"
    }
}
