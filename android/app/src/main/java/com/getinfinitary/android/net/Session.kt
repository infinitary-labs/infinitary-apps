package com.getinfinitary.android.net

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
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
 * The phone's one connection to its computer (docs/connection.md): a hello as a view, the reads a phone shows, the
 * pushes that keep them current and the changes it sends. It speaks the same contract as the iPhone's ReadOnlySession.
 */
class Session(private val context: Context, val mac: JoinedMac, private val sample: SampleHome? = null, private val onRemoved: () -> Unit) {
    /** Whether this is the made-up computer (docs/android.md, "The sample"): answered on this phone, never dialed. */
    val isSample: Boolean get() = sample != null
    private val watch = CardWatch()
    /** Told of each card the computer sent while the app is in the background (docs/android.md, "Card notifications"). */
    var onNews: (CardNews) -> Unit = {}
    /** Whether the computer's cards have been read on this connection, so a card a notification names is known to be there or gone. */
    var cardsRead by mutableStateOf(false); private set
    /** Whether the task board has been read on this connection, which the Home Screen widget waits on with the cards. */
    var boardRead by mutableStateOf(false); private set
    /** When the computer last sent anything (milliseconds), so the widget's facts are stamped with when they were true. */
    @Volatile var lastHeard = 0L; private set

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    // Built when first dialed: the sample never needs the phone's key or the network.
    private val transport by lazy { PinnedTransport(mac.pin, pairing = false) }
    private var socket: WebSocket? = null
    private var loop: Job? = null
    private var nextId = 0
    private val pending = mutableMapOf<Int, CompletableDeferred<Any?>>()
    private var boardSeq = -1.0

    var reach by mutableStateOf(Reach.Reaching); private set
    /** Whether the computer was in reach on this connection's last turn, so its loss redials at once instead of backing off. */
    private var welcomed = false
    private var everLive = false
    /** Woken to end the wait between dials: the app came back to the front or the network changed. */
    private var wake = CompletableDeferred<Unit>()
    private var network: ConnectivityManager.NetworkCallback? = null
    /** The computer is back after a loss and the phone is still reading what it missed (docs/ios.md, "Reading and returning"). */
    var catchingUp by mutableStateOf(false); private set
    var access by mutableStateOf("read"); private set
    /** What the computer's welcome says it takes: notes on a card's body, and a press that carries the field's pictures and notes. */
    var home by mutableStateOf(HomeReads(cardNotes = false, choiceAttachments = false)); private set
    var computerName by mutableStateOf(mac.name); private set
    /** What the computer's welcome says its Settings pages and Devices take from this phone. */
    var features by mutableStateOf(HomeFeatures()); private set
    var onSignInPage: ((JSONObject) -> Unit)? = null
    var onSignInEnded: ((String) -> Unit)? = null
    /** Counts each push or event that changes what the computer's Settings pages say, so an open page reads again. */
    var settingsRevision by mutableIntStateOf(0); private set
    /** The computer's own update (`inf:home-update:*`), or null while this phone has not read it or the computer has none. */
    var homeUpdate by mutableStateOf<HomeUpdate?>(null); private set
    /** The computer's choice of how its crew animation groups the crew, `computer` or `project` (`inf:settings:crew-grouping:get`). */
    var crewGrouping by mutableStateOf("computer"); private set
    val cards = mutableStateListOf<JSONObject>()
    val tasks = mutableStateListOf<JSONObject>()
    val projects = mutableStateListOf<JSONObject>()
    val feed = mutableStateListOf<JSONObject>()
    /** Each card's thread as last read or pushed (`inf:cards:thread`), by card id. */
    val threads = mutableStateMapOf<String, List<JSONObject>>()
    /** Whether the first mate is in a turn (`firstmate_state`), which is what a card of its own is worked on by. */
    var firstmateBusy by mutableStateOf(false); private set
    /** How many times each card's thread was pushed: a read that began before a push is older than it and is dropped. */
    private val threadPushes = ThreadPushes()
    private val sides = mutableMapOf<String, CardSide>()
    /** What each card remembers of its thread (CardSide); kept here so a card swiped away from keeps what it had seen. */
    fun side(cardId: String): CardSide = sides.getOrPut(cardId) { CardSide() }

    val canChange: Boolean get() = reach == Reach.Live && access == "full"

    val stack: List<JSONObject> get() = openStack(cards)

