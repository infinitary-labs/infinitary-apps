package com.getinfinitary.kit

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.util.UUID
import kotlin.coroutines.ContinuationInterceptor
import kotlin.coroutines.EmptyCoroutineContext

/**
 * One step of connecting, signing in again to or disconnecting an integration, as the computer's script answers it
 * (src/renderer/src/settings/phoneIntegrations.ts, `PhoneConnectionStep`), the iPhone kit's struct of the same name.
 */
@Serializable
data class PhoneConnectionStep(
    val id: String,
    val title: String,
    val lines: List<String>,
    val problem: String? = null,
    val how: List<How>,
    val choices: List<PhoneSignInStep.Choice>,
    val form: Form? = null,
    val notes: List<String>,
    val links: List<PhoneSignInStep.Page>,
    val buttons: List<PhoneSignInStep.Button>,
    val rules: Rules? = null,
    val waiting: String? = null,
    val foot: String? = null,
) {
    /** One numbered step on another site, with its page or the value to copy there. */
    @Serializable data class How(val text: String, val link: PhoneSignInStep.Page? = null, val copy: Copy? = null)
    @Serializable data class Copy(val label: String, val value: String)
    @Serializable
    data class Form(
        val fields: List<Field>,
        val send: String,
        val sending: Boolean,
        /** The page whose return the one field takes, which goes there and nowhere else. */
        val returns: String? = null,
    )
    @Serializable
    data class Field(
        val id: String,
        val label: String,
        val hint: String? = null,
        val placeholder: String? = null,
        val value: String? = null,
        val secret: Boolean,
        val optional: Boolean = false,
    )
    /** What the integration may do without asking, which this phone shows and never changes. */
    @Serializable data class Rules(val title: String, val note: String, val groups: List<Group>)
    @Serializable data class Group(val id: String, val label: String, val rule: String, val note: String? = null, val actions: List<Action>)
    @Serializable data class Action(val label: String, val rule: String)
}

/** The connections under Settings, Integrations, and what this phone may add (`PhoneConnectionsPage`). */
@Serializable
data class PhoneConnectionsPage(
    val title: String,
    val rows: List<Row>,
    /** Why the computer can keep no sign-in now, and what fixes it. */
    val blocked: String? = null,
    /** The same in a few words, for Google's row, which draws itself. */
    val notYet: String? = null,
    /** Both only say that the computer has not answered yet whether it can keep one. */
    val checking: Boolean = false,
    val addTitle: String,
    val adds: List<Add>,
    /** Why this phone changes nothing here. */
    val unable: String? = null,
) {
    @Serializable
    data class Row(
        val id: String, val name: String, val line: String,
        val tone: PhoneDotTone, val state: String,
    )
    @Serializable data class Add(val what: String, val label: String, val note: String? = null, val off: Boolean = false)
}

/** What the connections read and change through: the session, or a test's stand-in for it. */
interface ConnectionsHome {
    /** `waits` false leaves a long answer out of the check for a computer that stopped answering. */
    suspend fun ask(channel: PhoneRequest, args: List<JsonElement>, waits: Boolean): JsonElement
    val name: String
    val inReach: Boolean
    val canChange: Boolean
    /** The computer takes the other integrations' sign-ins from a phone (`integrations-from-a-phone`). */
    val connectsFromPhones: Boolean
    /** The connection is kept while the browser covers the app, until each owner that held it lets go. */
    fun holdWhileAway(owner: Any, holds: Boolean)
    /** Answers whether the page was this one's, so Google's row leaves it alone. */
    var onPage: ((PhoneSignInPage) -> Boolean)?
    var onEnded: ((String) -> Unit)?
    var onView: ((JsonElement) -> Unit)?
    var onStoreChanged: (() -> Unit)?
}

val PhoneSession.connectionsHome: ConnectionsHome
    get() = object : ConnectionsHome {
        override suspend fun ask(channel: PhoneRequest, args: List<JsonElement>, waits: Boolean) = this@connectionsHome.ask(channel, args, waits)
        override val name get() = mac.value.name
        override val inReach get() = this@connectionsHome.inReach
        override val canChange get() = this@connectionsHome.canChange
        override val connectsFromPhones get() = signIns.connectsFromPhones
        override fun holdWhileAway(owner: Any, holds: Boolean) = this@connectionsHome.holdWhileAway(owner, holds)
        override var onPage by signIns::onConnectionPage
        override var onEnded by signIns::onConnectionEnded
        override var onView by signIns::onIntegrations
        override var onStoreChanged by signIns::onStoreChanged
    }

