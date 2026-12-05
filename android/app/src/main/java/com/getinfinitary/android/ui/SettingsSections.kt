package com.getinfinitary.android.ui

import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.RadioButtonDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.getinfinitary.android.R
import com.getinfinitary.android.net.GoogleClientState
import com.getinfinitary.android.net.GoogleSignIn
import com.getinfinitary.android.net.GoogleWords
import com.getinfinitary.android.net.HomeUpdate
import com.getinfinitary.android.net.Session
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * The Settings sections that are not the computer's own pages (docs/android.md, "Settings"): General (language, the
 * computer's update), Appearance (themes, crew grouping) and Integrations (Google), in the iPhone's order and words.
 */

/** Language: set on this phone's own settings for Infinitary, as the iPhone's is; the computer keeps its own. */
@Composable
fun LanguageRow(computer: String) {
    val palette = LocalPalette.current
    val context = LocalContext.current
    Column(Modifier.padding(DesignTokens.space4), verticalArrangement = Arrangement.spacedBy(DesignTokens.space2)) {
        Text(stringResource(R.string.settingsLanguage), style = Type.headline, color = palette.text)
        Text(words(R.string.phoneSettingsLanguageScope, "device" to stringResource(R.string.phoneSettingsThisPhoneInline), "computer" to computer), style = Type.caption, color = palette.secondary)
        ChoiceButton(stringResource(R.string.phoneSettingsLanguageOpen), Choice.Secondary) {
            val own = Intent(Settings.ACTION_APP_LOCALE_SETTINGS, Uri.fromParts("package", context.packageName, null))
            runCatching { context.startActivity(own) }.onFailure {
                context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)))
            }
        }
    }
}

/** Infinitary on the computer, its version and its update, where the computer answers them (docs/android.md, "Updating the computer"). */
@Composable
fun HomeUpdateRow(session: Session) {
    val palette = LocalPalette.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val update = session.homeUpdate ?: return
    val name = session.computerName
    var confirming by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    // While the update moves on by itself the phone reads again every few seconds.
    LaunchedEffect(update.underWay, session.reach) {
        while (update.underWay && session.reach == com.getinfinitary.android.net.Reach.Live) {
            delay(3_000)
            runCatching { session.readHomeUpdate() }
        }
    }
    fun press(work: suspend () -> Unit) {
        busy = true; problem = null
        scope.launch {
            try { work() } catch (error: com.getinfinitary.android.net.PhoneError) { problem = error.detail ?: context.getString(error.words) }
            busy = false
        }
    }
    Column(Modifier.padding(DesignTokens.space4), verticalArrangement = Arrangement.spacedBy(DesignTokens.space2)) {
        Text(words(R.string.viewHomeUpdateRow, "name" to name), style = Type.headline, color = palette.text)
        Text(update.status(context, name), style = Type.callout, color = palette.secondary, modifier = Modifier.testTag("home-update-status"))
        Row(horizontalArrangement = Arrangement.spacedBy(DesignTokens.space3)) {
            if (update.offersUpdate && session.canChange) {
                ChoiceButton(stringResource(if (update.step == "failed") R.string.viewHomeUpdateTryAgain else R.string.viewHomeUpdateButton).let {
                    if (update.step == "failed") it else it.replace("{name}", name)
                }, Choice.Secondary, enabled = !busy) {
                    // The confirmation names what the restart stops now, so Update reads the computer again first.
                    press { session.readHomeUpdate(); if (session.homeUpdate?.offersUpdate == true) confirming = true }
                }
            }
            if (update.offersLater && session.canChange) ChoiceButton(stringResource(R.string.viewHomeUpdateLater), Choice.Secondary, enabled = !busy) { press { session.laterHomeUpdate() } }
        }
        problem?.let { Text(it, style = Type.caption, color = palette.warning) }
    }
    if (confirming) {
        val current = session.homeUpdate ?: update
        AlertDialog(
            onDismissRequest = { confirming = false }, containerColor = palette.panel,
            title = { Text(words(R.string.viewHomeUpdateConfirmTitle, "name" to name, "version" to (current.offered ?: current.version)), style = Type.headline, color = palette.text) },
            text = { Text(current.confirmLines(context, name).joinToString("\n"), style = Type.callout, color = palette.secondary) },
            dismissButton = { TextButton({ confirming = false }) { Text(stringResource(R.string.viewHomeUpdateNotNow), color = palette.text) } },
            confirmButton = { TextButton({ confirming = false; press { session.installHomeUpdate() } }, modifier = Modifier.testTag("home-update-confirm")) {
                Text(words(R.string.viewHomeUpdateButton, "name" to name), color = palette.accent)
            } },
        )
    }
}

