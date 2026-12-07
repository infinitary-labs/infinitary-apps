package com.getinfinitary.android.net

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.getinfinitary.android.R
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject

/** Where the phone stands with its computer, as the iPhone's reach words name it. */
enum class Reach { Reaching, Live, OutOfReach }

/**
 * The phone's one connection to its computer (docs/connection.md): a hello as a view, then the reach it reports while the
 * computer answers. It speaks the contract the iPhone's ReadOnlySession speaks.
 */
class Session(private val context: Context, val mac: JoinedMac, private val onRemoved: () -> Unit) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val transport by lazy { PinnedTransport(mac.pin, pairing = false) }
    private var socket: WebSocket? = null
    private var loop: Job? = null
    private var nextId = 0
    private val pending = mutableMapOf<Int, CompletableDeferred<Any?>>()

    var reach by mutableStateOf(Reach.Reaching); private set
    var computerName by mutableStateOf(mac.name); private set
    /** Whether the computer was in reach on this connection's last turn, so its loss redials at once instead of backing off. */
    private var welcomed = false
    /** Which of the computer's routes the next dial takes; it moves on only after a dial that never reached the computer. */
    private var route = 0
    private var wake = CompletableDeferred<Unit>()
    private var network: ConnectivityManager.NetworkCallback? = null

    fun start() {
        loop?.cancel()
        watchNetwork()
        loop = scope.launch {
            var wait = 500L
            while (true) {
                val closed = CompletableDeferred<Unit>()
                reach = if (reach == Reach.Live) Reach.Reaching else reach
                open(closed)
                closed.await()
                failPending()
                if (!welcomed) route++
                wait = redialWait(welcomed, wait)
                reach = if (welcomed) Reach.Reaching else Reach.OutOfReach
                welcomed = false
                wake = CompletableDeferred()
                withTimeoutOrNull(wait) { wake.await() }
            }
        }
    }

    fun stop() {
        loop?.cancel(); loop = null
        network?.let { runCatching { context.getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(it) } }; network = null
        socket?.close(1000, null); socket = null
        failPending()
    }

    /**
     * The app came back to the front, or the network changed: out of reach, dial now; in reach, the kept connection must
     * answer a small read in [LOOK_MS] or it is cut and redialed, since a dead path may not have said so.
     */
    fun look() {
        if (reach != Reach.Live) { wake.complete(Unit); return }
        val kept = socket ?: return
        scope.launch {
            val answered = try {
                withTimeout(LOOK_MS) { invoke("inf:conversation:state", JSONArray()) }; true
            } catch (_: TimeoutCancellationException) { false } catch (_: PhoneError) { true }
            if (!answered && socket === kept) kept.cancel()
        }
    }

    private fun watchNetwork() {
        if (network != null) return
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) { scope.launch { look() } }
        }
        if (runCatching { context.getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(callback) }.isSuccess) network = callback
    }

    /** What a request waiting on the connection reads when it ends: the answer may have been made, so a change says so. */
    private fun failPending() {
        pending.values.forEach { it.completeExceptionally(PhoneError(R.string.phoneJoinUnconfirmed)) }
        pending.clear()
    }

    private suspend fun open(closed: CompletableDeferred<Unit>) {
        val address = routeAt(mac.addresses, route) ?: return closed.complete(Unit).let { }
        val request = runCatching { Request.Builder().url(transport.url(address, PinnedTransport.CONNECTION_PATH, websocket = true)).build() }
            .getOrElse { closed.complete(Unit); return }
        withContext(Dispatchers.IO) {
            socket = transport.client.newWebSocket(request, object : WebSocketListener() {
                private val parts = FrameParts()
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    webSocket.send(helloFrame(context.packageManager.getPackageInfo(context.packageName, 0).versionName.orEmpty()).toString())
                }
                override fun onMessage(webSocket: WebSocket, text: String) {
                    // A frame past one message arrives as a `parts` header then its pieces (src/core/connection/frameParts.ts).
                    val whole = runCatching { parts.read(text) }.getOrElse { webSocket.close(4400, null); return } ?: return
                    val frame = runCatching { JSONObject(whole) }.getOrElse { webSocket.close(4400, null); return }
                    scope.launch { if (socket === webSocket) hear(frame) }
                }
                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    webSocket.close(code, null)
                    if (code == 4401) scope.launch { onRemoved() }
                    closed.complete(Unit)
                }
                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) { closed.complete(Unit) }
                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) { closed.complete(Unit) }
            })
        }
    }

    private fun hear(frame: JSONObject) {
        when (frame.optString("t")) {
            "welcome" -> {
                frame.optString("name").takeIf { it.isNotEmpty() }?.let { computerName = it }
                welcomed = true
                reach = Reach.Live
            }
            "result" -> {
                val waiter = pending.remove(frame.optInt("id", -1)) ?: return
                if (frame.optBoolean("ok")) waiter.complete(frame.opt("value"))
                else waiter.completeExceptionally(PhoneError(R.string.phoneSessionChangeFailed, frame.optString("error")))
            }
            "unpaired" -> onRemoved()
        }
    }

    /** One request on the connection; the computer's answer, or a refusal naming why. */
    suspend fun invoke(channel: String, args: JSONArray): Any? {
        val open = socket ?: throw PhoneError(R.string.phoneJoinUnavailable)
        val id = ++nextId
        val waiter = CompletableDeferred<Any?>()
        pending[id] = waiter
        // A frame the closed socket refused never left, so this fails now, as unsent, instead of waiting out the read.
        if (!open.send(JSONObject().put("t", "invoke").put("id", id).put("channel", channel).put("args", args).toString())) {
            pending.remove(id)
            throw PhoneError(R.string.phoneJoinUnavailable)
        }
        return try { withTimeout(30_000) { waiter.await() } } finally { pending.remove(id) }
    }

    companion object {
        const val PROTOCOL_VERSION = "16.0.0"
        const val VIEW_FLOOR = 15
        /** How long a kept connection has to answer a small read when the app returns or the network changes. */
        const val LOOK_MS = 5_000L
        val deviceName: String get() = (Build.MODEL ?: "Android").trim().take(64).ifEmpty { "Android" }
    }
}

/**
 * The hello this phone opens with. The computer's list of systems has no Android (`deviceSystemSchema`), so the phone says
 * it is the one phone system the computer knows, `ios`, which is also what a person using the computer sees it listed as.
 */
fun helloFrame(appVersion: String): JSONObject = JSONObject()
    .put("t", "hello").put("protocolVersion", Session.PROTOCOL_VERSION).put("as", "view").put("viewFloor", Session.VIEW_FLOOR)
    .put("system", "ios").put("spellings", JSONArray(listOf("inf"))).put("changes", JSONArray()).put("appVersion", appVersion)

/** The route a dial takes: the link's routes in order, wrapping, so one that stops answering hands over to the next. */
fun routeAt(routes: List<String>, attempt: Int): String? = routes.getOrNull(attempt % routes.size.coerceAtLeast(1))

/** The pause before dialing again: a connection that was in reach tries again soon, one that never was waits 1, 2, 4 s and so on up to 15. */
fun redialWait(afterWelcome: Boolean, last: Long): Long = if (afterWelcome) 1_000L else (last * 2).coerceAtMost(15_000L)

