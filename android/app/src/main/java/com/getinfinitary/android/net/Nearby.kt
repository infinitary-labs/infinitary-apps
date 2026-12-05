package com.getinfinitary.android.net

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.net.Inet4Address
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.Socket
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext

/** A computer on this network that takes a sign-in, announced with Remote Login on or answering the sweep. */
data class NearbyComputer(val name: String, val host: String, val port: Int, val swept: Boolean = false) {
    val id: String get() = "$host:$port"
}

/** What the sweep of this network is doing. */
sealed interface Sweep {
    data object Idle : Sweep
    data class Sweeping(val addresses: Int) : Sweep
    data object Done : Sweep
    data object NoNetwork : Sweep
}

/** The rules of the list: which announced and answered computers show, and which addresses the sweep tries. */
object NearbyRules {
    /** Announced computers first, then each swept address no announcement already resolved to. */
    fun merged(announced: List<NearbyComputer>, answered: List<NearbyComputer>, announcedAddresses: Set<String>): List<NearbyComputer> {
        val ids = announced.map { it.id }.toSet()
        return announced + answered.filter { it.host !in announcedAddresses && it.id !in ids }
    }

    /** The other addresses of a phone's own private IPv4 network, at most the 254 around it (10/8, 172.16/12 and 192.168/16). */
    fun sweepTargets(own: Int, prefix: Int): List<String> {
        val private = own ushr 24 == 10 || own ushr 20 == 0xAC1 || own ushr 16 == 0xC0A8
        if (!private) return emptyList()
        val mask = (-1 shl (32 - prefix.coerceIn(24, 30))).let { it }
        val network = own and mask
        val broadcast = network or mask.inv()
        if (broadcast - network <= 1) return emptyList()
        return (network + 1 until broadcast).filter { it != own }.map { text(it) }
    }

    fun text(value: Int) = "${value ushr 24}.${value ushr 16 and 0xFF}.${value ushr 8 and 0xFF}.${value and 0xFF}"

    /** Whether the bytes an address answered with begin an SSH banner. */
    fun isBanner(bytes: ByteArray, count: Int) = count >= 4 && String(bytes, 0, 4, Charsets.US_ASCII) == "SSH-"
}

/**
 * Join by its address lists the computers on this network with Remote Login on (`_ssh._tcp`) while its sheet is open
 * (the iPhone's `NearbyComputers.swift`). Only on the person's yes does it also try each address on this network for a
 * sign-in banner. It says where to try, never who to trust: the sign-in still asks for the fingerprint.
 */
class NearbyComputers(private val context: Context, private val scope: CoroutineScope) {
    var failed by mutableStateOf(false)
        private set
    var sweep by mutableStateOf<Sweep>(Sweep.Idle)
        private set
    private var announced by mutableStateOf(emptyList<NearbyComputer>())
    private var answered by mutableStateOf(emptyList<NearbyComputer>())
    private var announcedAddresses = emptySet<String>()
    private val manager = context.getSystemService(Context.NSD_SERVICE) as NsdManager
    private var listener: NsdManager.DiscoveryListener? = null
    private val resolving = java.util.ArrayDeque<NsdServiceInfo>()
    private var resolveBusy = false
    private var sweeping: Job? = null

    val computers: List<NearbyComputer> get() = NearbyRules.merged(announced, answered, announcedAddresses)

