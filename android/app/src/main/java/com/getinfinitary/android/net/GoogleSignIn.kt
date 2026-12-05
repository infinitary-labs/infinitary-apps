package com.getinfinitary.android.net

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.getinfinitary.android.R
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket

/** A sign-in page the computer opens for its view (`inf:app:sign-in-page`): the page, the return's id, and the port of the computer's own loopback address the page sends the browser back to. */
class SignInPage(val url: String, val id: String, val port: Int) {
    companion object {
        fun of(payload: JSONObject): SignInPage? {
            val url = payload.optString("url").takeIf { it.startsWith("https://") || it.startsWith("http://") } ?: return null
            val id = payload.optString("id").ifEmpty { return null }
            val port = payload.optInt("port").takeIf { it in 1..65535 } ?: return null
            return SignInPage(url, id, port)
        }
    }
}

/** What the browser is told when its return was passed to the computer: a status and the page the computer said. */
class SignInAnswer(val status: Int, val page: String)

/**
 * Listens on this device's own loopback address, at the port the sign-in's page sends the browser back to, and passes
 * what the browser asked to the computer, answering the browser with the page the computer said. Only GET is passed on,
 * and only while the sign-in waits (the iPhone's `PhoneSignInReturnListener`).
 */
class SignInReturnListener private constructor(private val server: ServerSocket, private val handBack: suspend (String) -> SignInAnswer) {
    private val scope = CoroutineScope(Dispatchers.IO)
    private val loop: Job = scope.launch {
        while (!server.isClosed) {
            val client = try { server.accept() } catch (_: java.io.IOException) { break }
            scope.launch { serve(client) }
        }
    }

    private suspend fun serve(client: Socket) { client.use { socket -> serveOne(socket) } }

    private suspend fun serveOne(socket: Socket) {
        socket.soTimeout = 10_000
        val head = readHead(socket) ?: return
        val parts = head.lineSequence().firstOrNull()?.split(" ") ?: return
        val answer = if (parts.size == 3 && parts[0] == "GET" && parts[1].startsWith("/")) handBack(parts[1]) else SignInAnswer(405, "")
        val body = answer.page.toByteArray()
        val reason = when (answer.status) { 200 -> "OK"; 405 -> "Method Not Allowed"; else -> "Not OK" }
        socket.getOutputStream().apply {
            write("HTTP/1.1 ${answer.status} $reason\r\ncontent-type: text/html; charset=utf-8\r\ncontent-length: ${body.size}\r\nconnection: close\r\n\r\n".toByteArray())
            write(body); flush()
        }
    }

    /** Reads the request's head, at most 16 KB; its body, if any, is never read. */
    private fun readHead(socket: Socket): String? {
        val bytes = java.io.ByteArrayOutputStream()
        val input = socket.getInputStream()
        val buffer = ByteArray(1024)
        while (bytes.size() < 16 * 1024) {
            val read = try { input.read(buffer) } catch (_: java.io.IOException) { return null }
            if (read < 0) return null
            bytes.write(buffer, 0, read)
            val text = bytes.toString(Charsets.ISO_8859_1)
            val end = text.indexOf("\r\n\r\n")
            if (end >= 0) return text.substring(0, end)
        }
        return null
    }

    /** The port this listener holds, which is the requested one unless that was 0. */
    val port: Int get() = server.localPort

    fun stop() { runCatching { server.close() }; loop.cancel(); scope.coroutineContext[Job]?.cancel() }

    companion object {
        /** Listens on `port`, or answers null when this device cannot: the port is taken, or the system refused. */
        fun start(port: Int, host: String = "127.0.0.1", handBack: suspend (String) -> SignInAnswer): SignInReturnListener? =
            runCatching { ServerSocket(port, 8, InetAddress.getByName(host)).let { SignInReturnListener(it, handBack) } }.getOrNull()
    }
}

/** What the computer says of its connections (`inf:integrations:list`), as far as Google's row reads it. */
class GoogleRow(val id: String, val account: String?, val health: String, val client: JSONObject?)

/**
 * Google's row in the phone's Settings (docs/android.md, "Google in Settings"). The sign-in runs on the computer, which
 * keeps Google's keys; this phone shows its page, catches the browser's return on its own loopback address and passes it
 * to the computer, or passes the address the person pastes when it cannot listen. Setting up the person's own client hands
 * the client file to the computer, which keeps its secret.
 */
