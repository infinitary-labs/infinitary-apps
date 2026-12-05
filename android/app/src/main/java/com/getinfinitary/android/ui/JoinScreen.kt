package com.getinfinitary.android.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.getinfinitary.android.R
import com.getinfinitary.android.net.JoinLink
import com.getinfinitary.android.net.JoinedMac
import com.getinfinitary.android.net.PhoneError
import com.getinfinitary.android.net.PinnedTransport
import com.getinfinitary.android.net.Session
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * First launch: the welcome, then the two ways in as rows in one list - Scan the code and Paste its link - as the
 * iPhone shows them. A link opened from elsewhere arrives as [incoming] and joins straight away.
 */
@Composable
fun JoinScreen(incoming: String?, removed: Boolean, onCancel: (() -> Unit)? = null, onSample: (() -> Unit)? = null, onJoined: (JoinedMac) -> Unit) {
    val palette = LocalPalette.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var joining by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    var pasting by remember { mutableStateOf(false) }
    var addressing by remember { mutableStateOf(false) }

    fun join(text: String) {
        problem = null
        val link = try {
            JoinLink.parse(text, R.string.phoneJoinLinkDamaged, R.string.phoneJoinLinkUnsupported)
        } catch (error: PhoneError) {
            problem = context.getString(error.words); return
        }
        joining = true
        scope.launch {
            runCatching { withContext(Dispatchers.IO) { PinnedTransport(link.pin, pairing = true).pair(link, Session.deviceName) } }
                .onSuccess(onJoined)
                .onFailure { problem = context.getString((it as? PhoneError)?.words ?: R.string.phoneJoinUnavailable) }
            joining = false
        }
    }

    remember(incoming) { incoming?.let(::join); 0 }

    Box(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding()) {
        Column(
            Modifier.fillMaxWidth().widthIn(max = 560.dp).align(Alignment.Center).verticalScroll(rememberScrollState())
                .padding(horizontal = DesignTokens.space5, vertical = DesignTokens.space5),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Tesseract(Modifier.size(132.dp))
            Spacer(Modifier.height(DesignTokens.space5))
            Text(stringResource(if (removed) R.string.phoneJoinRemovedTitle else R.string.phoneJoinWelcomeTitle),
                style = Type.display, color = palette.text, textAlign = TextAlign.Center)
            Spacer(Modifier.height(DesignTokens.space3))
            Text(stringResource(if (removed) R.string.phoneJoinRemovedLine else R.string.phoneJoinWelcomeLine),
                style = Type.body, color = palette.secondary, textAlign = TextAlign.Center)
            Spacer(Modifier.height(DesignTokens.space5))
            if (joining) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(DesignTokens.space3)) {
                    CircularProgressIndicator(Modifier.size(20.dp), color = palette.accent, strokeWidth = 2.dp)
                    Text(stringResource(R.string.phoneJoinJoining), style = Type.callout, color = palette.secondary)
                }
            } else {
                Panel(raised = false) {
                    WayIn(Icons.scan, stringResource(R.string.phoneJoinScanTitle), stringResource(R.string.phoneJoinScanLine)) {
                        val options = GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build()
                        GmsBarcodeScanning.getClient(context, options).startScan()
                            .addOnSuccessListener { code -> code.rawValue?.let(::join) }
                            .addOnFailureListener { problem = context.getString(R.string.phoneJoinCameraFailed) }
                    }
                    HorizontalDivider(color = palette.line)
                    WayIn(Icons.clipboard, stringResource(R.string.phoneJoinPasteTitle), stringResource(R.string.phoneJoinPasteLine)) { pasting = true }
                    HorizontalDivider(color = palette.line)
                    WayIn(Icons.atSign, stringResource(R.string.phoneJoinAddressTitle), stringResource(R.string.phoneJoinAddressLine), Modifier.testTag("join-by-address")) { addressing = true }
                }
            }
            // Below the ways in: a made-up computer, for a person without Infinitary on a computer yet (docs/ios.md, "The sample").
            if (onSample != null && !joining) {
                Spacer(Modifier.height(DesignTokens.space3))
                Panel(raised = false) {
                    WayIn(Icons.house, stringResource(R.string.phoneSampleOpenTitle), stringResource(R.string.phoneSampleOpenLine), Modifier.testTag("look-around-sample"), onSample)
                }
            }
            problem?.let { Callout(it, modifier = Modifier.fillMaxWidth().padding(top = DesignTokens.space3)) }
            // Add another computer: the computer shown stays kept, so the person may go back to it.
            if (onCancel != null && !joining) {
                Spacer(Modifier.height(DesignTokens.space3))
                ChoiceButton(stringResource(R.string.phoneCommonCancel), Choice.Secondary, onClick = onCancel)
            }
        }
    }
    if (pasting) PasteSheet(onDismiss = { pasting = false }) { pasting = false; join(it) }
    if (addressing) AddressSheet(onDismiss = { addressing = false }) { addressing = false; onJoined(it) }
}