    fun start() {
        if (listener != null) return
        val found = object : NsdManager.DiscoveryListener {
            override fun onDiscoveryStarted(serviceType: String) { failed = false }
            override fun onServiceFound(service: NsdServiceInfo) {
                if (service.serviceName.isEmpty() || service.serviceName.length > 64) return
                scope.launch { resolve(service) }
            }
            override fun onServiceLost(service: NsdServiceInfo) {
                scope.launch { announced = announced.filterNot { it.name == service.serviceName } }
            }
            override fun onDiscoveryStopped(serviceType: String) {}
            override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) { scope.launch { failed = true }; listener = null }
            override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {}
        }
        listener = found
        runCatching { manager.discoverServices("_ssh._tcp", NsdManager.PROTOCOL_DNS_SD, found) }.onFailure { failed = true; listener = null }
    }

    fun stop() {
        listener?.let { runCatching { manager.stopServiceDiscovery(it) } }
        listener = null
        sweeping?.cancel(); sweeping = null
        resolving.clear()
        announced = emptyList(); answered = emptyList(); announcedAddresses = emptySet(); sweep = Sweep.Idle
    }

    /** One resolution at a time, which older Androids require. */
    private fun resolve(service: NsdServiceInfo) {
        if (announced.size + resolving.size >= 32) return
        resolving.add(service)
        resolveNext()
    }

    @Suppress("DEPRECATION")
    private fun resolveNext() {
        if (resolveBusy) return
        val next = resolving.poll() ?: return
        resolveBusy = true
        runCatching {
            manager.resolveService(next, object : NsdManager.ResolveListener {
                override fun onResolveFailed(serviceInfo: NsdServiceInfo, errorCode: Int) { scope.launch { resolveBusy = false; resolveNext() } }
                override fun onServiceResolved(serviceInfo: NsdServiceInfo) {
                    scope.launch {
                        resolveBusy = false
                        val address = serviceInfo.host?.hostAddress?.substringBefore('%')
                        if (address != null && serviceInfo.port > 0 && listener != null) {
                            val computer = NearbyComputer(serviceInfo.serviceName, address, serviceInfo.port)
                            announced = (announced.filterNot { it.name == computer.name } + computer).sortedBy { it.name.lowercase() }
                            announcedAddresses = announced.map { it.host }.toSet()
                        }
                        resolveNext()
                    }
                }
            })
        }.onFailure { resolveBusy = false }
    }

    /** The person said yes: try each address on this phone's own private network for a sign-in banner. */
    fun sweepNetwork(targets: List<Pair<String, Int>> = localTargets()) {
        if (sweeping != null || sweep == Sweep.Done) return
        if (targets.isEmpty()) { sweep = Sweep.NoNetwork; return }
        sweep = Sweep.Sweeping(targets.size)
        sweeping = scope.launch {
            // A few at a time, so the sweep stays a gentle one on someone's network.
            val limit = Semaphore(24)
            coroutineScope {
                targets.map { (host, port) ->
                    async(Dispatchers.IO) {
                        if (limit.withPermit { answersSignIn(host, port) }) withContext(Dispatchers.Main.immediate) {
                            answered = (answered + NearbyComputer(host, host, port, swept = true)).sortedBy { it.host }
                        }
                    }
                }.awaitAll()
            }
            sweeping = null; sweep = Sweep.Done
        }
    }

    private fun localTargets(): List<Pair<String, Int>> = runCatching {
        NetworkInterface.getNetworkInterfaces().toList().filter { it.isUp && !it.isLoopback && it.name.startsWith("wlan") || it.name.startsWith("eth") }
            .flatMap { it.interfaceAddresses }
            .filter { it.address is Inet4Address }
            .flatMap { NearbyRules.sweepTargets(it.address.address.fold(0) { value, byte -> value shl 8 or (byte.toInt() and 0xFF) }, it.networkPrefixLength.toInt()) }
            .distinct().map { it to 22 }
    }.getOrDefault(emptyList())

    /** Whether an address answers on its port with an SSH banner (`SSH-`), within a few seconds. */
    private fun answersSignIn(host: String, port: Int): Boolean = runCatching {
        Socket().use { socket ->
            socket.connect(InetSocketAddress(host, port), 2000)
            socket.soTimeout = 2000
            val bytes = ByteArray(255)
            NearbyRules.isBanner(bytes, socket.getInputStream().read(bytes))
        }
    }.getOrDefault(false)
}
