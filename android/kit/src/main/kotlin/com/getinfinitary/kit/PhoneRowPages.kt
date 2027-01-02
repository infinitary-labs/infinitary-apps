package com.getinfinitary.kit

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.util.UUID

/**
 * One row of a Settings page as the computer's script answers it, from its closed list of kinds
 * (src/renderer/src/settings/phoneSettingsPage.ts, `PhoneRow`), the iPhone kit's struct of the same name.
 */
@Serializable
data class PhoneSettingRow(
    val id: String,
    val kind: Kind,
    val label: String? = null,
    val note: String? = null,
    val value: String? = null,
    val text: String? = null,
    val tone: Tone? = null,
    val on: Boolean = false,
    val options: List<Option> = emptyList(),
    /** What a sealed field says is kept now, never any of it. */
    val standing: String? = null,
    val placeholder: String? = null,
    /** The button that saves a field; absent, the page follows every keystroke. */
    val send: String? = null,
    val before: String? = null,
    val after: String? = null,
    /** Times of day as `HH:MM`. */
    val from: String? = null,
    val to: String? = null,
    val yes: String? = null,
    val no: String? = null,
    val url: String? = null,
    val share: Double? = null,
    val opens: Boolean = false,
    val off: Boolean = false,
    val busy: Boolean = false,
) {
    @Serializable
    enum class Kind {
        @SerialName("line") Line,
        @SerialName("note") Note,
        @SerialName("group") Group,
        @SerialName("switch") Switch,
        @SerialName("pick") Pick,
        @SerialName("text") Text,
        @SerialName("long-text") LongText,
        @SerialName("sealed") Sealed,
        @SerialName("amount") Amount,
        @SerialName("hours") Hours,
        @SerialName("action") Action,
        @SerialName("question") Question,
        @SerialName("copy") Copy,
        @SerialName("link") Link,
        @SerialName("progress") Progress,
    }
    @Serializable
    enum class Tone {
        @SerialName("plain") Plain,
        @SerialName("primary") Primary,
        @SerialName("danger") Danger,
        @SerialName("warn") Warn,
    }
    @Serializable data class Option(val id: String, val label: String, val note: String? = null, val off: Boolean = false)

    val live: Boolean get() = !off && !busy
}

/** A Settings page as the script answers it (`PhonePageView`). */
@Serializable
data class PhoneRowPage(
    /** Stable while it is the same page, so a draft dies with it. */
    val id: String,
    val title: String,
    /** Under another page: the way back shows. */
    val under: Boolean,
    val rows: List<PhoneSettingRow>,
    val problem: Problem? = null,
) {
    @Serializable data class Problem(val row: String? = null, val text: String)
}

/** What the pages read and change through: the session, or a test's stand-in for it. */
interface RowPagesHome {
    /** `waits` false leaves a long answer out of the check for a computer that stopped answering. */
    suspend fun ask(channel: PhoneRequest, args: List<JsonElement>, waits: Boolean): JsonElement
    val name: String
    val inReach: Boolean
    val canChange: Boolean
    /** Why this phone may not change things, in its own words. */
    val changeRefusal: String?
    /** Every contract change the computer named in its last welcome. */
    val changes: Set<String>
}

val PhoneSession.rowPagesHome: RowPagesHome
    get() = object : RowPagesHome {
        override suspend fun ask(channel: PhoneRequest, args: List<JsonElement>, waits: Boolean) = this@rowPagesHome.ask(channel, args, waits)
        override val name get() = mac.value.name
        override val inReach get() = this@rowPagesHome.inReach
        override val canChange get() = this@rowPagesHome.canChange
        override val changeRefusal get() = this@rowPagesHome.changeRefusal
        override val changes get() = signIns.homeChanges
    }

