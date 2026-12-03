package com.getinfinitary.android.ui

import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.Uri
import android.provider.Settings
import android.text.format.DateUtils
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.foundation.layout.size
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.RadioButton
import androidx.compose.material3.RadioButtonDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.getinfinitary.android.BuildConfig
import com.getinfinitary.android.Foreground
import com.getinfinitary.android.Notices
import com.getinfinitary.android.R
import com.getinfinitary.android.net.GoogleSignIn
import com.getinfinitary.android.net.KeptMacs
import com.getinfinitary.android.net.PinnedTransport
import com.getinfinitary.android.net.Reach
import com.getinfinitary.android.net.Session
import com.getinfinitary.android.net.SettingsPages
import com.getinfinitary.android.net.SettingsScript
import com.getinfinitary.android.net.look
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Activity: the computer's recent feed, newest first, each line with its kind's color and its task's key. */
@Composable
fun ActivityScreen(session: Session) {
    val palette = LocalPalette.current
    if (session.feed.isEmpty()) {
        Text(stringResource(R.string.phoneActivityEmpty), style = Type.body, color = palette.secondary, modifier = Modifier.padding(DesignTokens.space5))
        return
    }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = androidx.compose.foundation.layout.PaddingValues(DesignTokens.space4)) {
        items(session.feed) { line ->
            Row(Modifier.fillMaxWidth().padding(vertical = DesignTokens.space2), horizontalArrangement = Arrangement.spacedBy(DesignTokens.space3)) {
                Dot(when (line.optString("kind")) {
                    "ok" -> palette.ok
                    "warn" -> palette.warning
                    "danger" -> palette.danger
                    "you" -> palette.captain
                    else -> palette.idle
                }, Modifier.padding(top = 7.dp))
                Column(Modifier.weight(1f)) {
                    Text(line.optString("text"), style = Type.callout, color = palette.text)
                    Row(horizontalArrangement = Arrangement.spacedBy(DesignTokens.space2)) {
                        line.optString("taskKey").takeIf { it.isNotEmpty() }?.let { Text(it, style = Type.data, color = palette.muted) }
                        Text(DateUtils.getRelativeTimeSpanString(line.optDouble("at").toLong()).toString(), style = Type.data, color = palette.muted)
                    }
                }
            }
            HorizontalDivider(color = palette.line)
        }
    }
}

/**
 * Settings: the computers (the one shown, the other kept ones, Add another computer), then the sections in the iPhone's
 * order: General, Appearance, the computer's own pages (Projects, Intelligence, Runbooks, Usage, Automation), Integrations
 * and Devices (docs/android.md, "Settings"). A page the computer does not answer stays off the list. Leave sits on the
 * computer shown while it is in reach, Forget while it is not; each asks first.
 */
