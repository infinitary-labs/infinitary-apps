package com.getinfinitary.android

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.clickable
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import com.getinfinitary.android.glance.Glance
import com.getinfinitary.android.glance.GlanceLink
import com.getinfinitary.android.glance.GlanceStore
import com.getinfinitary.android.glance.Shortcut
import com.getinfinitary.android.net.Connection
import com.getinfinitary.android.net.Reach
import com.getinfinitary.android.net.Session
import com.getinfinitary.android.ui.DesignTokens
import com.getinfinitary.android.ui.InfinitaryTheme
import com.getinfinitary.android.ui.LocalPalette
import com.getinfinitary.android.ui.Type
import com.getinfinitary.android.ui.fill
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/**
 * The app's three shortcuts, the iPhone's three Shortcuts actions (docs/android.md, "The widget and the shortcuts"):
 * Message your first mate, Check what's waiting and Open a waiting card. None answers a card, merges or changes work.
 * A small dialog over whatever the person was doing says what happened, so the app itself does not open, except for
 * Open a waiting card, which opens Infinitary on the card.
 */
class ShortcutActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val action = intent?.action
        val saved = Saved(this)
        setContent {
            InfinitaryTheme(saved.look) {
                when (action) {
                    ACTION_MESSAGE -> MessageDialog(saved)
                    ACTION_CHECK -> CheckDialog(saved)
                    ACTION_OPEN -> OpenDialog()
                    else -> LaunchedEffect(Unit) { finish() }
                }
            }
        }
    }

    companion object {
        const val ACTION_MESSAGE = "com.getinfinitary.android.MESSAGE"
        const val ACTION_CHECK = "com.getinfinitary.android.CHECK"
        const val ACTION_OPEN = "com.getinfinitary.android.OPEN"
    }
}

/** The connection to the computer shown, held for as long as the shortcut's dialog is up; null when none is joined. */
@Composable
private fun held(saved: Saved): Session? {
    val context = LocalContext.current
    val mac = remember { saved.kept.shown }
    val session = remember { mac?.let { Connection.open(context.applicationContext, it) } }
    DisposableEffect(session) { onDispose { session?.let(Connection::release) } }
    return session
}

@Composable
private fun Said(text: String, onDone: () -> Unit, extra: @Composable () -> Unit = {}) {
    val palette = LocalPalette.current
    AlertDialog(
        onDismissRequest = onDone, containerColor = palette.panel,
        confirmButton = { TextButton(onDone) { Text(stringResource(R.string.phoneCommonClose), color = palette.accent) } },
        text = { Column { Text(text, style = Type.body, color = palette.text); extra() } },
    )
}

@Composable
private fun MessageDialog(saved: Saved) {
    val context = LocalContext.current
    val activity = context as ComponentActivity
    val palette = LocalPalette.current
    val session = held(saved)
    val scope = rememberCoroutineScope()
    var words by remember { mutableStateOf("") }
    var said by remember { mutableStateOf<String?>(null) }
    var sending by remember { mutableStateOf(false) }
    if (session == null) return Said(stringResource(R.string.phoneWidgetJoin), activity::finish)
    said?.let { return Said(it, activity::finish) }
    AlertDialog(
        onDismissRequest = { if (!sending) activity.finish() }, containerColor = palette.panel,
        title = { Text(stringResource(R.string.phoneShortcutMessageTitle), style = Type.headline, color = palette.text) },
        text = {
            OutlinedTextField(words, { words = it }, Modifier.fillMaxWidth(), enabled = !sending, textStyle = Type.callout,
                label = { Text(stringResource(R.string.phoneShortcutMessageAsk), style = Type.caption) })
        },
        confirmButton = {
            TextButton(onClick = {
                sending = true
                scope.launch {
                    // Sent once and never again: an answer lost after the words left reads as may-not-have-arrived.
                    val sent = Shortcut.send(words, context, { session.reach == Reach.Live }, session.canChange, { session.invoke("inf:converse", it) })
                    said = Shortcut.said(context, sent, session.computerName)
                }
            }, enabled = !sending && words.isNotBlank()) { Text(stringResource(R.string.phoneCommonSend), color = palette.accent) }
        },
        dismissButton = { TextButton({ activity.finish() }, enabled = !sending) { Text(stringResource(R.string.phoneCommonCancel), color = palette.secondary) } },
    )
}

@Composable
private fun CheckDialog(saved: Saved) {
    val context = LocalContext.current
    val activity = context as ComponentActivity
    val session = held(saved)
    var said by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(session) {
        if (session == null) { said = Shortcut.said(context, null, live = false); return@LaunchedEffect }
        // Tries the computer until every first read has answered and no catch-up is being read, then answers from the
        // fresh facts; otherwise from the record, saying the computer is out of reach and when its facts were true.
        val live = withTimeoutOrNull(Shortcut.CHECK_LIMIT_MS) {
            while (!(session.reach == Reach.Live && session.cardsRead && session.boardRead && !session.catchingUp)) delay(100)
            true
        } == true
        if (live) Connection.writeGlance()
        said = Shortcut.said(context, GlanceStore.read(context), live)
    }
    said?.let { return Said(it, activity::finish) }
}

@Composable
private fun OpenDialog() {
    val context = LocalContext.current
    val activity = context as ComponentActivity
    val palette = LocalPalette.current
    val glance = remember { GlanceStore.read(context) }
    val cards = glance?.cards ?: emptyList()
    fun open(link: GlanceLink) {
        context.startActivity(Intent(context, MainActivity::class.java).setData(link.uri())
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP))
        activity.finish()
    }
    val computer = glance?.computer
    when {
        computer == null -> Said(stringResource(R.string.phoneWidgetJoin), activity::finish)
        // With no card waiting it opens Home and says so.
        cards.isEmpty() -> LaunchedEffect(Unit) {
            android.widget.Toast.makeText(context, context.getString(R.string.phoneShortcutNothingWaiting).fill("computer" to computer.name), android.widget.Toast.LENGTH_LONG).show()
            open(GlanceLink.Home)
        }
        // The first waiting card, or one picked from the record's cards.
        cards.size == 1 -> LaunchedEffect(Unit) { open(Shortcut.firstCard(glance)!!) }
        else -> androidx.compose.material3.AlertDialog(
            onDismissRequest = activity::finish, containerColor = palette.panel,
            title = { Text(stringResource(R.string.phoneShortcutOpenTitle), style = Type.headline, color = palette.text) },
            confirmButton = { TextButton(activity::finish) { Text(stringResource(R.string.phoneCommonCancel), color = palette.secondary) } },
            text = {
                Column {
                    cards.forEachIndexed { index, card ->
                        if (index > 0) HorizontalDivider(color = palette.line)
                        Text((card.key?.let { "$it " } ?: "") + card.title, style = Type.callout, color = palette.text, maxLines = 2,
                            modifier = Modifier.fillMaxWidth().clickable { open(GlanceLink.Card(card.id, computer.pin)) }.padding(vertical = DesignTokens.space3))
                    }
                }
            },
        )
    }
}