/**
 * The computer's Settings pages that change things from the phone (docs/android/settings-pages-that-change.md), the
 * iPhone kit's `PhoneRowPages`. The computer's script holds every rule and sentence; this asks the owner's yes, carries
 * requests and keeps what the computer answered. What is typed into a sealed field stays here until its one request,
 * never in the script. Everything here is in memory alone, and every member is used on one thread, as the session's are.
 */
class PhoneRowPages(
    private val home: RowPagesHome,
    private val script: PhoneSettingsScript?,
    private val scope: CoroutineScope,
    /** The owner's own check on this phone, asked with what it is for. */
    private val gate: suspend (reason: String) -> PhoneBrowserGate.Answer,
) {
    private val _page = MutableStateFlow<PhoneRowPage?>(null)
    val page: StateFlow<PhoneRowPage?> = _page.asStateFlow()

    private var state: JsonElement = JsonNull
    private val answers = mutableMapOf<String, JsonElement>()
    private val refused = mutableMapOf<String, JsonElement>()
    /** The newest read of each name; an older one that answers later is dropped. */
    private val asked = mutableMapOf<String, Int>()
    /** A sealed field's words, held only while the script waits on that row's yes. */
    private var held: Sealed? = null
    /** The script runs elsewhere and answers later, so each event waits for the one before it. */
    private val turn = Mutex()

    private class Sealed(val row: String, val text: String)
    @Serializable
    private data class Reading(@SerialName("as") val name: String, val channel: String, val args: List<JsonElement> = emptyList())
    @Serializable
    private data class Output(val state: JsonElement, val view: PhoneRowPage? = null, val effects: List<Effect>)
    @Serializable
    private data class Effect(
        @SerialName("do") val kind: String,
        val id: String? = null,
        val reason: String? = null,
        val channel: String? = null,
        val args: List<JsonElement> = emptyList(),
        val takes: String? = null,
        val sealed: String? = null,
        val long: Boolean = false,
        val reads: List<Reading> = emptyList(),
    )

    // What the person does

    fun open(name: String) = happen("open", "page" to JsonPrimitive(name))

    /** A row's control, with what it was set to; a sealed field's words go by [seal]. */
    fun press(row: String, value: String = "") = happen("press", "row" to JsonPrimitive(row), "value" to JsonPrimitive(value))

    /** A sealed field's button: the script hears which row, and the words wait here for its yes. */
    fun seal(row: String, text: String) = happen("press", "row" to JsonPrimitive(row), sealing = Sealed(row, text))

    fun back() = happen("back")
    fun close() { if (_page.value != null) happen("close") }

    /** The connection changed, the app is in front again or the computer changed a setting: the page reads again. */
    fun returned() { if (_page.value != null) happen(if (home.inReach) "reached" else "look") }

    // What the computer says

    private fun facts(): JsonElement {
        // Out of reach, nobody knows whether this phone may change things; the script sends nothing then.
        val may = home.canChange || !home.inReach
        val why = home.changeRefusal.takeIf { !may }
        return PhoneJson.obj(
            "home" to JsonPrimitive(home.name), "canChange" to JsonPrimitive(may), "reached" to JsonPrimitive(home.inReach),
            "asksOwner" to JsonPrimitive(true), "changes" to JsonArray(home.changes.map(::JsonPrimitive)),
            "answers" to JsonObject(answers.toMap()), "refused" to JsonObject(refused.toMap()),
            "now" to JsonPrimitive(System.currentTimeMillis()),
            *listOfNotNull(why?.let { "why" to JsonPrimitive(it) }).toTypedArray(),
        )
    }

    private fun happen(type: String, vararg fields: Pair<String, JsonElement>, sealing: Sealed? = null) {
        val fresh = UUID.randomUUID().toString()
        val event = PhoneJson.obj("type" to JsonPrimitive(type), "fresh" to JsonPrimitive(fresh), *fields)
        scope.launch {
            turn.withLock {
                val out = step(event) ?: return@withLock
                state = out.state
                _page.value = out.view
                // Words are kept only for the change this very press started, so a yes never sends others in their place.
                if (sealing != null && (state["pending"]["id"].text == fresh || state["asking"]["row"].text == sealing.row ||
                        out.effects.any { it.kind == "send" && it.id == fresh })) held = sealing
                val sealed = held
                if (sealed?.row != (state["pending"]["row"].text ?: state["asking"]["row"].text)) held = null
                out.effects.forEach { run(it, sealed) }
            }
        }
    }

    private suspend fun step(event: JsonElement): Output? {
        val script = script ?: return null
        return try {
            val input = PhoneJson.write(PhoneJson.obj("state" to state, "event" to event, "facts" to facts()))
            PhoneJson.format.decodeFromString(Output.serializer(), script.page("settings", input))
        } catch (error: CancellationException) { throw error } catch (_: Exception) { null }
    }

    private fun run(effect: Effect, sealed: Sealed?) {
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
                    happen("confirmed", "id" to JsonPrimitive(id), "answer" to JsonPrimitive(answer))
                }
            }
            "send" -> effect.id?.let { id -> scope.launch { send(id, effect, sealed) } }
            "read" -> effect.reads.forEach(::read)
        }
    }

    private suspend fun send(id: String, effect: Effect, sealed: Sealed?) {
        val row = effect.sealed
        val args = if (row == null) effect.args else effect.args.map { filled(it, row, sealed?.takeIf { held -> held.row == row }?.text) }
        val back = mutableListOf<Pair<String, JsonElement>>("id" to JsonPrimitive(id))
        try {
            val value = home.ask(request(effect.channel), args, !effect.long)
            effect.takes?.let { take(it, value) }
            back += "value" to value
            back += "ok" to JsonPrimitive(true)
        } catch (error: Exception) {
            if (error is CancellationException) currentCoroutineContext().ensureActive()
            back += "ok" to JsonPrimitive(false)
            // A change the connection dropped may have gone through: the page reads what the computer holds, never guesses.
            back += when (error) {
                is PhoneError.Unavailable, is PhoneError.Unconfirmed, is CancellationException -> "away" to JsonPrimitive(true)
                else -> "error" to JsonPrimitive(error.message.orEmpty())
            }
        }
        happen("sent", *back.toTypedArray())
    }

    private fun read(reading: Reading) {
        val turn = (asked[reading.name] ?: 0) + 1
        asked[reading.name] = turn
        scope.launch {
            try {
                val value = home.ask(request(reading.channel), reading.args, true)
                if (asked[reading.name] != turn) return@launch
                take(reading.name, value)
            } catch (error: Exception) {
                currentCoroutineContext().ensureActive()
                // Out of reach the last answer stays, and the page reads again once the computer is back.
                if (error is PhoneError.Unavailable || error is CancellationException || asked[reading.name] != turn) return@launch
                refused[reading.name] = JsonPrimitive(error.message.orEmpty())
            }
            happen("look")
        }
    }

    /** An answer takes its name over, from any read of it still on its way. */
    private fun take(name: String, value: JsonElement) {
        asked[name] = (asked[name] ?: 0) + 1
        answers[name] = value
        refused.remove(name)
    }

    private fun request(channel: String?): PhoneRequest = PhoneRequest.entries.firstOrNull { it.raw == channel } ?: throw PhoneError.InvalidReply

    /** The request with its one hole filled by what the field held; with nothing held, the hole stays and the computer refuses it. */
    private fun filled(value: JsonElement, row: String, text: String?): JsonElement = when (value) {
        is JsonObject ->
            if (text != null && value == JsonObject(mapOf(PhoneContract.sealedHole to JsonPrimitive(row)))) JsonPrimitive(text)
            else JsonObject(value.mapValues { filled(it.value, row, text) })
        is JsonArray -> JsonArray(value.map { filled(it, row, text) })
        else -> value
    }
}