@Composable
fun SettingsScreen(
    session: Session, kept: KeptMacs, appearance: Appearance, onShow: (pin: String) -> Unit, onAdd: () -> Unit,
    onLeave: () -> Unit, onForget: () -> Unit,
) {
    val context = LocalContext.current
    val sample = session.isSample
    // The computer's own pages: read through the connection, built by the computer's own rules (SettingsScript).
    val script = remember(session) { SettingsScript(context) }
    DisposableEffect(script) { onDispose { script.close() } }
    val pages = remember(session) {
        SettingsPages(
            reader = { channel, args -> session.invoke(channel, args) }, writer = { channel, args -> session.change(channel, args) },
            build = { page, input -> script.page(page, input) }, home = { session.computerName },
            previewsRule = { session.features.previewsRule }, canChange = { session.canChange },
        )
    }
    val google = remember(session) { GoogleSignIn(session, kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.Main.immediate + kotlinx.coroutines.SupervisorJob())) }
    DisposableEffect(google) { onDispose { google.close() } }
    var route by rememberSaveable { mutableStateOf(SettingsRoute.List.key) }
    fun go(to: String) { route = to }
    val list: @Composable () -> Unit = { SettingsList(session, kept, pages, google, onShow, onAdd, onLeave, onForget, ::go) }
    // Read again when the computer comes back, the app returns to the front, or the computer says a page's facts changed.
    LaunchedEffect(session.reach, Foreground.resumes, session.settingsRevision) {
        // The sample answers none of the computer's pages.
        if (session.reach != Reach.Live || session.isSample) return@LaunchedEffect
        pages.refresh()
        google.refresh()
        runCatching { session.readHomeUpdate() }
        runCatching { session.readCrewGrouping() }
        session.readOwnThemes()?.let { appearance.keepOwn(kept.shown?.pin ?: return@let, it) }
    }
    val path = route.split(":", limit = 2)
    val back = { route = if (path[0] == "rule" || path[0] == "review") (if (path[0] == "review") "rule:${path[1]}" else SettingsRoute.Automation.key) else if (path[0] == "project") SettingsRoute.Projects.key else SettingsRoute.List.key }
    LaunchedEffect(route) {
        if (path[0] == "rule" || path[0] == "review") pages.openRule(path[1]) else if (path[0] != "review") pages.closeRule()
    }
    when (path[0]) {
        SettingsRoute.General.key -> SettingsPage({ go(SettingsRoute.List.key) }) {
            if (session.features.updates && session.homeUpdate != null) Panel { HomeUpdateRow(session) }
            Panel { LanguageRow(session.computerName) }
            SettingsFooter()
        }
        SettingsRoute.Appearance.key -> SettingsPage({ go(SettingsRoute.List.key) }) {
            val projects = session.projects.count { it.optBoolean("archived") != true && it.optJSONObject("repo")?.let { repo -> repo.optString("kind") != "personal" } == true }
            AppearanceSection(session, appearance, showGrouping = session.features.groupsCrew && (session.crewGrouping == "project" || projects >= 2))
        }
        SettingsRoute.Intelligence.key -> pages.intelligence?.let { IntelligencePage(it) { go(SettingsRoute.List.key) } } ?: list()
        SettingsRoute.Usage.key -> pages.usage?.let { UsagePage(it, pages) { go(SettingsRoute.List.key) } } ?: list()
        SettingsRoute.Runbooks.key -> pages.runbooks?.let { RunbooksPage(it, pages) { go(SettingsRoute.List.key) } } ?: list()
        SettingsRoute.Projects.key -> pages.projects?.let { ProjectsPage(it, { id -> go("project:$id") }) { go(SettingsRoute.List.key) } } ?: list()
        "project" -> pages.projects?.list("projects")?.firstOrNull { it.optString("id") == path[1] }?.let { ProjectPage(it, pages, back) } ?: list()
        SettingsRoute.Automation.key -> pages.automation?.let { AutomationPage(it, pages, { id -> go("rule:$id") }) { go(SettingsRoute.List.key) } } ?: list()
        "rule" -> pages.rule?.let { RulePage(it, pages, { go("review:${path[1]}") }, back) } ?: Unit
        "review" -> pages.rule?.let { RuleReviewPage(it, pages, back) } ?: Unit
        SettingsRoute.Integrations.key -> SettingsPage({ go(SettingsRoute.List.key) }) { Panel { GoogleSection(session, google) } }
        SettingsRoute.Devices.key -> SettingsPage({ go(SettingsRoute.List.key) }) { NotificationsRow(session) }
        else -> list()
    }
}

/** The places Settings opens, by the key its row routes to. */
enum class SettingsRoute(val key: String) {
    List("list"), General("general"), Appearance("appearance"), Projects("projects"), Intelligence("intelligence"), Runbooks("runbooks"),
    Usage("usage"), Automation("automation"), Integrations("integrations"), Devices("devices"),
}

@Composable
private fun SettingsFooter() {
    val palette = LocalPalette.current
    val context = LocalContext.current
    Text(words(R.string.phoneSettingsVersion, "version" to BuildConfig.VERSION_NAME), style = Type.data, color = palette.muted)
    Text(stringResource(R.string.phoneSettingsPrivacy), style = Type.callout, color = palette.accent,
        modifier = Modifier.heightIn(min = 48.dp).clickable { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(PRIVACY_POLICY_PAGE))) })
}

