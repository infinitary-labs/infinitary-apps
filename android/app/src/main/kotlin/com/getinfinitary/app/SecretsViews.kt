package com.getinfinitary.app

import android.content.ClipData
import android.content.ClipboardManager
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material3.Icon
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.toggleableState
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.dp
import com.getinfinitary.kit.FACT_GAP
import com.getinfinitary.kit.PhoneApprovals
import com.getinfinitary.kit.PhoneCard
import com.getinfinitary.kit.PhoneMessages
import com.getinfinitary.kit.PhoneSecretAsk
import com.getinfinitary.kit.PhoneSecretBring
import com.getinfinitary.kit.PhoneSecrets
import com.getinfinitary.kit.PhoneSession
import com.getinfinitary.kit.PhoneWords
import com.getinfinitary.kit.flag
import com.getinfinitary.kit.get
import com.getinfinitary.kit.list
import com.getinfinitary.kit.text
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement

/** The shown computer's Secrets approvals on this phone, which its cards read; none for the sample. */
val LocalSecrets = compositionLocalOf<PhoneSecrets?> { null }

/**
 * Settings → This phone → Secrets approvals (docs/secrets.md, "Remote decisions"), the iPhone's: shown only while the
 * computer offers Secrets. One switch, Approves secret uses, the same one the computer's Settings → Devices shows beside
 * this phone; turning it on offers this phone's key, and the computer's code comparison stays the one confirmation.
 * Turning it off is the computer's, which confirms that too, so here it says where.
 */
@Composable
internal fun ApprovalsSection(session: PhoneSession, secrets: PhoneSecrets) {
    val palette = LocalPalette.current
    val scope = rememberCoroutineScope()
    val mac by session.mac.collectAsState()
    // Each flow the standing reads, so a change to any redraws the section.
    val terminal = secrets.approvals.collectAsState().value?.terminal
    secrets.key.collectAsState().value
    secrets.damage.collectAsState().value
    val problem by secrets.problem.collectAsState()
    val busy by secrets.busy.collectAsState()
    val canChange = session.changesOff.collectAsState().value == null
    val standing = secrets.standing
    if (standing == PhoneSecrets.Standing.Unavailable) return
    val device = PhoneMessages.`phoneSettingsThisPhone`()
    val thisDevice = PhoneMessages.`phoneSettingsThisPhoneInline`()
    val computer = mac.name
    val code = secrets.code

    Column(verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2), modifier = Modifier.testTag("approvals")) {
        if (standing == PhoneSecrets.Standing.Damaged) {
            // A record this phone reads but cannot use. Only this choice replaces it, under a new device name, so the
            // computer confirms the new key like a first one and keeps any earlier one.
            Note(PhoneMessages.`phoneSettingsApprovalDamaged`(`computer` = computer, `device` = device), "approval-damaged")
            PhoneButton(PhoneMessages.`phoneSettingsSetUpAgain`(), primary = true, enabled = !busy && canChange, tag = "approval-set-up") {
                scope.launch { secrets.setUpAgain() }
            }
            Note(PhoneMessages.`phoneSettingsApprovalEarlierListed`(`computer` = computer, `device` = thisDevice))
        } else {
            val on = standing == PhoneSecrets.Standing.Enrolled || standing == PhoneSecrets.Standing.Offered
            val words = PhoneMessages.`phoneSettingsApprovesSecretUses`()
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(words, style = PhoneFonts.body, color = palette.text, modifier = Modifier.weight(1f))
                // Only turning it on acts here; once on, it stays until the computer turns it off.
                Switch(
                    checked = on,
                    onCheckedChange = { if (it && !on) scope.launch { secrets.setUp() } },
                    enabled = !on && !busy && canChange,
                    colors = SwitchDefaults.colors(
                        checkedTrackColor = palette.accent, checkedThumbColor = palette.onAccent,
                        uncheckedTrackColor = palette.panel, uncheckedBorderColor = palette.lineStrong, uncheckedThumbColor = palette.secondary,
                        disabledCheckedTrackColor = palette.accent, disabledCheckedThumbColor = palette.onAccent,
                    ),
                    modifier = Modifier.semantics { contentDescription = words }.testTag("approval-switch"),
                )
            }
            when (standing) {
                PhoneSecrets.Standing.Offered -> {
                    if (terminal == null) Note(PhoneMessages.`phoneSettingsApprovalConfirmOn`(`computer` = computer))
                    else {
                        Note(PhoneMessages.`phoneSettingsApprovalRunThere`(`computer` = computer))
                        ApprovalCommand(terminal.command)
                        Note(PhoneMessages.`phoneSettingsApprovalSameCode`())
                    }
                    Text(
                        code, style = PhoneFonts.title, color = palette.text,
                        modifier = Modifier.semantics { contentDescription = PhoneMessages.`phoneSettingsApprovalCode`(`code` = code) }.testTag("approval-code"),
                    )
                    if (terminal == null) Note(PhoneMessages.`phoneSettingsApprovalCodesDiffer`())
                }
                PhoneSecrets.Standing.Enrolled -> {
                    Note(PhoneMessages.`phoneSettingsApprovalEnrolled`(`confirmation` = secrets.confirmation, `device` = device), "approval-enrolled")
                    // The code compared in the terminal also covered the offer's nonce, so the key's own code here would read as a
                    // mismatch, and no window on a computer that cannot confirm the person turns this off.
                    if (terminal == null) {
                        Text(PhoneMessages.`phoneSettingsApprovalCode`(`code` = code), style = PhoneFonts.mono, color = palette.muted)
                        Note(PhoneMessages.`phoneSettingsApprovalTurnOff`(`computer` = computer))
                    }
                }
                PhoneSecrets.Standing.Replaced -> Note(PhoneMessages.`phoneSettingsApprovalReplaced`(`computer` = computer, `device` = thisDevice))
                else -> Note(
                    if (terminal == null) PhoneMessages.`phoneSettingsApprovalOffer`(`computer` = computer, `confirmation` = secrets.confirmation, `device` = thisDevice)
                    else PhoneMessages.`phoneSettingsApprovalOfferTerminal`(`computer` = computer, `confirmation` = secrets.confirmation, `device` = thisDevice),
                )
            }
        }
        problem?.let { Text(it, style = PhoneFonts.callout, color = palette.warning, modifier = Modifier.testTag("approval-problem")) }
    }
}

