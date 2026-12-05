package com.getinfinitary.android

import android.Manifest
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.SystemBarStyle
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.getinfinitary.android.glance.GlanceLink
import com.getinfinitary.android.glance.GlanceStore
import com.getinfinitary.android.net.Connection
import com.getinfinitary.android.net.JoinedMac
import com.getinfinitary.android.net.KeptMacs
import com.getinfinitary.android.net.SampleHome
import com.getinfinitary.android.ui.ActivityScreen
import com.getinfinitary.android.ui.DesignTokens
import com.getinfinitary.android.ui.Callout
import com.getinfinitary.android.ui.Dot
import com.getinfinitary.android.ui.HomeScreen
import com.getinfinitary.android.ui.Icons
import com.getinfinitary.android.ui.Appearance
import com.getinfinitary.android.ui.InfinitaryTheme
import com.getinfinitary.android.ui.JoinScreen
import com.getinfinitary.android.ui.LocalDark
import com.getinfinitary.android.ui.LocalPalette
import com.getinfinitary.android.ui.SettingsScreen
import com.getinfinitary.android.ui.TasksScreen
import com.getinfinitary.android.ui.Type
import com.getinfinitary.android.ui.fill
import com.getinfinitary.android.ui.reachColor
import com.getinfinitary.android.ui.reachWords