class GoogleSignIn(private val session: Session, private val scope: CoroutineScope) {
    enum class Stage { Idle, Notice, Setup, Waiting }

    var row by mutableStateOf<GoogleRow?>(null); private set
    var client by mutableStateOf<JSONObject?>(null); private set
    var read by mutableStateOf(false); private set
    var stage by mutableStateOf(Stage.Idle); private set
    var page by mutableStateOf<SignInPage?>(null); private set
    /** The return reaches this phone's own loopback address; false asks for the pasted address instead. */
    var caught by mutableStateOf(false); private set
    var problem by mutableStateOf<String?>(null); private set
    var setupProblem by mutableStateOf<String?>(null); private set
    var refused by mutableStateOf<String?>(null); private set
    var busy by mutableStateOf(false); private set
    /** The page to show now; the app opens it in the browser and clears it. */
    var showing by mutableStateOf<String?>(null)
    /** The row's Google Cloud step was pressed: coming back to the app asks the computer to check Google again. */
    var returning by mutableStateOf(false); private set
    var checking by mutableStateOf(false); private set

    private var listener: SignInReturnListener? = null
    private var cancelling = false
    private var asking = 0
    private var pressedOnRefusal = false

    val takesReturn: Boolean get() = session.features.signInReturn

    init {
        session.onSignInPage = ::heard
        session.onSignInEnded = ::ended
    }

    /** Google signs in only as the person's own client: with none kept, or one Google refused, a sign-in is its setup. */
    val needsSetup: Boolean get() = client?.let { (!it.optBoolean("kept") && !(it.has("runClient") && it.optBoolean("runClient"))) || !it.isNull("refused") } ?: false

    suspend fun refresh() {
        try { take(session.invoke("inf:integrations:list", org.json.JSONArray()) as? JSONObject ?: return); read = true }
        catch (cancelled: CancellationException) { throw cancelled }
        catch (error: PhoneError) { if (error.words != R.string.phoneJoinUnavailable && error.words != R.string.phoneJoinUnconfirmed) read = false }
    }

    private fun take(view: JSONObject) {
        val found = (view.optJSONArray("integrations")?.objects() ?: emptyList()).firstOrNull { it.optString("kind") == GoogleWords.KIND }
        row = found?.let { GoogleRow(it.optString("id"), it.optString("account").ifEmpty { null }, it.optString("health"), it.optJSONObject("client")) }
        client = row?.client ?: (view.optJSONArray("addable")?.objects() ?: emptyList()).firstOrNull { it.optString("kind") == GoogleWords.KIND }?.optJSONObject("client")
        read = true
    }

    /** Sign in: Google's notice first, which must be accepted before anything is asked of the computer; with no client of the person's kept, the setup comes first. */
    fun begin() { problem = null; refused = null; setupProblem = null; stage = if (needsSetup) Stage.Setup else Stage.Notice }
    fun beginSetup() { problem = null; refused = null; setupProblem = null; stage = Stage.Setup }
    fun declineNotice() { if (stage == Stage.Notice) stage = Stage.Idle }
    fun declineSetup() { if (stage == Stage.Setup) stage = Stage.Idle }

    /** The row's Google Cloud step was pressed: the next return to the app checks again. A phone that only reads arms nothing. */
    fun pressedGoogleCloud(onRefusal: Boolean) { if (!session.canChange) return; returning = true; pressedOnRefusal = onRefusal }

    suspend fun returned() {
        val id = row?.id ?: return
        if (!returning) return
        returning = false; checking = true
        try { take(session.invoke("inf:integrations:check", org.json.JSONArray().put(id)) as? JSONObject ?: return) }
        catch (cancelled: CancellationException) { throw cancelled }
        catch (error: PhoneError) { problem = error.detail ?: "" }
        finally { checking = false }
        // Nothing tells the phone when the computer's follow-ups clear a refusal, so it reads again on the same schedule.
        if (pressedOnRefusal) scope.launch { for (wait in GoogleWords.FOLLOW_UP_WAITS) { delay(((wait + 2) * 1000).toLong()); refresh() } }
    }

