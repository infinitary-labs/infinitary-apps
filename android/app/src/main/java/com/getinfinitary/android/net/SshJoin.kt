package com.getinfinitary.android.net

import com.getinfinitary.android.R
import com.trilead.ssh2.Connection
import com.trilead.ssh2.ServerHostKeyVerifier
import java.io.IOException
import java.security.MessageDigest
import java.util.Base64
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout

/**
 * Joining a computer by its address (docs/android.md, "Joining by its address"): the phone signs in over SSH to the
 * computer's Remote Login, runs one fixed command there that asks the open Infinitary for a one-use link, and joins with
 * that link as with a scanned code. SSH carries only the joining; every connection after it is the pinned one.
 * The rules follow the iPhone's `SSHJoin.swift`: the computer's key is asked once, by its fingerprint, and a different key
 * later stops the join before anything is sent.
 */

/** The address its person typed, such as `kun@studio`, and the port, 22 unless said. */
class SshAddress private constructor(val user: String, val host: String, val port: Int) {
    /** Where the phone keeps its yes to this computer's key. */
    val trustName: String get() = "$dialHost:$port"

    /** The host as a pinned address names it, with an IPv6 literal in brackets. */
    val dialHost: String get() = if (host.contains(':')) "[$host]" else host

    companion object {
        // One account name and one host: nothing an option or a shell could read as more.
        private val userPattern = Regex("^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$")
        private val hostPattern = Regex("^(?:[0-9a-fA-F:.]{2,45}|[a-zA-Z0-9][a-zA-Z0-9.-]{0,252})$")

        fun parse(text: String, port: String = ""): SshAddress {
            val parts = text.trim().split('@')
            if (parts.size != 2) throw SshJoinError(SshJoinError.Kind.Address)
            var host = parts[1]
            if (host.startsWith('[') && host.endsWith(']')) host = host.substring(1, host.length - 1)
            if (!userPattern.matches(parts[0]) || !hostPattern.matches(host)) throw SshJoinError(SshJoinError.Kind.Address)
            val typed = port.trim()
            val number = if (typed.isEmpty()) 22 else typed.toIntOrNull()
            if (number == null || number !in 1..65535) throw SshJoinError(SshJoinError.Kind.Port)
            return SshAddress(parts[0], host, number)
        }
    }
}

/** A computer's SSH key, as OpenSSH writes it (`type base64`), and the fingerprint people compare. */
data class HostKey(val line: String) {
    /** `SHA256:` and the unpadded base64 of the key's own bytes, as `ssh-keygen -l` prints it. */
    val fingerprint: String
        get() {
            val blob = line.split(' ').getOrNull(1)?.let { runCatching { Base64.getDecoder().decode(it) }.getOrNull() } ?: ByteArray(0)
            return "SHA256:" + Base64.getEncoder().withoutPadding().encodeToString(MessageDigest.getInstance("SHA-256").digest(blob))
        }

    companion object {
        fun of(algorithm: String, blob: ByteArray) = HostKey("$algorithm ${Base64.getEncoder().encodeToString(blob)}")
    }
}

/** The computers' keys this phone said yes to, by address and port: a saved yes, never a secret. */
data class TrustedHomes(val keys: Map<String, HostKey> = emptyMap()) {
    fun key(address: SshAddress): HostKey? = keys[address.trustName]
    fun trusting(key: HostKey, address: SshAddress) = TrustedHomes(keys + (address.trustName to key))
}