@Composable
private fun WayIn(icon: ImageVector, title: String, line: String, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val palette = LocalPalette.current
    Row(
        modifier.fillMaxWidth().heightIn(min = 64.dp).clickable(onClick = onClick)
            .padding(horizontal = DesignTokens.space4, vertical = DesignTokens.space3),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, null, Modifier.size(22.dp), tint = palette.accent)
        Column(Modifier.weight(1f).padding(horizontal = DesignTokens.space3)) {
            Text(title, style = Type.headline, color = palette.text)
            Text(line, style = Type.caption, color = palette.secondary)
        }
        Icon(Icons.chevronRight, null, Modifier.size(18.dp), tint = palette.muted)
    }
}

@Composable
fun fieldColors() = LocalPalette.current.let { palette ->
    OutlinedTextFieldDefaults.colors(
        focusedContainerColor = palette.panel, unfocusedContainerColor = palette.panel, focusedBorderColor = palette.lineStrong,
        unfocusedBorderColor = palette.line, cursorColor = palette.accent, focusedTextColor = palette.text,
        unfocusedTextColor = palette.text, focusedPlaceholderColor = palette.muted, unfocusedPlaceholderColor = palette.muted,
        focusedLabelColor = palette.secondary, unfocusedLabelColor = palette.muted,
    )
}

@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
@Composable
private fun PasteSheet(onDismiss: () -> Unit, onJoin: (String) -> Unit) {
    val palette = LocalPalette.current
    var text by remember { mutableStateOf("") }
    ModalBottomSheet(onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = palette.panel) {
        Column(Modifier.padding(horizontal = DesignTokens.space5).padding(bottom = DesignTokens.space5)) {
            Text(stringResource(R.string.phoneJoinPasteTitle), style = Type.headline, color = palette.text)
            Spacer(Modifier.height(DesignTokens.space2))
            Text(stringResource(R.string.phoneJoinPasteHelp), style = Type.callout, color = palette.secondary)
            Spacer(Modifier.height(DesignTokens.space4))
            OutlinedTextField(text, { text = it }, Modifier.fillMaxWidth(), textStyle = Type.data,
                placeholder = { Text(stringResource(R.string.phoneJoinPasteField), style = Type.callout) },
                shape = androidx.compose.foundation.shape.RoundedCornerShape(DesignTokens.controlRadius), colors = fieldColors(), minLines = 3)
            Spacer(Modifier.height(DesignTokens.space4))
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(DesignTokens.space2, Alignment.End)) {
                ChoiceButton(stringResource(R.string.phoneCommonCancel), Choice.Secondary, onClick = onDismiss)
                ChoiceButton(stringResource(R.string.phoneCommonContinue), Choice.Primary, enabled = text.isNotBlank()) { onJoin(text) }
            }
        }
    }
}
