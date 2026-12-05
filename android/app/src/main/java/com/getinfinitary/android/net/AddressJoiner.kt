package com.getinfinitary.android.net

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.getinfinitary.android.R
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/** Where the sheet is: signing in, asking for the computer's fingerprint, asking for a password, or stopped with a problem. */
sealed interface AddressStep {
    data object Working : AddressStep
    data class Trust(val key: HostKey) : AddressStep
    data class KeyRefused(val takesPassword: Boolean) : AddressStep
    data object Stopped : AddressStep
}

/** A problem as the sheet shows it: a catalog word naming `{host}` where it has one. */
data class AddressProblem(val words: Int, val host: String)

data class AddressJoin(val address: SshAddress, val step: AddressStep, val problem: AddressProblem? = null)

/** Where the phone keeps its yes to each computer's key. */
interface TrustStore {
    var homes: TrustedHomes
}

/**
 * Join by its address, step by step (the iPhone's `AddressJoin` in `PhoneModel.swift`). It signs in with the phone's own
 * key; a computer's key it has not seen is asked first, by its fingerprint, and sends nothing until the person says yes;
 * a key that differs from the one trusted stops the join. A password, typed once, only places the phone's key and is
 * kept nowhere. The link the computer answers is never shown: the phone joins with it at once.
 */
class AddressJoiner(
    private val scope: CoroutineScope,
    private val store: TrustStore,
    private val key: () -> PhoneSshKey,
    private val askLink: suspend (SshAddress, HostKey?, PhoneSshKey) -> JoinLink,
    private val placeKey: suspend (SshAddress, HostKey?, PhoneSshKey, String) -> Unit,
    private val joinWith: suspend (JoinLink) -> JoinedMac,
    private val onJoined: (JoinedMac) -> Unit,
) {
    var current by mutableStateOf<AddressJoin?>(null)
        private set

    /** The first problem, before any sign-in: an address or port the person typed that no sign-in could use. */
    var typingProblem by mutableStateOf<Int?>(null)
        private set

    private var running: Job? = null
    private var attempt = 0

    /** The phone's public key line, for a computer that takes no password, once the sheet needs it. */
    var keyLine by mutableStateOf<String?>(null)
        private set

    fun join(text: String, port: String) {
        if (running?.isActive == true) return
        typingProblem = null
        val address = try { SshAddress.parse(text, port) } catch (error: SshJoinError) {
            typingProblem = error.words; return
        }
        current = AddressJoin(address, AddressStep.Working)
        askForLink()
    }

    /** The person said this is their computer: keep the yes, then sign in. */
    fun trust() {
        val join = current ?: return
        val step = join.step as? AddressStep.Trust ?: return
        try { store.homes = store.homes.trusting(step.key, join.address) } catch (_: Exception) {
            current = join.copy(problem = AddressProblem(SshJoinError.Kind.KeepFailed.words, join.address.host)); return
        }
        askForLink()
    }

    /** Lets the phone's key in with the password, typed once, then signs in with the key. */
    fun sendPassword(password: String) {
        val join = current ?: return
        if (join.step != AddressStep.KeyRefused(true) || running?.isActive == true || password.isEmpty()) return
        current = join.copy(step = AddressStep.Working, problem = null)
        val mine = ++attempt
        running = scope.launch {
            var placed = false
            try {
                placeKey(join.address, store.homes.key(join.address), key(), password)
                placed = true
            } catch (error: CancellationException) { throw error } catch (error: Exception) {
                if (mine == attempt) current = join.copy(step = AddressStep.KeyRefused(true), problem = problemOf(error, join.address))
            } finally {
                if (mine == attempt) running = null
            }
            if (placed && mine == attempt) askForLink()
        }
    }

    fun tryAgain() { if (current != null) askForLink() }

    fun cancel() { running?.cancel(); running = null; current = null; keyLine = null; attempt++ }

    private fun askForLink() {
        val join = current ?: return
        if (running?.isActive == true) return
        current = join.copy(step = AddressStep.Working, problem = null)
        val mine = ++attempt
        running = scope.launch {
            try {
                val link = askLink(join.address, store.homes.key(join.address), key())
                if (mine != attempt) return@launch
                // The link is never shown: the phone joins with it at once, the typed address first. A failure there is the
                // join's own, as a scanned code's is, so the sheet stays and says it.
                val joined = joinWith(link)
                if (mine != attempt) return@launch
                current = null; keyLine = null
                onJoined(joined)
            } catch (error: CancellationException) { throw error } catch (error: Exception) {
                if (mine != attempt) return@launch
                val failure = error as? SshJoinError
                when (failure?.kind) {
                    SshJoinError.Kind.UnknownHost -> current = join.copy(step = AddressStep.Trust(failure.key!!))
                    SshJoinError.Kind.KeyRefused -> {
                        current = join.copy(step = AddressStep.KeyRefused(failure.takesPassword))
                        keyLine = runCatching { key().line }.getOrNull()
                    }
                    else -> current = join.copy(step = AddressStep.Stopped, problem = problemOf(error, join.address))
                }
            } finally {
                if (mine == attempt) running = null
            }
        }
    }

    private fun problemOf(error: Throwable, address: SshAddress): AddressProblem = when (error) {
        is SshJoinError -> AddressProblem(error.words, error.host.ifEmpty { address.host })
        is PhoneError -> AddressProblem(error.words, address.host)
        else -> AddressProblem(SshJoinError.Kind.Failed.words, address.host)
    }
}
