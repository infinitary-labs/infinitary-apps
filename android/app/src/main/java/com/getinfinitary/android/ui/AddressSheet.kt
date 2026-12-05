package com.getinfinitary.android.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import com.getinfinitary.android.R
import com.getinfinitary.android.Saved
import com.getinfinitary.android.net.AddressJoiner
import com.getinfinitary.android.net.AddressProblem
import com.getinfinitary.android.net.AddressStep
import com.getinfinitary.android.net.JoinedMac
import com.getinfinitary.android.net.NearbyComputer
import com.getinfinitary.android.net.NearbyComputers
import com.getinfinitary.android.net.PhoneSshKey
import com.getinfinitary.android.net.PinnedTransport
import com.getinfinitary.android.net.Session
import com.getinfinitary.android.net.Sweep
import com.getinfinitary.android.net.SshJoin
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Join by its address (the iPhone's `PhoneAddressSheet.swift`): one field for the account and computer, such as
 * `kun@studio`, and an optional port, with the computers on this network under them; then, as the join needs them, the
 * computer's fingerprint asked once, and the password typed once or this phone's key to copy. The link the computer
 * answers is never shown.
 */
@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
@Composable
fun AddressSheet(onDismiss: () -> Unit, onJoined: (JoinedMac) -> Unit) {
    val palette = LocalPalette.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val saved = remember { Saved(context) }
    val joiner = remember {
        AddressJoiner(scope, saved, PhoneSshKey::loadOrCreate, SshJoin::link, SshJoin::placeKey,
            joinWith = { link -> withContext(Dispatchers.IO) { PinnedTransport(link.pin, pairing = true).pair(link, Session.deviceName) } },
            onJoined = onJoined)
    }
    val nearby = remember { NearbyComputers(context, scope) }
    val join = joiner.current
    // The list looks only while the person is typing an address with the sheet open.
    DisposableEffect(join == null) {
        if (join == null) nearby.start() else nearby.stop()
        onDispose { nearby.stop() }
    }
    var address by remember { mutableStateOf("") }
    var port by remember { mutableStateOf("") }
    ModalBottomSheet({ joiner.cancel(); onDismiss() }, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = palette.panel) {
        Column(
            Modifier.verticalScroll(rememberScrollState()).padding(horizontal = DesignTokens.space5).padding(bottom = DesignTokens.space5),
            verticalArrangement = Arrangement.spacedBy(DesignTokens.space3),
        ) {
            Text(stringResource(R.string.phoneJoinAddressTitle), style = Type.headline, color = palette.text)
            if (join == null) {
                Typing(address, { address = it }, port, { port = it }, joiner, nearby)
            } else {
                Step(join.address.host, join.step, join.problem, joiner, onCancel = { joiner.cancel(); onDismiss() })
            }
        }
    }
}

@Composable
private fun Typing(address: String, onAddress: (String) -> Unit, port: String, onPort: (String) -> Unit, joiner: AddressJoiner, nearby: NearbyComputers) {
    val palette = LocalPalette.current
    val context = LocalContext.current
    var account by remember { mutableStateOf("") }
    var asking by remember { mutableStateOf(false) }
    val shape = RoundedCornerShape(DesignTokens.controlRadius)
    Text(stringResource(R.string.phoneAddressTypingHelp), style = Type.callout, color = palette.secondary)
    OutlinedTextField(address, onAddress, Modifier.fillMaxWidth().testTag("ssh-address"), textStyle = Type.data, singleLine = true,
        placeholder = { Text("kun@studio", style = Type.callout) }, shape = shape, colors = fieldColors(),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false))
    OutlinedTextField(port, onPort, Modifier.fillMaxWidth().testTag("ssh-port"), textStyle = Type.data, singleLine = true,
        placeholder = { Text(stringResource(R.string.phoneAddressPortField), style = Type.callout) }, shape = shape, colors = fieldColors(),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
    joiner.typingProblem?.let { Callout(stringResource(it)) }

    Micro(stringResource(R.string.phoneAddressOnThisNetwork))
    val computers = nearby.computers
    if (computers.isEmpty()) {
        Text(stringResource(if (nearby.failed) R.string.phoneAddressLookingFailed else R.string.phoneAddressLooking),
            style = Type.caption, color = if (nearby.failed) palette.warning else palette.secondary)
    } else {
        OutlinedTextField(account, { account = it }, Modifier.fillMaxWidth().testTag("ssh-account"), textStyle = Type.data, singleLine = true,
            placeholder = { Text(stringResource(R.string.phoneAddressAccountField), style = Type.callout) }, shape = shape, colors = fieldColors(),
            keyboardOptions = KeyboardOptions(autoCorrectEnabled = false))
        Text(stringResource(R.string.phoneAddressAccountHelp), style = Type.caption, color = palette.secondary)
        Panel(raised = false) {
            computers.forEachIndexed { index, computer ->
                if (index > 0) HorizontalDivider(color = palette.line)
                NearbyRow(computer, enabled = account.isNotBlank()) {
                    onAddress("${account.trim()}@${computer.host}")
                    onPort(if (computer.port == 22) "" else computer.port.toString())
                }
            }
        }
    }
    when (val sweep = nearby.sweep) {
        Sweep.Idle -> TextButton({ asking = true }, Modifier.heightIn(min = 48.dp).testTag("ssh-sweep")) {
            Text(stringResource(R.string.phoneAddressSweepOffer), style = Type.caption, color = palette.accent)
        }
        is Sweep.Sweeping -> Row(Modifier.heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(DesignTokens.space2)) {
            CircularProgressIndicator(Modifier.size(16.dp), color = palette.accent, strokeWidth = 2.dp)
            Text(context.resources.getQuantityString(R.plurals.phoneAddressSweeping, sweep.addresses).fill("count" to sweep.addresses.toString()),
                style = Type.caption, color = palette.secondary)
        }
        Sweep.Done -> if (computers.none { it.swept }) Text(stringResource(R.string.phoneAddressSweptNone), style = Type.caption, color = palette.secondary)
        Sweep.NoNetwork -> Text(stringResource(R.string.phoneAddressNoNetwork), style = Type.caption, color = palette.secondary)
    }
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
        ChoiceButton(stringResource(R.string.phoneCommonContinue), Choice.Primary, enabled = address.isNotBlank(), modifier = Modifier.testTag("ssh-continue")) {
            joiner.join(address, port)
        }
    }
    if (asking) AlertDialog(
        onDismissRequest = { asking = false },
        title = { Text(stringResource(R.string.phoneAddressSweepAsk)) },
        text = { Text(stringResource(R.string.phoneAddressSweepWarning)) },
        confirmButton = { TextButton({ asking = false; nearby.sweepNetwork() }) { Text(stringResource(R.string.phoneAddressSweepLook)) } },
        dismissButton = { TextButton({ asking = false }) { Text(stringResource(R.string.phoneCommonCancel)) } },
    )
}