/**
 * Appearance: this phone's look, a color theme (built in, or one of the person's own from the computer) and how the
 * computer groups its crew. The theme is kept on this phone alone; the grouping is the computer's, set from here.
 */
@Composable
fun AppearanceSection(session: Session, appearance: Appearance, showGrouping: Boolean) {
    val palette = LocalPalette.current
    val scope = rememberCoroutineScope()
    val computer = session.computerName
    Column(verticalArrangement = Arrangement.spacedBy(DesignTokens.space2)) {
        Text(words(R.string.phoneSettingsThemeScope, "device" to stringResource(R.string.phoneSettingsThisPhoneInline), "computer" to computer), style = Type.caption, color = palette.secondary)
        Panel {
            val looks = Look.entries
            looks.forEachIndexed { index, choice ->
                if (index > 0) HorizontalDivider(color = palette.line)
                ThemeRow(stringResource(when (choice) { Look.Device -> R.string.phoneLookDevice; Look.Dark -> R.string.phoneLookDark; Look.Light -> R.string.phoneLookLight }),
                    appearance.pick == null && appearance.look == choice, null, Modifier.testTag("look-${choice.name.lowercase()}")) { appearance.choose(choice) }
            }
            for (theme in BUILT_IN_THEMES) {
                HorizontalDivider(color = palette.line)
                ThemeRow(theme.name, appearance.pick == theme.id, theme.palette, Modifier.testTag("theme-${theme.id}")) { appearance.choose(theme.id) }
            }
        }
        if (appearance.own.isNotEmpty()) {
            SectionLabel(stringResource(R.string.settingsAppearanceThemeYours))
            Panel {
                appearance.own.forEachIndexed { index, theme ->
                    if (index > 0) HorizontalDivider(color = palette.line)
                    ThemeRow(theme.name, appearance.pick == Appearance.OWN + theme.id, theme.palette, Modifier.testTag("theme-own-${theme.id}")) { appearance.choose(Appearance.OWN + theme.id) }
                }
            }
        }
    }
    Column(verticalArrangement = Arrangement.spacedBy(DesignTokens.space2)) {
        Text(stringResource(R.string.phoneSettingsTextSize), style = Type.headline, color = palette.text)
        Text(words(R.string.phoneSettingsTextSizeScope, "device" to stringResource(R.string.phoneSettingsThisPhoneInline)), style = Type.caption, color = palette.secondary)
    }
    Panel { LanguageRow(computer) }
    if (showGrouping) {
        Panel {
            SwitchRow(stringResource(R.string.phoneSettingsCrewGrouping), session.crewGrouping == "project", session.canChange, Modifier.testTag("crew-grouping"),
                words(R.string.phoneSettingsCrewGroupingScope, "computer" to computer)) { on ->
                scope.launch { runCatching { session.setCrewGrouping(if (on) "project" else "computer") } }
            }
        }
    }
}