/**
 * The line to run in the computer's terminal, drawn as a card's text to take out is: in a box, wrapping beside a small
 * Copy in its top corner, which reads Copied for a moment (`docs/card-authoring.md`, "Text to take out").
 */
@Composable
private fun ApprovalCommand(command: String) {
    val palette = LocalPalette.current
    val context = LocalContext.current
    val shape = RoundedCornerShape(PhoneTheme.controlRadius)
    var copied by remember { mutableStateOf(false) }
    LaunchedEffect(copied) {
        if (copied) {
            delay(COPIED_MS)
            copied = false
        }
    }
    Row(
        Modifier.fillMaxWidth().background(palette.panel, shape).border(1.dp, palette.line, shape).padding(start = PhoneTheme.space3),
        verticalAlignment = Alignment.Top,
    ) {
        SelectionContainer(Modifier.weight(1f).padding(vertical = PhoneTheme.space3)) {
            Text(command, style = PhoneFonts.mono.copy(textDirection = TextDirection.Ltr), color = palette.text, modifier = Modifier.testTag("approval-command"))
        }
        Box(
            Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp).clip(shape).clickable(role = Role.Button) {
                context.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(ClipData.newPlainText(null, command))
                copied = true
            }.testTag("approval-copy"),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                if (copied) PhoneMessages.`cardNoteCopied`() else PhoneMessages.`cardNoteCopy`(),
                style = PhoneFonts.caption, color = if (copied) palette.ok else palette.secondary,
                modifier = Modifier.padding(horizontal = PhoneTheme.space2).background(palette.raised, shape).border(1.dp, palette.line, shape)
                    .padding(horizontal = PhoneTheme.space2, vertical = 2.dp),
            )
        }
    }
}

private const val COPIED_MS = 1_500L

@Composable
private fun Note(words: String, tag: String? = null) {
    Text(
        words, style = PhoneFonts.callout, color = LocalPalette.current.secondary,
        modifier = if (tag != null) Modifier.testTag(tag) else Modifier,
    )
}