@Composable
private fun NearbyRow(computer: NearbyComputer, enabled: Boolean, onClick: () -> Unit) {
    val palette = LocalPalette.current
    Column(
        Modifier.fillMaxWidth().heightIn(min = 56.dp).clickable(enabled = enabled, onClick = onClick).testTag("nearby-ssh-" + computer.id)
            .padding(horizontal = DesignTokens.space4, vertical = DesignTokens.space3),
    ) {
        val tint = if (enabled) palette.text else palette.muted
        Text(computer.name, style = Type.headline, color = tint)
        Text(if (computer.swept) stringResource(R.string.phoneAddressSweptLine) else computer.host,
            style = if (computer.swept) Type.caption else Type.data, color = palette.secondary)
    }
}

@Composable
private fun Step(host: String, step: AddressStep, problem: AddressProblem?, joiner: AddressJoiner, onCancel: () -> Unit) {
    val palette = LocalPalette.current
    val clipboard = LocalClipboardManager.current
    var password by remember { mutableStateOf("") }
    var copied by remember { mutableStateOf(false) }
    val shape = RoundedCornerShape(DesignTokens.controlRadius)
    val said = problem?.let { words(it.words, "host" to it.host.ifEmpty { host }) }
    @Composable fun problemLine() { said?.let { Callout(it, modifier = Modifier.testTag("ssh-problem")) } }
    when (step) {
        AddressStep.Working -> Row(Modifier.fillMaxWidth().testTag("ssh-working"), horizontalArrangement = Arrangement.spacedBy(DesignTokens.space3), verticalAlignment = Alignment.CenterVertically) {
            CircularProgressIndicator(Modifier.size(20.dp), color = palette.accent, strokeWidth = 2.dp)
            Text(words(R.string.phoneAddressSigningIn, "computer" to host), style = Type.callout, color = palette.secondary)
        }
        is AddressStep.Trust -> {
            Text(words(R.string.phoneAddressTrustAsk, "computer" to host), style = Type.headline, color = palette.text)
            Text(words(R.string.phoneAddressTrustLine, "computer" to host), style = Type.callout, color = palette.secondary)
            Panel(raised = false) {
                Text(step.key.fingerprint, style = Type.data, color = palette.text, modifier = Modifier.padding(DesignTokens.space3).testTag("ssh-fingerprint"))
            }
            Text(stringResource(R.string.phoneAddressTrustWarning), style = Type.caption, color = palette.secondary)
            problemLine()
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(DesignTokens.space2, Alignment.End)) {
                ChoiceButton(stringResource(R.string.phoneAddressNotThisOne), Choice.Secondary, modifier = Modifier.testTag("ssh-not-this-one"), onClick = onCancel)
                ChoiceButton(words(R.string.phoneAddressTrustNamed, "computer" to host), Choice.Primary, modifier = Modifier.testTag("ssh-trust")) { joiner.trust() }
            }
        }
        is AddressStep.KeyRefused -> {
            if (step.takesPassword) {
                Text(words(R.string.phoneAddressKeyRefusedPassword, "computer" to host), style = Type.callout, color = palette.secondary)
                OutlinedTextField(password, { password = it }, Modifier.fillMaxWidth().testTag("ssh-password"), textStyle = Type.data, singleLine = true,
                    placeholder = { Text(words(R.string.phoneAddressPasswordField, "computer" to host), style = Type.callout) }, shape = shape, colors = fieldColors(),
                    visualTransformation = PasswordVisualTransformation(), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false))
                Text(stringResource(R.string.phoneAddressCopyKeyInstead), style = Type.caption, color = palette.secondary)
            } else {
                Text(words(R.string.phoneAddressKeyRefused, "computer" to host), style = Type.callout, color = palette.secondary)
            }
            joiner.keyLine?.let { line ->
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(line, style = Type.micro, color = palette.text, maxLines = 4, modifier = Modifier.weight(1f).testTag("ssh-public-key"))
                    TextButton({ clipboard.setText(AnnotatedString(line)); copied = true }, Modifier.testTag("ssh-copy-key")) {
                        Text(stringResource(if (copied) R.string.phoneCommonCopied else R.string.phoneAddressCopyKey), style = Type.caption, color = palette.accent)
                    }
                }
            }
            problemLine()
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(DesignTokens.space2, Alignment.End)) {
                ChoiceButton(stringResource(R.string.phoneCommonTryAgain), if (step.takesPassword) Choice.Secondary else Choice.Primary, modifier = Modifier.testTag("ssh-try-again")) { joiner.tryAgain() }
                if (step.takesPassword) {
                    ChoiceButton(stringResource(R.string.phoneAddressSignInOnce), Choice.Primary, enabled = password.isNotEmpty(), modifier = Modifier.testTag("ssh-send-password")) {
                        val typed = password; password = ""; joiner.sendPassword(typed)
                    }
                }
            }
        }
        AddressStep.Stopped -> {
            problemLine()
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(DesignTokens.space2, Alignment.End)) {
                ChoiceButton(stringResource(R.string.phoneCommonCancel), Choice.Secondary, onClick = onCancel)
                ChoiceButton(stringResource(R.string.phoneCommonTryAgain), Choice.Primary, modifier = Modifier.testTag("ssh-try-again")) { joiner.tryAgain() }
            }
        }
    }
    Spacer(Modifier.height(DesignTokens.space2))
}