@Composable
private fun ThemeRow(name: String, picked: Boolean, palette: Palette?, modifier: Modifier = Modifier, onPick: () -> Unit) {
    val colors = LocalPalette.current
    Row(modifier.fillMaxWidth().heightIn(min = 52.dp).clickable(onClick = onPick).padding(horizontal = DesignTokens.space4),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(DesignTokens.space3)) {
        if (palette != null) Swatch(palette)
        Text(name, style = Type.body, color = colors.text, modifier = Modifier.weight(1f))
        RadioButton(picked, onPick, colors = RadioButtonDefaults.colors(selectedColor = colors.accent, unselectedColor = colors.muted))
    }
}

/** A theme's background, text and accent as three dots over its own background. */
@Composable
private fun Swatch(palette: Palette) {
    Row(Modifier.clip(RoundedCornerShape(8.dp)).background(palette.background).border(1.dp, palette.lineStrong, RoundedCornerShape(8.dp)).padding(6.dp),
        horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        for (color in listOf(palette.text, palette.accent, palette.secondary)) Box(Modifier.size(10.dp).clip(CircleShape).background(color))
    }
}

/** Google's row: signed in or not, its one next step, and Sign in or out; the sign-in itself runs on the computer (docs/android.md, "Google in Settings"). */
@Composable
fun GoogleSection(session: Session, google: GoogleSignIn) {
    val palette = LocalPalette.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val computer = session.computerName
    var signingOut by remember { mutableStateOf(false) }
    val row = google.row
    val state = GoogleClientState.of(context, google.client, row?.health, computer)
    val signedIn = row != null && row.health != "needs_reauth"
    // The browser page the computer's sign-in opened.
    LaunchedEffect(google.showing) { google.showing?.let { url -> google.showing = null; runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) } } }
    // Coming back from Google Cloud asks the computer to check again.
    LaunchedEffect(com.getinfinitary.android.Foreground.resumes) { google.returned() }
    Column(Modifier.padding(DesignTokens.space4), verticalArrangement = Arrangement.spacedBy(DesignTokens.space2)) {
        Text("Google", style = Type.headline, color = palette.text)
        Text(when {
            row != null && row.health == "needs_reauth" -> stringResource(R.string.phoneGoogleSignInAgainNeeded)
            row?.account != null -> words(R.string.phoneGoogleSignedInAs, "account" to row.account, "computer" to computer)
            signedIn -> words(R.string.phoneGoogleSignedIn, "computer" to computer)
            else -> words(R.string.phoneGoogleInvite, "computer" to computer)
        }, style = Type.callout, color = palette.secondary, modifier = Modifier.testTag("google-line"))
        state?.let {
            Text(it.words, style = Type.callout, color = when (it.tone) { GoogleClientState.Tone.Danger -> palette.danger; GoogleClientState.Tone.Warning -> palette.warning; else -> palette.text })
            Text(it.detail, style = Type.caption, color = palette.secondary)
        }
        if (google.checking) Text(stringResource(R.string.integrationsGoogleChecking), style = Type.caption, color = palette.muted)
        google.problem?.let { Text(it.ifEmpty { stringResource(R.string.phoneJoinUnavailable) }, style = Type.caption, color = palette.warning) }
        if (session.canChange) Row(horizontalArrangement = Arrangement.spacedBy(DesignTokens.space3)) {
            state?.let { next ->
                ChoiceButton(next.nextWords(context), Choice.Secondary) {
                    when (next.next) {
                        GoogleClientState.Next.SetUpAgain -> google.beginSetup()
                        GoogleClientState.Next.SignInAgain -> google.begin()
                        else -> next.link?.let { link -> google.pressedGoogleCloud(next.next == GoogleClientState.Next.TurnOn); runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(link))) } }
                    }
                }
            }
            if (signedIn) ChoiceButton(stringResource(R.string.phoneGoogleSignOut), Choice.Danger, enabled = !google.busy) { signingOut = true }
            else if (google.takesReturn) ChoiceButton(stringResource(R.string.phoneGoogleSignIn), Choice.Primary, enabled = !google.busy) { google.begin() }
        }
    }
    if (signingOut) AlertDialog(
        onDismissRequest = { signingOut = false }, containerColor = palette.panel,
        title = { Text(words(R.string.phoneGoogleSignOutAsk, "computer" to computer), style = Type.headline, color = palette.text) },
        text = { Text(stringResource(R.string.phoneGoogleSignOutWarning), style = Type.callout, color = palette.secondary) },
        dismissButton = { TextButton({ signingOut = false }) { Text(stringResource(R.string.phoneComputerKeep), color = palette.text) } },
        confirmButton = { TextButton({ signingOut = false; scope.launch { google.signOut() } }) { Text(stringResource(R.string.phoneGoogleSignOut), color = palette.danger) } },
    )
    when (google.stage) {
        GoogleSignIn.Stage.Notice -> NoticeDialog(google)
        GoogleSignIn.Stage.Setup -> SetupDialog(google, computer)
        GoogleSignIn.Stage.Waiting -> WaitingDialog(google, computer)
        GoogleSignIn.Stage.Idle -> {}
    }
}