class MainActivity : ComponentActivity() {
    private var link by mutableStateOf<String?>(null)
    /** The card a notification's tap named, until Home shows it. */
    private var card by mutableStateOf<String?>(null)
    /** A widget or shortcut tap's link, until what it names is shown (docs/android.md, "The widget and the shortcuts"). */
    private var opened by mutableStateOf<GlanceLink?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        take(intent)
        val saved = Saved(this)
        setContent {
            val appearance = remember { Appearance(saved) }
            var kept by remember { mutableStateOf(saved.kept) }
            var removed by remember { mutableStateOf(false) }
            // Add another computer: the first screen's ways in over the computer shown, which stays kept.
            var adding by remember { mutableStateOf(false) }
            // Said under the top bar when a computer removed this phone while another is kept.
            var notice by remember { mutableStateOf<String?>(null) }
            // The made-up computer, looked at from the first screen: never kept, so a relaunch starts at the first screen again.
            var sample by remember { mutableStateOf(false) }
            fun keep(next: KeptMacs) { kept = next; saved.kept = next; appearance.forget(next.all.map { it.pin }.toSet()) }
            // A widget tap names a computer by its pin: it shows first, then the card or task opens on it. A pin the phone
            // no longer keeps ends at Home.
            LaunchedEffect(opened) {
                val pin = when (val l = opened) { is GlanceLink.Card -> l.computer; is GlanceLink.Task -> l.computer; else -> null } ?: return@LaunchedEffect
                if (kept.all.none { it.pin == pin }) opened = GlanceLink.Home
                else if (kept.shown?.pin != pin) { keep(kept.show(pin)); notice = null }
            }
            // A computer that removed this phone is forgotten alone (Connection saved that): what is left shows, with a line
            // saying which one removed it, or the Removed screen when none is left.
            DisposableEffect(Unit) {
                Connection.onRemoved = { name ->
                    kept = saved.kept
                    removed = kept.shown == null
                    notice = if (kept.shown == null) null else getString(R.string.phoneModelRemovedShowingNext).fill("computer" to name)
                    adding = false
                }
                onDispose { Connection.onRemoved = null }
            }
            InfinitaryTheme(appearance.look, appearance.shown) {
                val palette = LocalPalette.current
                val dark = LocalDark.current
                DisposableEffect(dark) {
                    val bars = if (dark) SystemBarStyle.dark(palette.background.toArgb()) else SystemBarStyle.light(palette.background.toArgb(), palette.text.toArgb())
                    enableEdgeToEdge(bars, bars)
                    onDispose {}
                }
                Box(Modifier.fillMaxSize().background(palette.background)) {
                    val joined = kept.shown
                    if (joined == null && sample) {
                        key(SampleHome.PIN) {
                            Joined(SampleHome.mac(this@MainActivity), KeptMacs(), appearance, null, null, {}, {},
                                onShow = {}, onAdd = {}, onRename = {}, onForgetShown = { sample = false }, sample = true)
                        }
                    }
                    if (joined != null) {
                        // Each computer shown starts afresh: its own tab, cards and connection.
                        key(joined.pin) {
                            val toCard = card ?: (opened as? GlanceLink.Card)?.takeIf { it.computer == joined.pin }?.id
                            val toTask = (opened as? GlanceLink.Task)?.takeIf { it.computer == joined.pin }?.id
                            Joined(joined, kept, appearance, toCard, notice, { notice = null }, { card = null; if (opened is GlanceLink.Card) opened = null },
                                openTask = toTask, focusMessage = opened == GlanceLink.Message, toHome = opened == GlanceLink.Home, onLinked = { opened = null },
                                onShow = { keep(kept.show(it)); notice = null }, onAdd = { adding = true }, onRename = { keep(kept.updated(joined.copy(name = it))) }, onForgetShown = {
                                    keep(kept.forgetShown()); removed = false; notice = null
                                    // Leaving or forgetting the computer shown: the widget names no computer until the next one's board is read.
                                    GlanceStore.clear(this@MainActivity)
                                    if (kept.shown == null) NoticeService.stop(this@MainActivity)
                                })
                        }
                    }
                    // The first screen's ways in: alone before a computer is kept, over the computer shown for Add another computer,
                    // which a link opened from elsewhere does too. The computer shown stays kept and connected beneath it.
                    if ((joined == null && !sample) || adding || link != null) {
                        BackHandler(enabled = joined != null) { adding = false; link = null }
                        Box(Modifier.fillMaxSize().background(palette.background)) {
                            JoinScreen(link, removed, onCancel = if (joined != null || sample) ({ adding = false; link = null }) else null,
                                onSample = if (joined == null && !sample) ({ sample = true; removed = false }) else null) {
                                keep(kept.joined(it)); sample = false; removed = false; adding = false; link = null; notice = null
                            }
                        }
                    }
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        take(intent)
    }

    /** What a launch asks: a widget or shortcut link, a notification's card, or a join link. */
    private fun take(intent: Intent?) {
        val glance = GlanceLink.of(intent?.data)
        opened = glance
        link = if (glance == null) intent?.dataString else null
        card = intent?.getStringExtra(Notices.EXTRA_CARD)
    }

    // On screen, Home shows each card itself: no notification is raised, and the ones waiting in the shade are read.
    override fun onStart() {
        super.onStart()
        Foreground.visible = true
        Foreground.resumes++
        Connection.read()
        // Back in front: a kept connection is checked and a waiting redial goes now, before the person asks.
        Connection.look()
    }

    override fun onStop() {
        Foreground.visible = false
        // Going to the background writes the widget's record once more (docs/android.md, "The widget and the shortcuts").
        Connection.background()
        super.onStop()
    }
}

private enum class Tab(val title: Int) { Home(R.string.phoneTabHome), Tasks(R.string.phoneTabTasks), Activity(R.string.phoneTabActivity), Settings(R.string.phoneCommonSettings) }

/** The joined app: the computer's name and reach at the top, the four places in Android's own bottom navigation bar. */
@Composable
private fun Joined(
    mac: JoinedMac, kept: KeptMacs, appearance: Appearance, openCard: String?, notice: String?, onNoticeRead: () -> Unit, onOpened: () -> Unit,
    onShow: (pin: String) -> Unit, onAdd: () -> Unit, onForgetShown: () -> Unit, onRename: (String) -> Unit,
    sample: Boolean = false, openTask: String? = null, focusMessage: Boolean = false, toHome: Boolean = false, onLinked: () -> Unit = {},
) {
    val palette = LocalPalette.current
    val context = LocalContext.current
    val session = remember(mac.pin) { Connection.open(context.applicationContext, mac, sample) }
    DisposableEffect(session) {
        onDispose { Connection.release(session) }
    }
    // A join link names the computer by its address; once the computer says its name, the kept record takes it.
    LaunchedEffect(session.computerName) { if (session.computerName != mac.name) onRename(session.computerName) }
    // Android 13 and later ask once, as the iPhone does after joining; Settings asks again for a person who said no.
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { if (it) NoticeService.start(context) }
    // Notifications are on while the person lets them be: the service keeps the connection once the app is in the background.
    LaunchedEffect(mac, Foreground.resumes) {
        // The sample sends no notification, asks for none and keeps no service.
        if (sample) return@LaunchedEffect
        val saved = Saved(context)
        if (Notices.allowed(context)) NoticeService.start(context)
        else {
            NoticeService.stop(context)
            if (!saved.askedNotifications) { saved.askedNotifications = true; ask.launch(Manifest.permission.POST_NOTIFICATIONS) }
        }
    }
    var tab by rememberSaveable { mutableStateOf(Tab.Home) }
    // A task record's Show the card points Home at the card the computer put back on the stage, as a notification's tap does.
    var shown by remember { mutableStateOf<String?>(null) }
    val pointed = shown ?: openCard
    LaunchedEffect(pointed) { if (pointed != null) tab = Tab.Home }
    // A widget tap: a working task's record opens in Tasks once the board holds it; Home, ready to type, or just Home.
    LaunchedEffect(openTask) { if (openTask != null) tab = Tab.Tasks }
    LaunchedEffect(focusMessage, toHome) { if (focusMessage || toHome) tab = Tab.Home; if (toHome) onLinked() }
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().statusBarsPadding().padding(horizontal = DesignTokens.space4, vertical = DesignTokens.space3),
            verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(tab.title), style = Type.title, color = palette.text, modifier = Modifier.weight(1f))
            Dot(reachColor(session.reach))
            Text("  ${session.computerName} · ${if (sample) stringResource(R.string.phoneSampleReach) else reachWords(session.reach, session.catchingUp)}", style = Type.data, color = palette.secondary)
        }
        if (sample) {
            // A line under the bar says it is a sample, with the way out (docs/ios.md, "The sample").
            Row(Modifier.fillMaxWidth().padding(horizontal = DesignTokens.space4), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.phoneSampleBand), style = Type.caption, color = palette.secondary, modifier = Modifier.weight(1f))
                TextButton(onForgetShown) { Text(stringResource(R.string.phoneSampleLeave), color = palette.accent) }
            }
        }
        notice?.let { Callout(it, modifier = Modifier.fillMaxWidth().clickable(onClick = onNoticeRead).padding(horizontal = DesignTokens.space4)) }
        Box(Modifier.weight(1f).imePadding()) {
            when (tab) {
                Tab.Home -> HomeScreen(session, pointed, focusMessage, onFocused = onLinked) { shown = null; onOpened() }
                Tab.Tasks -> TasksScreen(session, openTask, onTaskOpened = onLinked) { shown = it }
                Tab.Activity -> ActivityScreen(session)
                Tab.Settings -> SettingsScreen(session, kept, appearance, onShow, onAdd,
                    onLeave = { session.leave(); onForgetShown() }, onForget = onForgetShown)
            }
        }
        NavigationBar(containerColor = palette.panel, tonalElevation = 0.dp) {
            for (place in Tab.entries) {
                val waiting = if (place == Tab.Home) session.stack.size else 0
                NavigationBarItem(
                    selected = tab == place, onClick = { tab = place },
                    icon = {
                        Icon(when (place) { Tab.Home -> Icons.house; Tab.Tasks -> Icons.listChecks; Tab.Activity -> Icons.activity; Tab.Settings -> Icons.settings },
                            null, Modifier.size(22.dp))
                    },
                    label = { Text(if (waiting > 0) "${stringResource(place.title)} $waiting" else stringResource(place.title), style = Type.caption) },
                    colors = NavigationBarItemDefaults.colors(selectedIconColor = palette.accent, selectedTextColor = palette.accent,
                        indicatorColor = palette.accentDim, unselectedIconColor = palette.secondary, unselectedTextColor = palette.secondary),
                )
            }
        }
    }
}
