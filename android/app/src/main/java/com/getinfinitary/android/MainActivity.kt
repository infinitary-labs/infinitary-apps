package com.getinfinitary.android

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import com.getinfinitary.android.net.Connection
import com.getinfinitary.android.net.JoinedMac
import com.getinfinitary.android.ui.Appearance
import com.getinfinitary.android.ui.DesignTokens
import com.getinfinitary.android.ui.Dot
import com.getinfinitary.android.ui.InfinitaryTheme
import com.getinfinitary.android.ui.JoinScreen
import com.getinfinitary.android.ui.LocalDark
import com.getinfinitary.android.ui.LocalPalette
import com.getinfinitary.android.ui.Type
import com.getinfinitary.android.ui.reachColor
import com.getinfinitary.android.ui.reachWords

class MainActivity : ComponentActivity() {
    private var link by mutableStateOf<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        link = intent?.dataString
        val saved = Saved(this)
        setContent {
            val appearance = remember { Appearance(saved) }
            var kept by remember { mutableStateOf(saved.mac) }
            var removed by remember { mutableStateOf(false) }
            // A computer that removed this phone is forgotten by Connection; the first screen says so.
            DisposableEffect(Unit) {
                Connection.onRemoved = { kept = null; removed = true }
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
                    val joined = kept
                    if (joined == null) {
                        JoinScreen(link, removed) { saved.mac = it; kept = it; removed = false; link = null }
                    } else {
                        key(joined.pin) { Joined(joined) { kept = it; saved.mac = it } }
                    }
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        link = intent.dataString
    }

    // Back in front: a kept connection is checked and a waiting redial goes now, before the person asks.
    override fun onStart() {
        super.onStart()
        Connection.look()
    }
}

/** The joined app: the computer's name and how far it is reached. */
@Composable
private fun Joined(mac: JoinedMac, onRename: (JoinedMac) -> Unit) {
    val palette = LocalPalette.current
    val context = LocalContext.current
    val session = remember(mac.pin) { Connection.open(context.applicationContext, mac) }
    DisposableEffect(session) { onDispose { Connection.release(session) } }
    // A join link names the computer by its address; once the computer says its name, the kept record takes it.
    LaunchedEffect(session.computerName) { if (session.computerName != mac.name) onRename(mac.copy(name = session.computerName)) }
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().statusBarsPadding().padding(horizontal = DesignTokens.space4, vertical = DesignTokens.space3),
            verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(R.string.phoneTabHome), style = Type.title, color = palette.text, modifier = Modifier.weight(1f))
            Dot(reachColor(session.reach))
            Text("  ${session.computerName} · ${reachWords(session.reach)}", style = Type.data, color = palette.secondary)
        }
    }
}