/** Why a sign-in did not go through; [kind]'s words are catalog words that name `{host}` where they have one. */
class SshJoinError(val kind: Kind, val host: String = "", val key: HostKey? = null, val takesPassword: Boolean = false) : Exception(kind.name) {
    enum class Kind(val words: Int) {
        Address(R.string.phoneSshJoinAddressInvalid), Port(R.string.phoneSshJoinPortInvalid),
        NotReached(R.string.phoneSshJoinNotReached), LoginOff(R.string.phoneSshJoinLoginOff),
        /** First sight of this computer's key: the phone asks its person and sends nothing until then. */
        UnknownHost(R.string.phoneSshJoinUnknownHost), HostChanged(R.string.phoneSshJoinHostChanged),
        KeyRefused(R.string.phoneSshJoinKeyRefused), WrongPassword(R.string.phoneSshJoinWrongPassword),
        NotOpen(R.string.phoneSshJoinNotOpen), TooOld(R.string.phoneSshJoinComputerTooOld), NoCurl(R.string.phoneSshJoinNoCurl),
        NoLink(R.string.phoneSshJoinNoLink), PhoneTooOld(R.string.phoneSshJoinPhoneTooOld), Failed(R.string.phoneSshJoinFailed),
        KeyStorage(R.string.phoneSSHKeyStorageFailed), KeepFailed(R.string.phoneModelKeepFingerprintFailed),
    }

    /** The catalog word for this failure; a refused key that cannot be placed by a password says so. */
    val words: Int get() = if (kind == Kind.KeyRefused && !takesPassword) R.string.phoneSshJoinKeyRefusedNoPassword else kind.words

    companion object {
        fun unknownHost(key: HostKey) = SshJoinError(Kind.UnknownHost, key = key)
    }
}

/**
 * Answers the computer's key as it is presented: the one this phone trusted goes on; any other is said and refused,
 * before the phone signs in or sends anything.
 */
class HostCheck(private val trusted: HostKey?) : ServerHostKeyVerifier {
    @Volatile var unknown: HostKey? = null
        private set
    @Volatile var changed = false
        private set

    override fun verifyServerHostKey(hostname: String, port: Int, serverHostKeyAlgorithm: String, serverHostKey: ByteArray): Boolean {
        val seen = HostKey.of(serverHostKeyAlgorithm, serverHostKey)
        if (trusted == null) { unknown = seen; return false }
        if (trusted != seen) { changed = true; return false }
        return true
    }
}

/** What the phone's sign-in uses: its own key, or a password typed once to let that key in. */
sealed interface SshSignIn {
    class Key(val key: PhoneSshKey) : SshSignIn
    class Password(val password: String) : SshSignIn
}

/** What the open computer's door answered to the fixed command (`PhoneSshCommand`). */
object SshJoin {
    private const val MAX_OUTPUT = 64 * 1024

    /** Lets the phone's key in with the password, typed once: the one command it signs in for. */
    suspend fun placeKey(address: SshAddress, trusted: HostKey?, key: PhoneSshKey, password: String) {
        val said = run(address, trusted, SshSignIn.Password(password), PhoneSshCommand.PLACE_KEY + " '" + key.line + "'")
        if (answer(said) != PhoneSshCommand.PLACED.split(' ').drop(1)) throw SshJoinError(SshJoinError.Kind.Failed, address.host)
    }

    /** Asks the open Infinitary there for a one-use phone link, signed in with the phone's key; the typed address goes first. */
    suspend fun link(address: SshAddress, trusted: HostKey?, key: PhoneSshKey): JoinLink {
        val words = answer(run(address, trusted, SshSignIn.Key(key), PhoneSshCommand.LINK))
        val host = address.host
        val version = words.firstOrNull() ?: throw SshJoinError(SshJoinError.Kind.TooOld, host)
        if (version != PhoneSshCommand.VERSION) throw SshJoinError(SshJoinError.Kind.PhoneTooOld, host)
        return when (words.getOrNull(1)) {
            "link" -> {
                val text = words.getOrNull(2) ?: throw SshJoinError(SshJoinError.Kind.Failed, host)
                val link = JoinLink.parse(text, R.string.phoneJoinLinkDamaged, R.string.phoneJoinLinkUnsupported)
                link.trying(link.typedAddress(host, R.string.phoneJoinLinkDamaged))
            }
            "none" -> throw SshJoinError(when (words.getOrNull(2)) {
                PhoneSshCommand.NOT_OPEN -> SshJoinError.Kind.NotOpen
                PhoneSshCommand.TOO_OLD -> SshJoinError.Kind.TooOld
                PhoneSshCommand.NO_CURL -> SshJoinError.Kind.NoCurl
                else -> SshJoinError.Kind.NoLink
            }, host)
            else -> throw SshJoinError(SshJoinError.Kind.Failed, host)
        }
    }