    fun start() {
        loop?.cancel()
        if (sample != null) {
            reach = Reach.Live
            transmit(hello().toString())
            return
        }
        watchNetwork()
        loop = scope.launch {
            var wait = 500L
            while (true) {
                val closed = CompletableDeferred<Unit>()
                reach = if (reach == Reach.Live) Reach.Reaching else reach
                open(closed)
                closed.await()
                failPending()
                // A connection that was in reach is redialed after a short pause and still reads Reaching; one that never was backs off.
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
     * answer a small read in [LOOK_MS] or it is cut and redialed, since a dead path may not have said so (`reopenAnswer` on the iPhone).
     */
    fun look() {
        if (sample != null) return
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
        val address = mac.addresses.firstOrNull() ?: return closed.complete(Unit).let { }
        val request = runCatching { Request.Builder().url(transport.url(address, PinnedTransport.CONNECTION_PATH, websocket = true)).build() }
            .getOrElse { closed.complete(Unit); return }
        withContext(Dispatchers.IO) {
            socket = transport.client.newWebSocket(request, object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    webSocket.send(hello().toString())
                }
                private val parts = FrameParts()
                override fun onMessage(webSocket: WebSocket, text: String) {
                    // A frame past one message arrives as a `parts` header then its pieces (src/core/connection/frameParts.ts).
                    val whole = runCatching { parts.read(text) }.getOrElse { webSocket.close(4400, null); return } ?: return
                    val frame = runCatching { JSONObject(whole) }.getOrElse { webSocket.close(4400, null); return }
                    scope.launch { if (socket === webSocket) hear(frame) }
                }
                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    webSocket.close(code, null)
                    if (code == 4401 && !leaving) scope.launch { onRemoved() }
                    closed.complete(Unit)
                }
                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) { closed.complete(Unit) }
                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) { closed.complete(Unit) }
            })
        }
    }

    /** One frame to the computer: the socket's, or the sample's answers, heard in order on the next turn of the main loop. */
    private fun transmit(text: String): Boolean {
        if (sample == null) return socket?.send(text) ?: false
        scope.launch { sample.hear(text).forEach { hear(it) } }
        return true
    }

    private fun hello() = JSONObject()
        .put("t", "hello").put("protocolVersion", PROTOCOL_VERSION).put("as", "view").put("viewFloor", VIEW_FLOOR)
        // The computer's list of systems has no Android, so this phone says it is the one phone system it knows.
        .put("system", "ios").put("spellings", JSONArray(listOf("inf"))).put("changes", JSONArray(HELLO_CHANGES))
        .put("appVersion", context.packageManager.getPackageInfo(context.packageName, 0).versionName)

    private suspend fun hear(frame: JSONObject) {
        lastHeard = System.currentTimeMillis()
        when (frame.optString("t")) {
            "welcome" -> {
                access = if (frame.optString("access") == "full") "full" else "read"
                home = homeReads(frame)
                features = HomeFeatures.of(frame)
                if (!features.groupsCrew) crewGrouping = "computer"
                if (!features.updates) homeUpdate = null
                frame.optString("name").takeIf { it.isNotEmpty() }?.let { computerName = it }
                welcomed = true
                // A return after the computer was in reach reads everything again; the lists keep what they showed until each read lands.
                catchingUp = everLive
                everLive = true
                reach = Reach.Live
                scope.launch { readAll(); catchingUp = false }
            }
            "result" -> {
                val waiter = pending.remove(frame.optInt("id", -1)) ?: return
                if (frame.optBoolean("ok")) waiter.complete(frame.opt("value"))
                else waiter.completeExceptionally(PhoneError(R.string.phoneSessionChangeFailed, frame.optString("error")))
            }
            "push" -> push(frame.optString("channel"), frame.opt("payload"))
            "unpaired" -> if (!leaving) onRemoved()
        }
    }

    private fun push(channel: String, payload: Any?) {
        when (channel) {
            "inf:cards" -> (payload as? JSONArray)?.let(::setCards)
            "inf:tasks" -> (payload as? JSONObject)?.let(::setBoard)
            "inf:tasks:delta" -> (payload as? JSONObject)?.let(::applyDelta)
            "inf:cards:thread" -> (payload as? JSONObject)?.let(::setThread)
            in SettingsPages.PUSHES -> settingsRevision++
            // A sign-in the computer began for this phone opens its page here; its end says it stopped waiting.
            "inf:app:sign-in-page" -> (payload as? JSONObject)?.let { onSignInPage?.invoke(it) }
            "inf:app:sign-in-ended" -> (payload as? JSONObject)?.optString("id")?.let { onSignInEnded?.invoke(it) }
            "inf:event" -> {
                if ((payload as? JSONObject)?.optString("type") in SettingsPages.EVENTS) settingsRevision++
                (payload as? JSONObject)?.takeIf { it.optString("type") == "firstmate_state" && it.has("busy") }?.let { firstmateBusy = it.optBoolean("busy") }
                scope.launch { runCatching { setFeed(invoke("inf:feed:recent", JSONArray()) as JSONArray) } }
            }
        }
    }

    private fun setThread(thread: JSONObject) {
        val id = thread.optString("cardId").ifEmpty { return }
        threadPushes.pushed(id)
        threads[id] = thread.optJSONArray("messages")?.objects() ?: emptyList()
    }

    /** Reads a card's thread once; a push that arrives while the read is out is newer than it and stays. */
    suspend fun readThread(id: String) {
        val began = threadPushes.beginRead(id)
        val thread = invoke("inf:cards:thread", JSONArray().put(id)) as? JSONObject ?: return
        if (threadPushes.readIsCurrent(id, began)) threads[id] = thread.optJSONArray("messages")?.objects() ?: emptyList()
    }

    /** Reads the computer's own update, which the Settings row names. Past the read-only gate, so a phone that only reads still sees it. */
    suspend fun readHomeUpdate() {
        if (!features.updates) return
        (invoke("inf:home-update:status", JSONArray()) as? JSONObject)?.let { homeUpdate = HomeUpdate.of(it) }
    }

    /** Starts the offered update (`inf:home-update:install`); the computer answers where it stands. */
    suspend fun installHomeUpdate() {
        (invoke("inf:home-update:install", JSONArray()) as? JSONObject)?.let { homeUpdate = HomeUpdate.of(it) }
    }

    /** Lets the update go while it waits on running work (`inf:home-update:later`). */
    suspend fun laterHomeUpdate() {
        (invoke("inf:home-update:later", JSONArray()) as? JSONObject)?.let { homeUpdate = HomeUpdate.of(it) }
    }

    /** How the computer groups its crew animation, read when it takes the choice. */
    suspend fun readCrewGrouping() {
        if (!features.groupsCrew) return
        (invoke("inf:settings:crew-grouping:get", JSONArray()) as? JSONObject)?.optString("grouping")?.takeIf { it.isNotEmpty() }?.let { crewGrouping = it }
    }

    suspend fun setCrewGrouping(grouping: String) {
        val answer = change("inf:settings:crew-grouping:set", JSONArray().put(JSONObject().put("grouping", grouping))) as? JSONObject
        crewGrouping = answer?.optString("grouping")?.takeIf { it.isNotEmpty() } ?: grouping
    }

    /** The person's own color themes as the computer worked them out; empty when it does not. */
    suspend fun readOwnThemes(): List<com.getinfinitary.android.ui.OwnTheme>? {
        if (!features.ownThemes) return null
        val answer = invoke("inf:settings:own-themes:get", JSONArray()) as? JSONObject ?: return null
        return answer.optJSONArray("themes")?.objects()?.mapNotNull(com.getinfinitary.android.ui.OwnTheme::of)
    }

    private suspend fun readAll() {
        runCatching { setCards(invoke("inf:cards:list", JSONArray()) as JSONArray) }
        runCatching { firstmateBusy = (invoke("inf:conversation:state", JSONArray()) as? JSONObject)?.optBoolean("busy") ?: false }
        runCatching { setBoard(invoke("inf:tasks:board", JSONArray().put(JSONObject().put("closed", false))) as JSONObject) }
        runCatching { setFeed(invoke("inf:feed:recent", JSONArray()) as JSONArray) }
    }

    private fun setCards(list: JSONArray) {
        val all = list.objects()
        cards.clear(); cards.addAll(all)
        cardsRead = true
        val news = watch.observe(all)
        if (news.notices.isEmpty() && news.gone.isEmpty()) return
        // A reply names what its author answered, which is in the card's thread rather than in the cards list.
        scope.launch {
            val told = news.notices.map { notice ->
                if (notice.kind != NoticeKind.Reply) notice
                else runCatching { notice.withAnswer((invoke("inf:cards:thread", JSONArray().put(notice.cardId)) as JSONObject).getJSONArray("messages").objects()) }.getOrDefault(notice)
            }
            onNews(CardNews(told, news.gone))
        }
    }

    private fun setFeed(list: JSONArray) {
        feed.clear(); feed.addAll(list.objects().withIndex().sortedWith(compareByDescending<IndexedValue<JSONObject>> { it.value.optDouble("at") }.thenByDescending { it.index }).map { it.value })
    }

    private fun setBoard(board: JSONObject) {
        boardSeq = board.optDouble("seq", -1.0)
        boardRead = true
        tasks.clear(); tasks.addAll(board.optJSONArray("tasks")?.objects() ?: emptyList())
        projects.clear(); projects.addAll(board.optJSONArray("projects")?.objects() ?: emptyList())
    }

    private fun applyDelta(delta: JSONObject) {
        if (delta.optDouble("baseSeq") != boardSeq) {
            scope.launch { runCatching { setBoard(invoke("inf:tasks:board", JSONArray().put(JSONObject().put("closed", false))) as JSONObject) } }
            return
        }
        boardSeq = delta.optDouble("seq")
        val removed = delta.optJSONArray("removed")?.let { array -> (0 until array.length()).map { array.getString(it) }.toSet() } ?: emptySet()
        val upserts = delta.optJSONArray("upserts")?.objects() ?: emptyList()
        val byId = tasks.associateBy { it.optString("id") }.toMutableMap()
        removed.forEach(byId::remove)
        upserts.forEach { byId[it.optString("id")] = it }
        tasks.clear(); tasks.addAll(byId.values)
        delta.optJSONArray("projects")?.let { projects.clear(); projects.addAll(it.objects()) }
    }

    /** One request on the connection; the computer's answer, or a refusal naming why. */
    suspend fun invoke(channel: String, args: JSONArray, waits: Boolean = true): Any? {
        if (sample == null && socket == null) throw PhoneError(R.string.phoneJoinUnavailable)
        val id = ++nextId
        val waiter = CompletableDeferred<Any?>()
        pending[id] = waiter
        // A frame the closed socket refused never left, so this fails now, as unsent, instead of waiting out the read.
        if (!transmit(JSONObject().put("t", "invoke").put("id", id).put("channel", channel).put("args", args).toString())) {
            pending.remove(id)
            throw PhoneError(R.string.phoneJoinUnavailable)
        }
        // A browser sign-in waits for the person, so it is answered whenever it ends and never timed out.
        return try { if (waits) withTimeout(30_000) { waiter.await() } else waiter.await() } finally { pending.remove(id) }
    }

    /** A change: refused here while the computer is out of reach or lets this phone only read. */
    suspend fun change(channel: String, args: JSONArray, waits: Boolean = true): Any? {
        changeRefusal(reach, access)?.let { throw PhoneError(it) }
        // Sent once and never again: an answer lost after the frame left reads as unconfirmed, and nothing retries it.
        val answer = try { invoke(channel, args, waits) } catch (_: TimeoutCancellationException) { throw PhoneError(R.string.phoneJoinUnconfirmed) }
        if (answer is JSONObject && answer.has("ok") && !answer.optBoolean("ok")) {
            throw PhoneError(R.string.phoneSessionChangeFailed, answer.optString("text").ifEmpty { null })
        }
        return answer
    }

    /** Leave: the computer takes this phone off its list, and the phone forgets it. */
    // The computer answers a leave as it answers a removal, so the person's own leave must not read as one.
    @Volatile private var leaving = false

    fun leave() {
        leaving = true
        // The sample has no computer to tell.
        if (sample == null) socket?.send(JSONObject().put("t", "leave").toString())
    }

    companion object {
        const val PROTOCOL_VERSION = "16.0.0"
        const val VIEW_FLOOR = 15
        /** How long a kept connection has to answer a small read when the app returns or the network changes. */
        const val LOOK_MS = 5_000L
        val deviceName: String get() = (Build.MODEL ?: "Android").trim().take(64).ifEmpty { "Android" }
    }
}

/** The pause before dialing again: a connection that was in reach tries again soon, one that never was waits 1, 2, 4 s and so on up to 15. */
fun redialWait(afterWelcome: Boolean, last: Long): Long = if (afterWelcome) 1_000L else (last * 2).coerceAtMost(15_000L)

/** Home's cards: open, not waiting on the crew, not minimized on the computer (the iPhone's `openStack`). */
fun openStack(cards: List<JSONObject>): List<JSONObject> =
    cards.filter { (it.isNull("awaiting") || !it.isNull("sentBackAt")) && !it.optBoolean("minimized") && it.isNull("ending") }

/** The catalog word a change is refused with while the computer is out of reach or lets this phone only read; null when it may go. */
fun changeRefusal(reach: Reach, access: String): Int? = when {
    reach != Reach.Live -> R.string.phoneJoinUnavailable
    access != "full" -> R.string.phoneSessionUpdatePhone
    else -> null
}

fun JSONArray.objects(): List<JSONObject> = (0 until length()).mapNotNull { optJSONObject(it) }