/** Google's notice, in the English Google reviewed, which must be accepted before the computer is asked to sign in. */
@Composable
private fun NoticeDialog(google: GoogleSignIn) {
    val palette = LocalPalette.current
    AlertDialog(
        onDismissRequest = google::declineNotice, containerColor = palette.panel,
        title = { Text(GoogleWords.NOTICE_TITLE, style = Type.headline, color = palette.text) },
        text = {
            Column(Modifier.androidxScroll(), verticalArrangement = Arrangement.spacedBy(DesignTokens.space3)) {
                Text(GoogleWords.NOTICE_LEAD, style = Type.callout, color = palette.secondary)
                for (group in GoogleWords.NOTICE_GROUPS) {
                    Text(group.heading, style = Type.callout, color = palette.text)
                    for (item in group.items) Text(listOfNotNull(item.name, item.text).joinToString(": "), style = Type.caption, color = palette.secondary)
                }
                Text(GoogleWords.NOTICE_CLOSING, style = Type.callout, color = palette.secondary)
            }
        },
        dismissButton = { TextButton(google::declineNotice) { Text(GoogleWords.CANCEL, color = palette.text) } },
        confirmButton = { TextButton(google::accept, modifier = Modifier.testTag("google-accept")) { Text(GoogleWords.ACCEPT, color = palette.accent) } },
    )
}

@Composable
private fun Modifier.androidxScroll(): Modifier = this.verticalScroll(rememberScrollState())