/**
 * A Secrets use the computer raised: an enrolled phone allows it with its confirmation and signature, any phone may refuse
 * it, and one it cannot make here says where (docs/secrets.md, "Remote decisions"). The phone keeps every choice the
 * computer's card carries; a choice only the computer makes is a small link beside the note, so the choices made here
 * keep one row, or a dim row of the Allow button's menu where the card draws one. Until the computer's list names the
 * `use`, the note says the phone is still reading and only Not now takes a press.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ApprovalFoot(
    card: PhoneCard,
    use: PhoneApprovals.Use?,
    secrets: PhoneSecrets,
    computer: String,
    enabled: Boolean,
    onChoose: (JsonElement) -> Unit,
    /** The menu on the Allow button `card` draws in place of its yeses. */
    allow: AllowChoices? = null,
) {
    val palette = LocalPalette.current
    val names = use?.let { it.secrets.map(it::named) }.orEmpty()
    // A title already naming one or two secrets keeps the names, rather than the foot saying them twice. A home that
    // draws the Allow menu names the title's secrets on its actions instead (`yes.named`).
    val phrases = when (names.size) {
        1 -> listOf("the ${names[0]} secret to ") // i18n-exempt: matched in the computer's own title, not shown
        2 -> listOf("the ${names[0]} and ${names[1]} secrets to ", "the ${names[1]} and ${names[0]} secrets to ") // i18n-exempt: matched in the computer's own title, not shown
        else -> emptyList()
    }
    val titled = card.actions.map { action -> action["yes"]["named"].list.mapNotNull { it.text } }.firstOrNull { it.isNotEmpty() }.orEmpty()
    val titleNames = titled.toSet() == names.toSet() || phrases.any { card.title.contains(it) }
    val choices = card.actions.sortedBy { if (it["variant"].text == "ghost") 0 else if (it["default"].flag) 2 else 1 }
        .map { it to secrets.choice(it["id"].text, use) }
    Column(Modifier.fillMaxWidth().padding(horizontal = PhoneTheme.space4, vertical = PhoneTheme.space2), verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
        if (use != null && !titleNames) for (secret in use.secrets) {
            Column(Modifier.semantics { contentDescription = use.named(secret) }.testTag("approval-secret-${secret.ref}")) {
                Text(secret.label, style = PhoneFonts.headline.ownDirectionFromLeading(), color = palette.text)
                use.detail(secret).takeIf { it.isNotEmpty() }?.let {
                    Text(it.joinToString(FACT_GAP), style = PhoneFonts.caption.ownDirectionFromLeading(), color = palette.secondary) // i18n-exempt: a separator between a secret's details
                }
            }
        }
        secrets.note(use, computer)?.let {
            Text(it, style = PhoneFonts.caption, color = palette.secondary, modifier = Modifier.testTag(if (use == null) "approval-reading" else "approval-note"))
        }
        for ((action, choice) in choices.filter { PhoneSecrets.aside(it.second, it.first["id"].text) }) {
            Text(
                card.label(action) ?: PhoneMessages.`phoneCardsChooseFallback`(), style = PhoneFonts.caption.ownDirectionFromLeading(), color = palette.accent,
                modifier = Modifier.alpha(if (choice == PhoneSecrets.Choice.Reading) 0.5f else 1f)
                    .clickable(enabled = enabled && choice != PhoneSecrets.Choice.Reading, role = Role.Button) { onChoose(action) }
                    .padding(vertical = PhoneTheme.space2).testTag(choice.tag(action["id"].text)),
            )
        }
        allow?.let { AllowReach(it.menu) }
        FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2, Alignment.End)) {
            for ((action, choice) in choices.filterNot { PhoneSecrets.aside(it.second, it.first["id"].text) }) {
                if (allow != null && action["id"] == allow.menu.drawn["id"]) {
                    AllowButton(
                        card.label(action) ?: PhoneMessages.`phoneCardsChooseFallback`(), allow, tag = choice.tag(action["id"].text),
                        muted = false, enabled = enabled && choice != PhoneSecrets.Choice.Reading, armed = false,
                    ) { onChoose(action) }
                    continue
                }
                PhoneButton(
                    card.label(action) ?: PhoneMessages.`phoneCardsChooseFallback`(),
                    primary = action["default"].flag, danger = action["danger"].flag,
                    enabled = enabled && choice != PhoneSecrets.Choice.Reading, tag = choice.tag(action["id"].text),
                ) { onChoose(action) }
            }
        }
    }
}

/**
 * One masked field per secret an ask names, as the computer's SecretAskFields draws them: each under its secret's name,
 * with its place and the version it replaces beside it once. The keyboard's action moves to the next field and, in the
 * last, saves.
 */
