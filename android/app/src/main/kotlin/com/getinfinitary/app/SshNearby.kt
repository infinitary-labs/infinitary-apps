package com.getinfinitary.app

import android.content.Context
import java.net.Inet4Address
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.Socket
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/** A computer on this network that takes a sign-in, announced with Remote Login on or answering the sweep. */
data class SshComputer(val name: String, val host: String, val port: Int, val swept: Boolean = false) {
    val id: String get() = "$host:$port"
}

/**
 * Join by its address lists the computers on this network with Remote Login on (`_ssh._tcp`), as the Mac's own By its
 * address list does, while its sheet shows the address fields. Only on the person's yes does it also try each address
 * on this phone's own private network for a sign-in banner. Like Nearby on the first screen, it says where to try, never
 * who to trust: the sign-in still asks about the computer's fingerprint.
 */
class SshNearby(context: Context, private val scope: CoroutineScope) {
    sealed interface Sweep {
        data object Idle : Sweep
        data class Sweeping(val addresses: Int) : Sweep
        data object Done : Sweep
        data object NoNetwork : Sweep
    }

    /** What a journey names in place of the network: one announced computer and the addresses a sweep tries. */
    class StandIn(val announced: List<SshComputer>, val sweep: List<Pair<String, Int>>)

    private val announcing = NearbyComputers(context, SERVICE, LIMIT)
    private val announced = MutableStateFlow<List<SshComputer>>(emptyList())
    private val answered = MutableStateFlow<List<SshComputer>>(emptyList())
    private val _sweep = MutableStateFlow<Sweep>(Sweep.Idle)
    val sweep: StateFlow<Sweep> = _sweep.asStateFlow()
    /** Whether the phone could not look; the person can still type an address. */
    val refused: StateFlow<Boolean> = announcing.refused
    private var sweeping: Job? = null
    private var listening: Job? = null

    /** Announced computers first, then each swept address no announcement already names. */
    val computers: StateFlow<List<SshComputer>> = combine(announced, answered) { shown, swept ->
        val hosts = shown.map { it.host }.toSet()
        shown + swept.filter { it.host !in hosts }
    }.stateIn(scope, SharingStarted.Eagerly, emptyList())

    fun start() {
        val standIn = standIn
        if (standIn != null) { announced.value = standIn.announced; return }
        announcing.start()
        listening?.cancel()
        listening = scope.launch {
            announcing.found.collect { found -> announced.value = found.map { SshComputer(it.name, it.host, it.port) } }
        }
    }

    fun stop() {
        announcing.stop()
        listening?.cancel(); listening = null
        sweeping?.cancel(); sweeping = null
        announced.value = emptyList(); answered.value = emptyList()
        _sweep.value = Sweep.Idle
    }

    /** The person said yes: try each address on this phone's own private network for a sign-in banner. */
    @OptIn(ExperimentalCoroutinesApi::class)
    fun sweepNetwork() {
        if (sweeping != null || _sweep.value == Sweep.Done) return
        val targets = standIn?.sweep ?: localAddresses().map { it to 22 }
        if (targets.isEmpty()) { _sweep.value = Sweep.NoNetwork; return }
        _sweep.value = Sweep.Sweeping(targets.size)
        sweeping = scope.launch {
            // A few at a time, so the sweep stays a gentle one on someone's network.
            val gentle = Semaphore(AT_ONCE)
            val tries = targets.map { (host, port) ->
                launch {
                    val answers = gentle.withPermit { withContext(Dispatchers.IO) { answersSignIn(host, port) } }
                    if (answers) answered.value = (answered.value + SshComputer(host, host, port, swept = true)).sortedBy { it.host }
                }
            }
            tries.forEach { it.join() }
            sweeping = null
            _sweep.value = Sweep.Done
        }
    }

    /** Whether an address answers on its port with an SSH banner (`SSH-`) within a few seconds. */
    private suspend fun answersSignIn(host: String, port: Int): Boolean = withTimeoutOrNull(ANSWER_MS) {
        runCatching {
            Socket().use { socket ->
                socket.connect(InetSocketAddress(host, port), CONNECT_MS)
                socket.soTimeout = ANSWER_MS.toInt()
                val banner = ByteArray(4)
                var read = 0
                while (read < 4) {
                    val count = socket.getInputStream().read(banner, read, 4 - read)
                    if (count < 0) break
                    read += count
                }
                read == 4 && String(banner, Charsets.US_ASCII) == "SSH-"
            }
        }.getOrDefault(false)
    } ?: false

    /** The other addresses of this phone's own private IPv4 network, at most the 254 around it. */
    private fun localAddresses(): List<String> {
        val interfaces = runCatching { NetworkInterface.getNetworkInterfaces()?.toList().orEmpty() }.getOrDefault(emptyList())
        for (face in interfaces) {
            if (!runCatching { face.isUp && !face.isLoopback }.getOrDefault(false)) continue
            for (entry in face.interfaceAddresses) {
                val address = entry.address as? Inet4Address ?: continue
                val own = address.address.fold(0L) { value, byte -> (value shl 8) or (byte.toLong() and 0xFF) }
                // Only a private network: 10/8, 172.16/12 and 192.168/16.
                if (own shr 24 != 10L && own shr 20 != 0xAC1L && own shr 16 != 0xC0A8L) continue
                val prefix = entry.networkPrefixLength.toInt().coerceIn(24, 32)
                val mask = (0xFFFFFFFFL shl (32 - prefix)) and 0xFFFFFFFFL
                val network = own and mask
                val broadcast = network or (mask.inv() and 0xFFFFFFFFL)
                if (broadcast <= network + 1) continue
                return ((network + 1) until broadcast).filter { it != own }
                    .map { "${it shr 24 and 0xFF}.${it shr 16 and 0xFF}.${it shr 8 and 0xFF}.${it and 0xFF}" }
            }
        }
        return emptyList()
    }

    companion object {
        /** Set by a journey before the app starts; null on every phone a person holds. */
        @Volatile var standIn: StandIn? = null

        private const val SERVICE = "_ssh._tcp."
        private const val LIMIT = 32
        private const val AT_ONCE = 24
        private const val CONNECT_MS = 2_000
        private const val ANSWER_MS = 3_000L
    }
}