/** Setting up the person's own Google client: Google's page, then the file it downloads, handed to the computer to keep. */
@Composable
private fun SetupDialog(google: GoogleSignIn, computer: String) {
    val palette = LocalPalette.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var file by remember { mutableStateOf("") }
    val choose = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri != null) runCatching {
            context.contentResolver.openInputStream(uri)?.use { it.readNBytes(GoogleWords.CLIENT_FILE_BYTES + 1).toString(Charsets.UTF_8) }?.let { file = it }
        }
    }
    AlertDialog(
        onDismissRequest = google::declineSetup, containerColor = palette.panel,
        title = { Text(stringResource(R.string.integrationsGoogleSetupTitle), style = Type.headline, color = palette.text) },
        text = {
            Column(Modifier.androidxScroll(), verticalArrangement = Arrangement.spacedBy(DesignTokens.space2)) {
                Text(stringResource(R.string.integrationsGoogleSetupLead), style = Type.callout, color = palette.secondary)
                Text(stringResource(R.string.integrationsGoogleSetupStepPage), style = Type.caption, color = palette.secondary)
                for (step in listOf(R.string.integrationsGoogleSetupStepName, R.string.integrationsGoogleSetupStepPolicy, R.string.integrationsGoogleSetupStepContinue, R.string.integrationsGoogleSetupStepLeave))
                    Text("• " + stringResource(step), style = Type.caption, color = palette.secondary)
                ChoiceButton(stringResource(R.string.integrationsGoogleSetupOpenPage), Choice.Secondary) {
                    runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(GoogleWords.SETUP_PAGE))) }
                }
                Text(stringResource(R.string.phoneGoogleSetupStepFile), style = Type.caption, color = palette.secondary)
                Row(horizontalArrangement = Arrangement.spacedBy(DesignTokens.space3), verticalAlignment = Alignment.CenterVertically) {
                    ChoiceButton(stringResource(R.string.integrationsGoogleSetupChoose), Choice.Secondary) { choose.launch("*/*") }
                    if (file.isNotBlank()) Text(words(R.string.integrationsGoogleSetupChosen, "name" to GoogleWords.NAME), style = Type.caption, color = palette.ok)
                }
                OutlinedTextField(file, { file = it.take(GoogleWords.CLIENT_FILE_BYTES) }, Modifier.fillMaxWidth().testTag("google-client-file"), textStyle = Type.data, minLines = 2, maxLines = 4,
                    label = { Text(stringResource(R.string.integrationsGoogleSetupField), style = Type.caption) })
                Text(words(R.string.phoneGoogleSetupStays, "computer" to computer), style = Type.caption, color = palette.muted)
                google.setupProblem?.let { Text(it.ifEmpty { stringResource(R.string.phoneJoinUnavailable) }, style = Type.caption, color = palette.warning) }
            }
        },
        dismissButton = { TextButton(google::declineSetup) { Text(GoogleWords.CANCEL, color = palette.text) } },
        confirmButton = {
            TextButton({ scope.launch { google.keepClient(file) } }, enabled = file.isNotBlank() && !google.busy) {
                Text(stringResource(if (google.busy) R.string.integrationsGoogleSetupKeeping else R.string.integrationsGoogleSetupKeep), color = palette.accent)
            }
        },
    )
}

/** The sign-in waits on the person's browser; this phone catches its return, or takes the address the browser ended on when it cannot. */
@Composable
private fun WaitingDialog(google: GoogleSignIn, computer: String) {
    val palette = LocalPalette.current
    val scope = rememberCoroutineScope()
    var address by remember { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = {}, containerColor = palette.panel,
        title = { Text(words(R.string.integrationsSignInWaiting, "name" to GoogleWords.NAME), style = Type.headline, color = palette.text) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(DesignTokens.space2)) {
                if (google.page != null && !google.caught) {
                    Text(words(R.string.viewReturnPasteLead, "name" to GoogleWords.NAME), style = Type.caption, color = palette.secondary)
                    OutlinedTextField(address, { address = it }, Modifier.fillMaxWidth().testTag("google-return-address"), textStyle = Type.data, singleLine = true,
                        label = { Text(words(R.string.viewReturnPasteLabel, "name" to GoogleWords.NAME), style = Type.caption) },
                        placeholder = { Text(stringResource(R.string.viewReturnPastePlaceholder), style = Type.caption) })
                    google.refused?.let { Text(it.ifEmpty { stringResource(R.string.viewReturnPasteRefused) }, style = Type.caption, color = palette.warning) }
                    ChoiceButton(words(R.string.viewReturnPasteSend, "mac" to computer), Choice.Secondary, enabled = address.isNotBlank() && !google.busy) {
                        scope.launch { google.paste(address) }
                    }
                }
                if (google.page != null) ChoiceButton(stringResource(R.string.integrationsSignInAgain), Choice.Secondary) { google.openAgain() }
                google.problem?.let { Text(it, style = Type.caption, color = palette.warning) }
            }
        },
        confirmButton = {},
        dismissButton = { TextButton({ scope.launch { google.cancel() } }) { Text(stringResource(R.string.integrationsSignInCancel), color = palette.text) } },
    )
}
