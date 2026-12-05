package com.getinfinitary.android.net

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import org.json.JSONArray
import org.json.JSONObject
import com.getinfinitary.android.R

/** The computer's own Settings pages the phone shows (docs/android.md, "Settings pages in the computer's words"). */
enum class SettingsSection { Intelligence, Automation, Usage, Projects, Runbooks }

/**
 * The phone's Settings pages over the computer's own Settings, as the iPhone's `PhoneSettings`: each page reads what the
 * computer's page reads, hands it to the computer's own row rules ([build], the bundled `SettingsWords` script) and keeps
 * the rows they answer. A page the computer does not answer stays null and its row stays off Settings; out of reach, the
 * last reading stays. What a page changes goes through the computer's existing actions, and signing in stays on the computer.
 */
class SettingsPages(
    /** A read on the connection: the computer's answer, or a [PhoneError]. */
    private val reader: suspend (channel: String, args: JSONArray) -> Any?,
    /** A change on the connection: refused while the computer is out of reach or lets this phone only read. */
    private val writer: suspend (channel: String, args: JSONArray) -> Any?,
    /** One page from the computer's raw answers, or null when the script cannot build it. */
    private val build: suspend (page: String, input: JSONObject) -> JSONObject?,
    private val home: () -> String,
    private val previewsRule: () -> Boolean,
    private val canChange: () -> Boolean,
    private val now: () -> Long = System::currentTimeMillis,
) {
    var intelligence by mutableStateOf<JSONObject?>(null); private set
    var automation by mutableStateOf<JSONObject?>(null); private set
    var usage by mutableStateOf<JSONObject?>(null); private set
    var projects by mutableStateOf<JSONObject?>(null); private set
    var runbooks by mutableStateOf<JSONObject?>(null); private set
    /** The automation whose page is open. */
    var rule by mutableStateOf<JSONObject?>(null); private set
    /** Whether every page has been asked for once, so Settings can show its rows together. */
    var read by mutableStateOf(false); private set
    /** What is changing now, by its row's id: that row's control waits for the computer's answer. */
    val changing = mutableStateListOf<String>()
    /** Why the last change did not go through. */
    var problem by mutableStateOf<PhoneError?>(null)

    private sealed interface Answer {
        data class Value(val value: Any?) : Answer
        data object Away : Answer
        data object Refused : Answer
    }

    private val answers = mutableMapOf<String, Any?>()
    private var usagePeriod = "30d"
    private var usageUnit = "tokens"
    private var ruleId: String? = null
    private var ruleDates: Any? = JSONObject.NULL
    private var ruleRuns: Any? = JSONObject.NULL
    private var ruleHeld: String? = null
    private var away = false

    val canChangeNow: Boolean get() = canChange()

    /** Every page again, for the Settings list's one-line summaries. */
    suspend fun refresh() {
        coroutineScope {
            val reads = SettingsSection.entries.map { async { refresh(it) } }
            reads.forEach { it.await() }
        }
        read = true
    }

    suspend fun refresh(section: SettingsSection) = when (section) {
        SettingsSection.Intelligence -> readIntelligence()
        SettingsSection.Automation -> readAutomation()
        SettingsSection.Usage -> readUsage()
        SettingsSection.Projects -> readProjects()
        SettingsSection.Runbooks -> readRunbooks()
    }

    // Intelligence

    private suspend fun readIntelligence() {
        val (own, flagship, devices) = coroutineScope {
            val reads = listOf("accounts" to ACCOUNTS, "quota" to QUOTA, "providers" to PROVIDERS).map { (name, channel) -> async { name to ask(channel) } }
            val first = async { ask(FIRSTMATE_ACCOUNT) }
            val devices = readDevices()
            Triple(reads.map { it.await() }, first.await(), devices)
        }
        if (!keep(own)) {
            if (!away) intelligence = null
            return
        }
        take("flagship", flagship, JSONObject.NULL)
        take("devices", devices, JSONObject.NULL)
        buildIntelligence()
    }

    private suspend fun buildIntelligence() {
        val accounts = answers["accounts"] ?: return
        val quota = answers["quota"] ?: return
        val providers = answers["providers"] ?: return
        intelligence = page("intelligence", JSONObject().put("accounts", accounts).put("snapshot", quota).put("providers", providers)
            .put("devices", answers["devices"] as? JSONArray ?: JSONArray()).put("firstmateAccount", answers["flagship"] ?: JSONObject.NULL)
            .put("home", home()).put("now", now().toDouble()), intelligence)
    }

    /** The other computers that run work and their sign-ins, or null where the computer offers no Devices. */
    private suspend fun readDevices(): Answer = when (val shown = ask(DEVICES_SHOWN)) {
        is Answer.Value -> if ((shown.value as? JSONObject)?.optBoolean("shown") == true) ask(DEVICE_SIGN_INS) else Answer.Value(JSONObject.NULL)
        Answer.Away -> Answer.Away
        Answer.Refused -> Answer.Refused
    }

    // Automation

    private suspend fun readAutomation() {
        // The projects a rule names come with the list, so a rule's page names its project as it opens.
        val (list, names) = coroutineScope {
            val list = async { ask(AUTOMATIONS) }
            val names = async { ask(PROJECT_NAMES) }
            list.await() to names.await()
        }
        if (!keep(listOf("automations" to list))) {
            if (!away) { automation = null; rule = null }
            return
        }
        take("names", names, JSONArray())
        buildAutomation()
        ruleId?.let { readRule(it) }
    }

    private suspend fun buildAutomation() {
        val list = answers["automations"] ?: return
        automation = page("automation", JSONObject().put("list", list).put("home", home()), automation)
        buildRule()
    }

    /** Opens one automation's page with what the list already says; reading Automation again adds its next dates and runs. */
    suspend fun openRule(id: String) {
        ruleId = id; rule = null; ruleHeld = null; ruleDates = JSONObject.NULL; ruleRuns = JSONObject.NULL
        buildRule()
    }

    fun closeRule() { ruleId = null; rule = null; ruleHeld = null }

    private fun saved(id: String): JSONObject? = ((answers["automations"] as? JSONObject)?.optJSONArray("rules")?.objects() ?: emptyList()).firstOrNull { it.optString("id") == id }

    private suspend fun readRule(id: String) {
        val saved = saved(id) ?: return
        // The rule's id beside its schedule, so an hourly rule's dates start at its own next run, as its Next run says.
        val previewArgs = JSONArray().put(saved.opt("spec") ?: JSONObject()).apply { if (previewsRule()) put(JSONObject().put("rule", id)) }
        val (dates, runs, integrations) = coroutineScope {
            val dates = async { ask(AUTOMATION_PREVIEW, previewArgs) }
            val runs = async { ask(AUTOMATION_HISTORY, JSONArray().put(id)) }
            // Only a rule that listens to an integration names one.
            val integrations = if (saved.optJSONObject("spec")?.optString("kind") == "event") async { ask(INTEGRATIONS) } else null
            Triple(dates.await(), runs.await(), integrations?.await() ?: Answer.Value(JSONObject.NULL))
        }
        if (ruleId != id) return
        if (ruleHeld != id) { ruleDates = JSONObject.NULL; ruleRuns = JSONObject.NULL }
        ruleHeld = id
        (dates as? Answer.Value)?.let { ruleDates = (it.value as? JSONObject)?.opt("dates") ?: JSONObject.NULL }
        (runs as? Answer.Value)?.let { ruleRuns = it.value ?: JSONObject.NULL }
        take("integrations", integrations, JSONObject.NULL)
        buildRule()
    }

    private suspend fun buildRule() {
        val id = ruleId ?: return
        // A rule deleted on the computer leaves its page.
        val saved = saved(id) ?: run { rule = null; return }
        val held = ruleHeld == id
        rule = page("automationRule", JSONObject().put("rule", saved).put("dates", if (held) ruleDates else JSONObject.NULL)
            .put("runs", if (held) ruleRuns else JSONObject.NULL).put("projects", answers["names"] ?: JSONArray())
            .put("integrations", answers["integrations"] ?: JSONObject.NULL).put("home", home()).put("now", now().toDouble()),
            rule?.takeIf { it.optString("id") == id })
    }

    /** Pause or Resume, as the computer's own button does. */
    suspend fun setRule(id: String, action: String) {
        perform(id) { send(AUTOMATION_STATE, JSONArray().put(id).put(action)); readAutomation() }
    }

    suspend fun pauseAll() {
        perform("pause-all") { send(AUTOMATION_PAUSE_ALL, JSONArray()); readAutomation() }
    }

    /** Turns the open draft on with the save its review showed. */
    suspend fun turnOn(): Boolean {
        val open = rule ?: return false
        val save = open.optJSONObject("review")?.optJSONObject("save") ?: return false
        return perform(open.optString("id")) { send(AUTOMATION_SAVE, JSONArray().put(save)); readAutomation() }
    }

    // Usage

    private suspend fun readUsage() {
        val period = usagePeriod
        val answer = ask(USAGE_SUMMARY, JSONArray().put(JSONObject().put("period", period).put("scope", "all")))
        if (period != usagePeriod) return
        if (!keep(listOf("summary" to answer))) {
            if (!away) usage = null
            return
        }
        buildUsage()
    }

    private suspend fun buildUsage() {
        val summary = answers["summary"] ?: return
        usage = page("usage", JSONObject().put("summary", summary).put("unit", usageUnit).put("home", home()), usage)
    }

    suspend fun setUsage(period: String) {
        if (period == usagePeriod) return
        usagePeriod = period
        readUsage()
    }

    /** The other unit is another reading of the same answer: nothing is asked again. */
    suspend fun setUsageUnit(unit: String) {
        if (unit == usageUnit) return
        usageUnit = unit
        buildUsage()
    }

    // Projects

    private suspend fun readProjects() {
        val (repos, folder, names, devices) = coroutineScope {
            val repos = async { ask(REPOS) }
            val folder = async { ask(REPOS_FOLDER) }
            val names = async { ask(PROJECT_NAMES) }
            val devices = readDevices()
            listOf(repos.await(), folder.await(), names.await(), devices)
        }
        if (!keep(listOf("repos" to repos))) {
            if (!away) projects = null
            return
        }
        take("folder", folder, JSONObject.NULL)
        take("names", names, JSONArray())
        take("devices", devices, JSONObject.NULL)
        buildProjects()
    }

    private suspend fun buildProjects() {
        val repos = answers["repos"] ?: return
        projects = page("projects", JSONObject().put("repos", repos).put("projects", answers["names"] ?: JSONArray())
            .put("folder", (answers["folder"] as? JSONObject)?.opt("path") ?: JSONObject.NULL).put("devices", answers["devices"] ?: JSONObject.NULL)
            .put("home", home()), projects)
    }

    /** One standing choice of a project, saved through the computer's own project settings. */
    suspend fun configure(id: String, patch: JSONObject) {
        perform(id) { send(PROJECT_CONFIGURE, JSONArray().put(id).put(patch)); readProjects() }
    }

    // Runbooks

    private suspend fun readRunbooks() {
        if (!keep(listOf("books" to ask(RUNBOOKS)))) {
            if (!away) runbooks = null
            return
        }
        buildRunbooks()
    }

    private suspend fun buildRunbooks() {
        val books = answers["books"] ?: return
        runbooks = page("runbooks", JSONObject().put("books", books).put("home", home()), runbooks)
    }

    suspend fun setRunbook(id: String, on: Boolean) {
        perform(id) { answers["books"] = send(RUNBOOK_SET, JSONArray().put(id).put(on)); buildRunbooks() }
    }

    // Reading and changing

    private suspend fun ask(channel: String, args: JSONArray = JSONArray()): Answer = try {
        Answer.Value(reader(channel, args))
    } catch (_: TimeoutCancellationException) {
        Answer.Away
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: PhoneError) {
        if (error.words == R.string.phoneJoinUnavailable || error.words == R.string.phoneJoinUnconfirmed) Answer.Away else Answer.Refused
    }

    private fun keep(read: List<Pair<String, Answer>>): Boolean {
        away = false
        val values = mutableListOf<Pair<String, Any?>>()
        for ((name, answer) in read) when (answer) {
            is Answer.Value -> values += name to answer.value
            Answer.Away -> away = true
            Answer.Refused -> { read.forEach { answers.remove(it.first) }; return false }
        }
        if (away) return false
        values.forEach { (name, value) -> answers[name] = value }
        return true
    }

    /** An answer a page can do without: refused, it reads as [otherwise]; out of reach, the last one stays. */
    private fun take(name: String, answer: Answer, otherwise: Any) {
        when (answer) {
            is Answer.Value -> answers[name] = answer.value
            Answer.Refused -> answers[name] = otherwise
            Answer.Away -> if (!answers.containsKey(name)) answers[name] = otherwise
        }
    }

    private suspend fun page(name: String, input: JSONObject, last: JSONObject?): JSONObject? = build(name, input) ?: last

    private suspend fun perform(id: String, work: suspend () -> Unit): Boolean {
        if (!canChange() || id in changing) return false
        changing += id; problem = null
        return try { work(); true } catch (cancelled: CancellationException) { throw cancelled } catch (error: PhoneError) { problem = error; false } finally { changing -= id }
    }

    private suspend fun send(channel: String, args: JSONArray): Any? = writer(channel, args)

    companion object {
        const val ACCOUNTS = "inf:accounts:list"
        const val QUOTA = "inf:quota:snapshot"
        const val PROVIDERS = "inf:auth:providers"
        const val FIRSTMATE_ACCOUNT = "inf:settings:firstmate-account:get"
        const val DEVICES_SHOWN = "inf:devices:shown"
        const val DEVICE_SIGN_INS = "inf:devices:sign-ins"
        const val AUTOMATIONS = "inf:automation:list"
        const val AUTOMATION_HISTORY = "inf:automation:history"
        const val AUTOMATION_PREVIEW = "inf:automation:preview"
        const val AUTOMATION_STATE = "inf:automation:state"
        const val AUTOMATION_PAUSE_ALL = "inf:automation:pause-all"
        const val AUTOMATION_SAVE = "inf:automation:save"
        const val PROJECT_NAMES = "inf:projects:list"
        const val USAGE_SUMMARY = "inf:usage:summary"
        const val REPOS = "inf:repos:list"
        const val REPOS_FOLDER = "inf:repos:folder"
        const val PROJECT_CONFIGURE = "inf:repos:configure"
        const val RUNBOOKS = "inf:settings:runbooks:get"
        const val RUNBOOK_SET = "inf:settings:runbooks:set"
        const val INTEGRATIONS = "inf:integrations:list"

        /** The pushes and events the computer's own Settings pages read again on (`settingsPushes`, `settingsEvents` on the iPhone). */
        val PUSHES = setOf("inf:quota", "inf:models:changed", "inf:devices:sign-ins")
        val EVENTS = setOf("firstmate_note", "personalized", "repo_setup", "repo_configured", "repo_runs_on", "repo_batch", "repo_queue", "repo_unregistered")
    }
}