@Composable
private fun SettingsList(
    session: Session, kept: KeptMacs, pages: SettingsPages, google: GoogleSignIn, onShow: (pin: String) -> Unit, onAdd: () -> Unit,
    onLeave: () -> Unit, onForget: () -> Unit, go: (String) -> Unit,
) {
    val sample = session.isSample
    val palette = LocalPalette.current
    var leaving by remember { mutableStateOf(false) }
    // Whether each other kept computer answers from here; the phone never switches because of it.
    val answers = remember { mutableStateMapOf<String, Boolean>() }
    val network = networkChanges()
    LaunchedEffect(kept.others.map { it.pin }, Foreground.resumes, network) {
        answers.clear()
        withContext(Dispatchers.IO) {
            look(kept.others, { mac, address -> PinnedTransport(mac.pin, pairing = true).answers(address) }) { pin, answered -> answers[pin] = answered }
        }
    }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(DesignTokens.space4), verticalArrangement = Arrangement.spacedBy(DesignTokens.space4)) {
        Micro(stringResource(R.string.phoneComputerTitle))
        Panel {
            Row(Modifier.padding(DesignTokens.space4), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(DesignTokens.space3)) {
                Dot(reachColor(session.reach))
                Column(Modifier.weight(1f)) {
                    Text(session.computerName, style = Type.headline, color = palette.text)
                    Text(stringResource(R.string.phoneComputerCurrentConnection), style = Type.caption, color = palette.secondary)
                    Text(if (sample) stringResource(R.string.phoneSampleReach) else reachWords(session.reach, session.catchingUp), style = Type.caption, color = palette.secondary)
                }
                // Leaving the sample asks nothing: there is no computer to tell and nothing kept.
                if (sample) ChoiceButton(stringResource(R.string.phoneSampleLeave), Choice.Secondary) { onForget() }
                else ChoiceButton(stringResource(if (exitIsLeave(session.reach)) R.string.phoneComputerLeaveShort else R.string.phoneComputerForgetShort), Choice.Danger) { leaving = true }
            }
            for (mac in kept.others) {
                HorizontalDivider(color = palette.line)
                Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).clickable { onShow(mac.pin) }.padding(DesignTokens.space4),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(DesignTokens.space3)) {
                    Dot(if (answers[mac.pin] == true) palette.accent else palette.idle)
                    Column(Modifier.weight(1f)) {
                        Text(mac.name, style = Type.headline, color = palette.text)
                        Text(stringResource(when (answers[mac.pin]) { true -> R.string.phoneComputerAnswers; false -> R.string.phoneComputerNotAnswering; null -> R.string.phoneComputerLooking }),
                            style = Type.caption, color = palette.secondary)
                    }
                    Icon(Icons.chevronRight, null, Modifier.size(18.dp), tint = palette.muted)
                }
            }
            if (!sample) {
                HorizontalDivider(color = palette.line)
                Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).clickable(onClick = onAdd).padding(DesignTokens.space4),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(DesignTokens.space3)) {
                    Icon(Icons.plus, null, Modifier.size(22.dp), tint = palette.accent)
                    Column(Modifier.weight(1f)) {
                        Text(stringResource(R.string.phoneComputerAddTitle), style = Type.headline, color = palette.text)
                        Text(stringResource(R.string.phoneComputerAddLine), style = Type.caption, color = palette.secondary)
                    }
                    Icon(Icons.chevronRight, null, Modifier.size(18.dp), tint = palette.muted)
                }
            }
        }
        Panel {
            NavRow(stringResource(R.string.phoneSettingsGeneral), null, { go(SettingsRoute.General.key) }, Modifier.testTag("settings-general"))
            HorizontalDivider(color = palette.line)
            NavRow(stringResource(R.string.phoneSettingsAppearance), null, { go(SettingsRoute.Appearance.key) }, Modifier.testTag("settings-appearance"))
            // The computer's own pages: a row shows only where the computer answered its page.
            for ((title, page, route) in listOf(
                Triple(R.string.panelSettingsProjects, pages.projects, SettingsRoute.Projects),
                Triple(R.string.panelSettingsIntelligence, pages.intelligence, SettingsRoute.Intelligence),
                Triple(R.string.panelSettingsRunbooks, pages.runbooks, SettingsRoute.Runbooks),
                Triple(R.string.panelSettingsUsage, pages.usage, SettingsRoute.Usage),
                Triple(R.string.panelSettingsAutomation, pages.automation, SettingsRoute.Automation),
            )) if (page != null) {
                HorizontalDivider(color = palette.line)
                NavRow(stringResource(title), null, { go(route.key) }, Modifier.testTag("settings-${route.key}"))
            }
            if (google.read) {
                HorizontalDivider(color = palette.line)
                NavRow(stringResource(R.string.phoneSettingsIntegrations), null, { go(SettingsRoute.Integrations.key) }, Modifier.testTag("settings-integrations"))
            }
            if (!sample) {
                HorizontalDivider(color = palette.line)
                NavRow(stringResource(R.string.phoneSettingsDevices), null, { go(SettingsRoute.Devices.key) }, Modifier.testTag("settings-devices"))
            }
        }
        Spacer(Modifier.height(DesignTokens.space2))
        SettingsFooter()
    }
    if (leaving) {
        // Leave, in reach, asks the computer to take this phone off its list; Forget, out of reach, clears it here alone.
        val leave = exitIsLeave(session.reach)
        AlertDialog(
            onDismissRequest = { leaving = false }, containerColor = palette.panel,
            title = { Text(if (leave) words(R.string.phoneComputerLeaveAsk, "computer" to session.computerName) else stringResource(R.string.phoneComputerForgetAsk), style = Type.headline, color = palette.text) },
            text = { Text(stringResource(if (leave) R.string.phoneComputerLeaveWarning else R.string.phoneComputerForgetWarning), style = Type.callout, color = palette.secondary) },
            dismissButton = { TextButton({ leaving = false }) { Text(stringResource(R.string.phoneComputerKeep), color = palette.text) } },
            confirmButton = {
                TextButton({ leaving = false; if (leave) onLeave() else onForget() }) {
                    Text(stringResource(if (leave) R.string.phoneComputerLeaveConfirm else R.string.phoneComputerForgetConfirm), color = palette.danger)
                }
            },
        )
    }
}

