package com.getinfinitary.kit

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * What the app adds to the computer's own steps (docs/android/integrations.md): it asks the owner once for each
 * `confirm`, puts a typed key into the one request its own submit led to and never into the script, hands a pasted
 * address to the one page its form names, and leaves a page it does not wait for to Google's row. What each step says is
 * `phoneIntegrations.test.ts`'s, and the rules across every order `phone-integration-rules.bounded.test.ts`'s.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class PhoneConnectionsTest {
    private class Home : ConnectionsHome {
        val asked = mutableListOf<Pair<PhoneRequest, List<JsonElement>>>()
        override suspend fun ask(channel: PhoneRequest, args: List<JsonElement>, waits: Boolean): JsonElement {
            asked += channel to args
            if (channel == PhoneRequest.`signInStore`) return store.await()
            if (channel == PhoneRequest.`integrations`) return StandInComputer.json(mapOf("integrations" to emptyList<String>()))
            return if (channel == PhoneRequest.`signInReturn`) StandInComputer.json(mapOf("status" to 400, "page" to "")) else JsonNull
        }
        override val name = "harbor"
        override var inReach = true
        override val canChange = true
        override val connectsFromPhones = true
        /** What the computer can keep, answered once the test says so. */
        var store = CompletableDeferred<JsonElement>()
        var holdsWhileAway = false
        override fun holdWhileAway(owner: Any, holds: Boolean) { holdsWhileAway = holds }
        override var onPage: ((PhoneSignInPage) -> Boolean)? = null
        override var onEnded: ((String) -> Unit)? = null
        override var onView: ((JsonElement) -> Unit)? = null
        override var onStoreChanged: (() -> Unit)? = null
        fun sent(channel: PhoneRequest) = asked.filter { it.first == channel }.map { PhoneJson.write(it.second.single()) }
    }

    private class Harness(test: TestScope, private val answer: PhoneBrowserGate.Answer = PhoneBrowserGate.Answer.Yes) {
        val home = Home()
        val events = mutableListOf<JsonElement>()
        val reasons = mutableListOf<String>()
        /** What the script answers by the event's type, given the first submit's own name; anything else keeps the step and waits for nothing. */
        val says = mutableMapOf<String, (first: String) -> JsonElement>()
        private val script = PhoneSettingsScript { name, input ->
            val facts = PhoneJson.format.parseToJsonElement(input)["facts"]
            if (name != "connection") return@PhoneSettingsScript PhoneJson.write(StandInComputer.json(mapOf(
                "title" to "${facts["view"] !is JsonNull} ${facts["store"].text}", "rows" to emptyList<String>(), "addTitle" to "Add", "adds" to emptyList<String>())))
            val event = PhoneJson.format.parseToJsonElement(input)["event"] ?: error("no event")
            events += event
            val first = events.firstOrNull { it["type"].text == "typed" }["fresh"].text.orEmpty()
            PhoneJson.write(says[event["type"].text]?.invoke(first) ?: out(token))
        }
        val connections = PhoneConnections(home, script, test.backgroundScope, { reasons += it; answer })
        fun event(type: String) = events.last { it["type"].text == type }
    }

    private companion object {
        fun out(form: Map<String, Any?>, vararg effects: Map<String, Any?>, waits: Boolean = false): JsonElement = StandInComputer.json(mapOf(
            "state" to mapOf("at" to "flow"), "waits" to waits, "effects" to effects.toList(),
            "step" to mapOf(
                "id" to "s", "title" to "Connect", "form" to form,
                *listOf("lines", "how", "choices", "notes", "links", "buttons").map { it to emptyList<String>() }.toTypedArray(),
            ),
        ))
        val token = mapOf(
            "fields" to listOf(mapOf("id" to "token", "label" to "Bot token", "secret" to true), mapOf("id" to "name", "label" to "Name", "secret" to false)),
            "send" to "Connect", "sending" to false,
        )
        val address = mapOf(
            "fields" to listOf(mapOf("id" to "address", "label" to "Address", "secret" to false)), "send" to "Send", "sending" to false, "returns" to "page-1",
        )
        fun confirm(id: String) = mapOf("do" to "confirm", "id" to id, "reason" to "Connect Discord on harbor")
        fun send(id: String) = mapOf(
            "do" to "send", "id" to id, "channel" to "inf:integrations:discord",
            "args" to listOf(mapOf("ask" to "add", "token" to mapOf("\$typed" to "token"))),
        )
    }

    @Test fun aTypedKeyGoesOnlyIntoTheRequestItsOwnerConfirmed() = runTest {
        val t = Harness(this)
        t.says["typed"] = { out(token, confirm(it)) }
        t.says["confirmed"] = { out(token, send(it)) }
        t.connections.add("discord")
        runCurrent()
        t.connections.submit(mapOf("token" to " the-key ", "name" to "Bot"))
        runCurrent()
        assertEquals(listOf("Connect Discord on harbor"), t.reasons)
        assertEquals(listOf("""{"ask":"add","token":"the-key"}"""), t.home.sent(PhoneRequest.`integrationDiscord`))
        assertEquals("""["token"]""", PhoneJson.write(t.event("typed")["filled"]!!))
        assertEquals("""{"name":"Bot"}""", PhoneJson.write(t.event("typed")["values"]!!))
        assertTrue(t.event("sent")["ok"].flag)
        assertFalse("The script never holds what was typed", t.events.any { PhoneJson.write(it).contains("the-key") })
    }

    @Test fun aKeyIsGoneOnceItsOwnerSaidNo() = runTest {
        val t = Harness(this, PhoneBrowserGate.Answer.No)
        t.says["typed"] = { out(token, confirm(it)) }
        t.says["press"] = { out(token, send(it)) }
        t.connections.add("discord")
        runCurrent()
        t.connections.submit(mapOf("token" to "the-key", "name" to ""))
        runCurrent()
        assertEquals("no", t.event("confirmed")["answer"].text)
        t.connections.press("late")
        runCurrent()
        assertEquals(listOf("""{"ask":"add","token":null}"""), t.home.sent(PhoneRequest.`integrationDiscord`))
    }

    @Test fun aPastedAddressGoesToThePageItsFormNames() = runTest {
        val t = Harness(this)
        t.says["add"] = { out(address) }
        t.says["returned"] = { out(address) }
        t.connections.add("linear")
        runCurrent()
        t.connections.submit(mapOf("address" to "http://127.0.0.1:1/?code=c"))
        runCurrent()
        assertEquals(listOf("""{"id":"page-1","address":"http://127.0.0.1:1/?code=c"}"""), t.home.sent(PhoneRequest.`signInReturn`))
        assertEquals(400, t.event("returned")["status"].whole)
        assertFalse("The script never holds the address", t.events.any { PhoneJson.write(it).contains("code=c") })
    }

    @Test fun aPageIsGooglesUnlessThisWaitsForOne() = runTest {
        val t = Harness(this)
        val page = PhoneSignInPage("https://linear.app/authorize", "page-1", 53682)
        assertFalse(t.home.onPage!!(page))
        t.says["add"] = { out(token, waits = true) }
        t.says["page"] = { out(token, waits = true) }
        t.connections.add("linear")
        runCurrent()
        // The browser covers the app while the sign-in waits, so the connection is kept for its return.
        assertTrue(t.home.holdsWhileAway)
        assertTrue(t.home.onPage!!(page))
        runCurrent()
        assertEquals("page-1", t.event("page")["id"].text)
        t.connections.press("cancel")
        runCurrent()
        assertFalse(t.home.holdsWhileAway)
        assertFalse(t.home.onPage!!(page))
    }

    /** A server's secret store can take half a minute to answer, which holds up nothing else the page shows. */
    @Test fun theConnectionsAreDrawnWhileTheStoreIsStillRead() = runTest {
        val t = Harness(this)
        backgroundScope.launch { t.connections.read() }
        runCurrent()
        assertEquals("true null", t.connections.state.value.listed?.title)
        t.home.store.completeExceptionally(IllegalStateException("No answer"))
        runCurrent()
        assertEquals("A computer that could not say is not still being asked", "true unavailable", t.connections.state.value.listed?.title)
        t.home.store = CompletableDeferred(StandInComputer.json(mapOf("store" to "ready")))
        backgroundScope.launch { t.connections.read() }
        runCurrent()
        assertEquals("true ready", t.connections.state.value.listed?.title)
    }

    /** A keyring opened from this phone's Secrets approvals, with Settings left open behind it. */
    @Test fun theStoreIsReadAgainOnceTheComputersSecretsChanged() = runTest {
        val t = Harness(this)
        fun store(said: String) = StandInComputer.json(mapOf("store" to said))
        fun asks() = t.home.asked.count { it.first == PhoneRequest.`signInStore` }
        t.home.onStoreChanged!!()
        runCurrent()
        assertEquals("Nothing is read before Settings asks", 0, asks())
        val first = t.home.store
        backgroundScope.launch { t.connections.read() }
        runCurrent()
        val second = CompletableDeferred<JsonElement>()
        t.home.store = second
        t.home.onStoreChanged!!()
        runCurrent()
        assertEquals("The change leads to another reading", 2, asks())
        repeat(2) { t.home.onStoreChanged!!() }
        runCurrent()
        assertEquals("One such reading is out at a time", 2, asks())
        t.home.store = CompletableDeferred(store("ready"))
        second.complete(store("locked-typed"))
        runCurrent()
        assertEquals("The changes heard meanwhile lead to one more", 3, asks())
        assertEquals("true ready", t.connections.state.value.listed?.title)
        first.complete(store("no-keyring-typed"))
        runCurrent()
        assertEquals("An older answer that comes late changes nothing", "true ready", t.connections.state.value.listed?.title)
    }
}