    /** The words after the header on the last line naming it; a login shell may print more. */
    fun answer(said: String): List<String> {
        val line = said.lines().lastOrNull { it.startsWith(PhoneSshCommand.HEADER + " ") } ?: return emptyList()
        return line.trim().split(' ').drop(1)
    }

    /** One SSH sign-in that runs one command and answers what it printed. */
    private suspend fun run(address: SshAddress, trusted: HostKey?, signIn: SshSignIn, command: String): String = withContext(Dispatchers.IO) {
        val host = address.host
        val check = HostCheck(trusted)
        val connection = Connection(host, address.port)
        try {
            // The fixed commands answer in seconds; a computer that holds the sign-in open is let go.
            withTimeout(60_000) { coroutineScope {
                // Cancelling the join, or the limit above, closes the connection, which ends whatever it is blocked on.
                val watch = launch { try { awaitCancellation() } finally { connection.close() } }
                try {
                try {
                    connection.connect(check, 10_000, 10_000)
                } catch (error: IOException) {
                    check.unknown?.let { throw SshJoinError.unknownHost(it) }
                    if (check.changed) throw SshJoinError(SshJoinError.Kind.HostChanged, host)
                    throw SshJoinError(if (refusedConnecting(error)) SshJoinError.Kind.LoginOff else SshJoinError.Kind.NotReached, host)
                }
                signInWith(connection, address, signIn)
                try {
                    val session = connection.openSession()
                    session.execCommand(command)
                    val said = java.io.ByteArrayOutputStream()
                    val buffer = ByteArray(4096)
                    while (true) {
                        val count = session.stdout.read(buffer)
                        if (count < 0) break
                        said.write(buffer, 0, count)
                        if (said.size() > MAX_OUTPUT) throw SshJoinError(SshJoinError.Kind.Failed, host)
                    }
                    said.toString(Charsets.UTF_8)
                } catch (error: IOException) {
                    throw SshJoinError(SshJoinError.Kind.Failed, host)
                }
                } finally { watch.cancel() }
            } }
        } catch (error: TimeoutCancellationException) {
            throw SshJoinError(SshJoinError.Kind.Failed, host)
        } catch (error: CancellationException) {
            throw error
        } catch (error: SshJoinError) {
            throw error
        } catch (error: Exception) {
            throw SshJoinError(SshJoinError.Kind.Failed, host)
        } finally {
            connection.close()
        }
    }

    /** Offers one way in, once: the phone's key, or the password. A refusal keeps the ways the computer says it still takes. */
    private fun signInWith(connection: Connection, address: SshAddress, signIn: SshSignIn) {
        val host = address.host
        val methods = try { connection.getRemainingAuthMethods(address.user).toList() } catch (_: IOException) { throw SshJoinError(SshJoinError.Kind.Failed, host) }
        when (signIn) {
            is SshSignIn.Key -> {
                val takesPassword = "password" in methods
                if ("publickey" !in methods) throw SshJoinError(SshJoinError.Kind.KeyRefused, host, takesPassword = takesPassword)
                val accepted = try { connection.authenticateWithPublicKey(address.user, signIn.key.proxy()) } catch (_: IOException) { false }
                if (!accepted) throw SshJoinError(SshJoinError.Kind.KeyRefused, host, takesPassword = takesPassword)
            }
            is SshSignIn.Password -> {
                if ("password" !in methods) throw SshJoinError(SshJoinError.Kind.WrongPassword, host)
                val accepted = try { connection.authenticateWithPassword(address.user, signIn.password) } catch (_: IOException) { false }
                if (!accepted) throw SshJoinError(SshJoinError.Kind.WrongPassword, host)
            }
        }
    }

    private fun refusedConnecting(error: Throwable): Boolean =
        generateSequence(error) { it.cause }.take(6).any { it is java.net.ConnectException && it.message?.contains("refused", ignoreCase = true) == true }
}