    /** Hands the client file to the computer, which keeps its secret in Secrets; kept, the sign-in goes on to Google's notice. */
    suspend fun keepClient(file: String) {
        if (stage != Stage.Setup || file.isBlank()) return
        busy = true; setupProblem = null
        try {
            take(session.change("inf:integrations:client", org.json.JSONArray().put(GoogleWords.KIND).put(file)) as? JSONObject ?: return)
            if (stage == Stage.Setup) stage = Stage.Notice
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (error: PhoneError) { setupProblem = error.detail ?: "" } finally { busy = false }
    }

    /** The notice was accepted: the computer starts its sign-in and answers once the browser came back. */
    fun accept() {
        if (stage != Stage.Notice) return
        problem = null; refused = null; cancelling = false
        stage = Stage.Waiting; page = null; caught = false
        val current = ++asking
        scope.launch {
            try {
                val answer = session.change("inf:integrations:sign-in", org.json.JSONArray().put(GoogleWords.KIND).put(JSONObject().put("noticeAccepted", true)), waits = false) as? JSONObject
                answer?.optJSONObject("view")?.let(::take)
                if (current == asking) finish()
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (error: PhoneError) {
                if (current != asking) return@launch
                // Out of reach or unconfirmed: the sign-in still waits there, and its end says when it stopped.
                if (error.words == R.string.phoneJoinUnavailable || error.words == R.string.phoneJoinUnconfirmed) return@launch
                if (!cancelling) problem = error.detail ?: ""
                finish()
            }
        }
    }

    fun openAgain() { page?.let { showing = it.url } }

    suspend fun cancel() {
        cancelling = true; busy = true
        try { (session.change("inf:integrations:sign-in-cancel", org.json.JSONArray()) as? JSONObject)?.let(::take) }
        catch (cancelled: CancellationException) { throw cancelled } catch (error: PhoneError) { problem = error.detail ?: "" } finally { busy = false }
        finish()
    }

    /** Hands the address the browser ended on to the computer, which passes it to its waiting sign-in once. */
    suspend fun paste(address: String) {
        val waiting = page ?: return
        val said = address.trim().ifEmpty { return }
        busy = true; refused = null
        try {
            val answer = session.change("inf:integrations:sign-in-return", org.json.JSONArray().put(JSONObject().put("id", waiting.id).put("address", said))) as? JSONObject
            if (answer != null && answer.optInt("status") != 200) refused = ""
        } catch (cancelled: CancellationException) { throw cancelled } catch (error: PhoneError) { refused = error.detail ?: "" } finally { busy = false }
    }

    suspend fun signOut() {
        val id = row?.id ?: return
        busy = true; problem = null
        try { (session.change("inf:integrations:remove", org.json.JSONArray().put(id)) as? JSONObject)?.let(::take) }
        catch (cancelled: CancellationException) { throw cancelled } catch (error: PhoneError) { problem = error.detail ?: "" } finally { busy = false }
    }

    /** The computer's sign-in opened its page for its views. Only a sign-in this phone asked for shows it here. */
    private fun heard(payload: JSONObject) {
        val heard = SignInPage.of(payload) ?: return
        if (stage != Stage.Waiting || page != null) return
        page = heard
        scope.launch(Dispatchers.IO) {
            val started = SignInReturnListener.start(heard.port) { path ->
                val answer = handBack(heard.id, path)
                if (answer.status == 502) scope.launch(Dispatchers.Main) { lost(heard.id) }
                answer
            }
            scope.launch(Dispatchers.Main) {
                if (stage != Stage.Waiting || page?.id != heard.id) { started?.stop(); return@launch }
                listener = started; caught = started != null; showing = heard.url
            }
        }
    }

    private suspend fun handBack(id: String, address: String): SignInAnswer = try {
        val answer = session.change("inf:integrations:sign-in-return", org.json.JSONArray().put(JSONObject().put("id", id).put("address", address))) as? JSONObject
        SignInAnswer(answer?.optInt("status", 200) ?: 200, answer?.optString("page") ?: "")
    } catch (cancelled: CancellationException) { throw cancelled } catch (error: PhoneError) {
        SignInAnswer(502, "<!doctype html><meta charset=utf-8><p>${(error.detail ?: "").replace("&", "&amp;").replace("<", "&lt;")}</p>")
    }

    /** The return could not reach the computer: the address is asked for instead. */
    private fun lost(id: String) { if (stage == Stage.Waiting && page?.id == id && caught) caught = false }

    private fun ended(id: String) {
        if (stage != Stage.Waiting || page?.id != id) return
        finish()
        scope.launch { refresh() }
    }

    private fun finish() { listener?.stop(); listener = null; stage = Stage.Idle; showing = null; page = null; caught = false }

    fun close() { listener?.stop(); listener = null; session.onSignInPage = null; session.onSignInEnded = null }
}