@Composable
internal fun SecretAskFields(ask: PhoneSecretAsk, values: Map<String, String>, enabled: Boolean, onValue: (String, String) -> Unit, onKeep: () -> Unit) {
    val palette = LocalPalette.current
    val focus = remember(ask.pass) { ask.fields.map { FocusRequester() } }
    Column(Modifier.fillMaxWidth().padding(horizontal = PhoneTheme.space4, vertical = PhoneTheme.space2), verticalArrangement = Arrangement.spacedBy(PhoneTheme.space3)) {
        ask.fields.forEachIndexed { at, field ->
            val described = (listOf(field.name) + field.details).joinToString(", ")
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Column {
                    Text(field.name, style = PhoneFonts.callout.copy(fontWeight = FontWeight.Medium).ownDirectionFromLeading(), color = palette.text)
                    for (detail in field.details) Text(detail, style = PhoneFonts.caption.ownDirectionFromLeading(), color = palette.secondary)
                }
                val last = at + 1 == ask.fields.size
                val value = values[field.id].orEmpty()
                val shape = RoundedCornerShape(PhoneTheme.controlRadius)
                BasicTextField(
                    value = value, onValueChange = { onValue(field.id, it) }, enabled = enabled, singleLine = true,
                    textStyle = PhoneFonts.callout.copy(color = palette.text), cursorBrush = SolidColor(palette.accent),
                    visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false,
                        imeAction = if (last) ImeAction.Done else ImeAction.Next),
                    keyboardActions = KeyboardActions(onNext = { focus[at + 1].requestFocus() }, onDone = { onKeep() }),
                    modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).focusRequester(focus[at])
                        .semantics { contentDescription = described }.testTag("secret-ask-${field.id}"),
                    decorationBox = { inner ->
                        Box(
                            Modifier.fillMaxWidth().background(palette.panel, shape).border(1.dp, palette.line, shape)
                                .padding(horizontal = PhoneTheme.space3, vertical = 13.dp),
                            contentAlignment = Alignment.CenterStart,
                        ) {
                            if (value.isEmpty()) Text(PhoneMessages.`phoneSecretsAskPlaceholder`(), style = PhoneFonts.callout, color = palette.muted)
                            inner()
                        }
                    },
                )
            }
        }
        Text(
            if (ask.fields.size > 1) PhoneMessages.`phoneSecretsAskNoteMany`() else PhoneMessages.`phoneSecretsAskNoteOne`(),
            style = PhoneFonts.caption, color = palette.secondary,
        )
    }
}

/**
 * Infinitary's own bring card: one tick row per secret the Bring into Secrets button offers, as the computer's
 * SecretBringPicks draws them, between the body and the choices. No value is ever here: Bring sends the button's pass
 * and the ticked rows' ids.
 */
@Composable
internal fun BringRows(bring: PhoneSecretBring, ticks: Set<String>, note: String?, enabled: Boolean, onTick: (PhoneSecretBring.Row) -> Unit) {
    val palette = LocalPalette.current
    Column(Modifier.fillMaxWidth().padding(horizontal = PhoneTheme.space4, vertical = PhoneTheme.space2), verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
        Text(PhoneMessages.`secretsBringPicks`(), style = PhoneFonts.caption, color = palette.secondary)
        for (row in bring.rows) {
            val on = row.id in ticks
            val open = row.cannot == null
            val described = (listOf(row.name) + listOfNotNull(row.place, row.note)).joinToString(", ")
            Row(
                Modifier.fillMaxWidth().heightIn(min = 48.dp)
                    .clickable(enabled = enabled && open, role = Role.Checkbox) { onTick(row) }
                    .semantics(mergeDescendants = true) {
                        contentDescription = described
                        toggleableState = ToggleableState(on)
                    }
                    .padding(vertical = 6.dp).testTag("secret-bring-${row.id}"),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(
                    if (on) PhoneIcons.squareCheck else PhoneIcons.square, contentDescription = null,
                    tint = if (on) palette.accent else palette.secondary, modifier = Modifier.size(20.dp),
                )
                Spacer(Modifier.width(PhoneTheme.space2))
                Column(Modifier.weight(1f)) {
                    Row {
                        Text(row.name, style = PhoneFonts.mono.ownDirectionFromLeading(), color = if (open) palette.text else palette.secondary)
                        row.place?.let { Text("${FACT_GAP}${PhoneWords.apart(it)}", style = PhoneFonts.callout, color = palette.secondary) } // i18n-exempt: a separator between a name and its place
                    }
                    row.note?.let { Text(it, style = PhoneFonts.caption.ownDirectionFromLeading(), color = palette.secondary) }
                }
            }
        }
        Text(PhoneMessages.`secretsBringNote`(), style = PhoneFonts.caption, color = palette.secondary)
        note?.let { Text(it, style = PhoneFonts.caption, color = palette.secondary, modifier = Modifier.testTag("secret-bring-approval-note")) }
    }
}

/** The line under a bring whose program gets kept keys: Only this time's words here, or where it can be allowed. */
internal fun bringNote(secrets: PhoneSecrets?, card: PhoneCard, computer: String): String? {
    val keyed = secrets?.keyBring(card.id) ?: return null
    return if (secrets.allows(keyed)) PhoneMessages.`phoneCardsApprovalAsks`(`confirmation` = secrets.confirmation)
    else secrets.notice(PhoneSecrets.Choice.SetUpFirst, computer)
}