/** Leave while the computer is in reach, Forget while it is not (docs/ios.md, "Several computers"). */
fun exitIsLeave(reach: Reach): Boolean = reach == Reach.Live

/** Counts each change of the phone's network, so the look at the other computers is made again. */
@Composable
private fun networkChanges(): Int {
    val context = LocalContext.current
    var changes by remember { mutableIntStateOf(0) }
    DisposableEffect(Unit) {
        val manager = context.getSystemService(ConnectivityManager::class.java)
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) { changes++ }
            override fun onLost(network: Network) { changes++ }
        }
        val registered = runCatching { manager.registerDefaultNetworkCallback(callback) }.isSuccess
        onDispose { if (registered) manager.unregisterNetworkCallback(callback) }
    }
    return changes
}

@Composable
fun reachColor(reach: Reach) = LocalPalette.current.let { when (reach) { Reach.Live -> it.accent; Reach.Reaching -> it.warning; Reach.OutOfReach -> it.idle } }

@Composable
fun reachWords(reach: Reach, catchingUp: Boolean = false) = stringResource(when (reach) { Reach.Live -> if (catchingUp) R.string.phoneReachCatchingUp else R.string.phoneReachLive; Reach.Reaching -> R.string.phoneReachReaching; Reach.OutOfReach -> R.string.phoneReachOutOfReach })

/** The same page src/shared/sitePages.ts names. */
private const val PRIVACY_POLICY_PAGE = "https://getinfinitary.com/privacy/"

/** Notifications: whether a new card raises one while Infinitary is in the background, and the way to change it. */
@Composable
private fun NotificationsRow(session: Session) {
    val palette = LocalPalette.current
    val context = LocalContext.current
    // Read again each time the app returns to the front, since the person may have changed it in Android's own Settings.
    val on = remember(Foreground.resumes) { Notices.allowed(context) }
    Micro(stringResource(R.string.phoneSettingsNotifications))
    Panel {
        Row(Modifier.padding(DesignTokens.space4), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(DesignTokens.space3)) {
            val line = if (on) R.string.phoneSettingsNotificationsOn else R.string.phoneSettingsNotificationsOff
            Text(words(line, "computer" to session.computerName, "device" to Session.deviceName), style = Type.callout, color = palette.secondary, modifier = Modifier.weight(1f))
            if (!on) {
                // Android asks only once per install; after a no, only Android's own Settings can turn them on.
                ChoiceButton(stringResource(R.string.phoneSettingsNotificationsOpen), Choice.Secondary) {
                    context.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName))
                }
            }
        }
    }
}