/**
 * Integrations from the phone (docs/android/integrations.md), the iPhone kit's `PhoneConnections`. The computer's script
 * holds every rule and sentence; this asks the owner's yes, carries requests, catches a browser's return for the one
 * sign-in this phone waits on, and puts a typed key into the one request its own submit led to. The sign-in runs and
 * stays on the computer. Everything here is in memory alone, and every member is used on one thread, as the session's are.
 */
class PhoneConnections(
    private val home: ConnectionsHome,
    private val script: PhoneSettingsScript?,
    private val scope: CoroutineScope,
    /** The owner's own check on this phone, asked with what it is for. */
    private val gate: suspend (reason: String) -> PhoneBrowserGate.Answer,
) {
    data class State(
        val step: PhoneConnectionStep? = null,
        val listed: PhoneConnectionsPage? = null,
        /** The sign-in's page to open in a browser over the app, once ([shown]). */
        val page: String? = null,
        /** A pasted address is on its way. */
        val pasting: Boolean = false,
    ) {
        val sending: Boolean get() = pasting || step?.form?.sending == true
        /** The names of what is connected, for the Settings list's own line. */
        val names: List<String> get() = listed?.rows.orEmpty().map { it.name }
    }

    private val _state = MutableStateFlow(State())
    val state: StateFlow<State> = _state.asStateFlow()

    private var held: JsonElement = JsonNull
    private var view: JsonElement = JsonNull
    private var store: JsonElement = JsonNull
    /** The store's readings by the order they were asked, so an older one that answers late never replaces a newer one. */
    private var storeAsked = 0
    private var storeTold = 0
    private var storeChanged = false
    private var storeAgain: Job? = null
    /** Typed keys by the submit that gave them, each let go as its request leaves or is not to be sent. */
    private val typed = mutableMapOf<String, Map<String, String>>()
    private var waits = false
    private var waitLimit: Job? = null
    private var shownPage: PhoneSignInPage? = null
    private var listeners = listOf<PhoneSignInReturnListener>()
    /** The script runs elsewhere and answers later, so each event waits for the one before it. */
    private val turn = Mutex()

    @Serializable
    private data class Output(val state: JsonElement, val step: PhoneConnectionStep? = null, val waits: Boolean, val effects: List<Effect>)
    @Serializable
    private data class Effect(
        @SerialName("do") val kind: String,
        val id: String? = null,
        val reason: String? = null,
        val channel: String? = null,
        val args: List<JsonElement> = emptyList(),
        val url: String? = null,
        val port: Int? = null,
    )

    init {
        home.onPage = { heard(it) }
        home.onEnded = { happen("ended", "id" to JsonPrimitive(it)) }
        home.onView = { view = it; look() }
        home.onStoreChanged = { readStoreAgain() }
    }

    // What the person does

    fun add(what: String) = happen("add", "what" to JsonPrimitive(what))
    fun open(id: String) = happen("open", "id" to JsonPrimitive(id))
    fun press(id: String) = happen("press", "id" to JsonPrimitive(id))
    fun close() { if (_state.value.step != null) happen("closed") }

    /** The form's words. A secret's stays here under this submit's own name; an address goes to its one page. */
    fun submit(values: Map<String, String>) {
        val form = _state.value.step?.form ?: return
        if (_state.value.sending) return
        form.returns?.let { page -> return paste(form.fields.firstOrNull()?.let { values[it.id] } ?: return, page) }
        val secrets = form.fields.filter { it.secret }.mapNotNull { field -> values[field.id]?.trim()?.takeIf { it.isNotEmpty() }?.let { field.id to it } }.toMap()
        val open = JsonObject(form.fields.filter { !it.secret }.associate { it.id to JsonPrimitive(values[it.id].orEmpty()) })
        val fresh = UUID.randomUUID().toString()
        typed[fresh] = secrets
        happen("typed", "values" to open, "filled" to JsonArray(secrets.keys.sorted().map(::JsonPrimitive)), fresh = fresh)
    }

    /** The screen opened the page. */
    fun shown() = _state.update { it.copy(page = null) }

    // What the computer says

    /**
     * Reads the connections and whether a sign-in can be kept there, each drawn as it answers, since a server's store
     * can take half a minute. One out of reach keeps the last reading.
     */
    suspend fun read() = coroutineScope {
        launch { readStore() }
        ask(PhoneRequest.`integrations`)?.let { view = it }
        look()
    }

    private suspend fun readStore() {
        if (!home.connectsFromPhones) return
        storeAsked += 1
        val asked = storeAsked
        val said = ask(PhoneRequest.`signInStore`, waits = false)
        if (asked < storeTold) return
        if (said != null) { store = said["store"] ?: JsonNull; storeTold = asked }
        // A computer that could not say is not still being asked.
        else if (store is JsonNull && home.inReach) store = JsonPrimitive("unavailable")
        look()
    }

    /**
     * The computer's Secrets changed, as when its keyring is opened from this phone with Settings left open. One reading is
     * out at a time, and changes heard meanwhile lead to one more.
     */
    private fun readStoreAgain() {
        if (storeAsked == 0) return
        storeChanged = true
        if (storeAgain?.isActive == true) return
        storeAgain = scope.launch { while (storeChanged) { storeChanged = false; readStore() } }
    }

    private fun look() {
        if (held !is JsonNull) happen("look")
        scope.launch { build() }
    }

    /** The connection changed, or the app is in front again: how a waiting sign-in ended is read from the computer. */
    fun returned() {
        if (held !is JsonNull) happen(if (home.inReach) "reached" else "look")
        scope.launch { build() }
    }

    /** Lets go of the browser's return and of anything typed, as the computer leaves for good. */
    fun stop() {
        home.onPage = null; home.onEnded = null; home.onView = null; home.onStoreChanged = null
        storeAgain?.cancel()
        typed.clear()
        unlisten()
        hold(false)
    }

    private suspend fun build() = turn.withLock {
        val built = page("connections", "facts" to facts()) { PhoneJson.format.decodeFromString(PhoneConnectionsPage.serializer(), it) }
        if (built != null) _state.update { it.copy(listed = built) }
    }

    private fun facts(): JsonElement = PhoneJson.obj(
        "home" to JsonPrimitive(home.name),
        "takes" to JsonPrimitive(home.connectsFromPhones || !home.inReach),
        "canChange" to JsonPrimitive(home.canChange || !home.inReach),
        "reached" to JsonPrimitive(home.inReach),
        "view" to view, "store" to store,
    )

    private fun happen(type: String, vararg fields: Pair<String, JsonElement>, fresh: String = UUID.randomUUID().toString()) {
        val event = PhoneJson.obj("type" to JsonPrimitive(type), "fresh" to JsonPrimitive(fresh), *fields)
        scope.launch {
            turn.withLock {
                val out = page("connection", "state" to held, "event" to event, "facts" to facts()) { PhoneJson.format.decodeFromString(Output.serializer(), it) }
                // What was typed waits only for the owner's yes this submit asked for, and a yes takes it at once.
                if (type == "typed" && out?.effects?.none { it.kind == "confirm" && it.id == fresh } != false) typed -= fresh
                if (out != null) {
                    held = out.state
                    hold(out.waits)
                    if (out.step == null) typed.clear()
                    _state.update { it.copy(step = out.step, page = if (out.step == null) null else it.page) }
                    out.effects.forEach(::run)
                }
                // A yes that came after the person left sends nothing.
                if (type == "confirmed") event["id"].text?.let { typed -= it }
            }
        }
    }

    /** The browser covers the app while a sign-in waits, so the connection is kept for its return, for a while. */
    private fun hold(waiting: Boolean) {
        if (waiting == waits) return
        waits = waiting
        waitLimit?.cancel(); waitLimit = null
        home.holdWhileAway(this, waiting)
        if (waiting) waitLimit = scope.launch { delay(PhoneGoogleWords.signInWaitMs); home.holdWhileAway(this@PhoneConnections, false) }
    }

    private suspend fun <T> page(name: String, vararg input: Pair<String, JsonElement>, read: (String) -> T): T? {
        val script = script ?: return null
        return try { read(script.page(name, PhoneJson.write(PhoneJson.obj(*input)))) }
        catch (error: CancellationException) { throw error } catch (_: Exception) { null }
    }

    private fun run(effect: Effect) {
        when (effect.kind) {
            "confirm" -> {
                val id = effect.id ?: return
                val reason = effect.reason ?: return
                scope.launch {
                    val answer = when (gate(reason)) {
                        PhoneBrowserGate.Answer.Yes -> "yes"
                        PhoneBrowserGate.Answer.No -> "no"
                        PhoneBrowserGate.Answer.NoLock -> "no-lock"
                    }
                    if (answer != "yes") typed -= id
                    happen("confirmed", "id" to JsonPrimitive(id), "answer" to JsonPrimitive(answer))
                }
            }
            "send" -> {
                val id = effect.id ?: return
                val request = PhoneRequest.entries.firstOrNull { it.raw == effect.channel } ?: return
                val secrets = typed.remove(id).orEmpty()
                scope.launch { send(id, request, effect.args.map { filled(it, secrets) }) }
            }
            "page" -> PhoneSignInPage(effect.url ?: return, effect.id ?: return, effect.port ?: return).let { scope.launch { listen(it) } }
            "show" -> shownPage?.let { page -> _state.update { it.copy(page = page.url) } }
            "unlisten" -> unlisten()
            "refresh" -> scope.launch { read() }
        }
    }

    private suspend fun send(id: String, request: PhoneRequest, args: List<JsonElement>) {
        val back = mutableListOf<Pair<String, JsonElement>>("id" to JsonPrimitive(id))
        try {
            // A sign-in waits on the person's browser, which never counts as a computer that stopped answering.
            back += "value" to home.ask(request, args, request != PhoneRequest.`integrationAdd` && request != PhoneRequest.`integrationSignInAgain`)
            back += "ok" to JsonPrimitive(true)
        } catch (error: Exception) {
            back += "ok" to JsonPrimitive(false)
            back += error.saidToScript()
        }
        happen("sent", *back.toTypedArray())
    }

    private suspend fun ask(request: PhoneRequest, waits: Boolean = true): JsonElement? = try {
        home.ask(request, emptyList(), waits)
    } catch (_: Exception) {
        currentCoroutineContext().ensureActive()
        null
    }

    // The browser's return

    private fun heard(page: PhoneSignInPage): Boolean {
        if (!waits) return false
        happen("page", "id" to JsonPrimitive(page.id), "url" to JsonPrimitive(page.url), "port" to JsonPrimitive(page.port))
        return true
    }

    private suspend fun listen(page: PhoneSignInPage) {
        unlisten()
        shownPage = page
        // A service may send the browser to `localhost`, which can be either of these.
        val first = PhoneSignInReturnListener.start(page.port) { caught(page.id, it) }
        val second = if (first == null) null else PhoneSignInReturnListener.start(page.port, "::1") { caught(page.id, it) }
        val started = listOfNotNull(first, second)
        if (shownPage?.id != page.id) return started.forEach { it.stop() }
        listeners = started
        happen("listening", "id" to JsonPrimitive(page.id), "ok" to JsonPrimitive(first != null))
        _state.update { it.copy(page = page.url) }
    }

    private fun unlisten() {
        listeners.forEach { it.stop() }
        listeners = emptyList()
        shownPage = null
        _state.update { it.copy(page = null) }
    }

    /** Passes the browser's return to the computer and answers the page it said; the listener asks on its own thread. */
    private suspend fun caught(id: String, address: String): PhoneSignInAnswer =
        withContext(scope.coroutineContext[ContinuationInterceptor] ?: EmptyCoroutineContext) {
            val answer = PhoneSignInAnswer.handedBack { home.ask(PhoneRequest.`signInReturn`, listOf(returnArgs(id, address)), true) }
            returned(id, pasted = false, "status" to JsonPrimitive(answer.status), "away" to JsonPrimitive(answer.status == 502))
            answer
        }

    /** Hands the address the browser ended on to the computer, which passes it to that page's waiting sign-in once. */
    private fun paste(address: String, page: String) {
        _state.update { it.copy(pasting = true) }
        scope.launch {
            try {
                val answer = PhoneSignInAnswer.read(home.ask(PhoneRequest.`signInReturn`, listOf(returnArgs(page, address.trim())), true))
                returned(page, pasted = true, "status" to JsonPrimitive(answer.status))
            } catch (error: Exception) {
                val failed = error.saidToScript()
                // A refusal came from the computer, so only an unanswered request is away.
                returned(page, pasted = true, if (failed.first == "away") failed else "status" to JsonPrimitive(400))
            } finally {
                _state.update { it.copy(pasting = false) }
            }
        }
    }

    private fun returned(id: String, pasted: Boolean, vararg fields: Pair<String, JsonElement>) =
        happen("returned", "id" to JsonPrimitive(id), "pasted" to JsonPrimitive(pasted), *fields)

    private companion object {
        fun returnArgs(id: String, address: String) = PhoneJson.obj("id" to JsonPrimitive(id), "address" to JsonPrimitive(address))

        /** The same value with each `{ "$typed": field }` replaced by what was typed into that field. */
        fun filled(value: JsonElement, secrets: Map<String, String>): JsonElement = when (value) {
            is JsonObject -> if (value.keys == setOf("\$typed")) secrets[value["\$typed"].text]?.let(::JsonPrimitive) ?: JsonNull
                else JsonObject(value.mapValues { filled(it.value, secrets) })
            is JsonArray -> JsonArray(value.map { filled(it, secrets) })
            else -> value
        }
    }
}
