package com.getinfinitary.app

import android.content.ClipData
import android.content.ClipboardManager
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import com.getinfinitary.kit.PhoneConnectionStep
import com.getinfinitary.kit.PhoneConnections
import com.getinfinitary.kit.PhoneConnectionsPage
import com.getinfinitary.kit.PhoneDotTone
import com.getinfinitary.kit.PhoneMessages
import com.getinfinitary.kit.PhoneSession
import com.getinfinitary.kit.PhoneSignInStep

/** The shown computer's other integrations; none in the sample, which has no computer to connect one on. */
val LocalConnections = compositionLocalOf<PhoneConnections?> { null }

/**
 * Settings → Integrations under Google's row: every other integration the computer holds and the ones this phone can
 * add (docs/android/integrations.md), the iPhone's `PhoneIntegrationsView`. Pressing one opens its steps.
 */
@Composable
internal fun ConnectionsList(page: PhoneConnectionsPage, onOpen: (String) -> Unit, onAdd: (String) -> Unit) {
    val palette = LocalPalette.current
    Column(Modifier.testTag("connections"), verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
        if (page.rows.isNotEmpty()) {
            SectionLabel(page.title)
            Rows(page.rows) { row ->
                Pressed("connection-${row.name}", onPress = { onOpen(row.id) }) {
                    Dot(row.tone)
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(row.name, style = PhoneFonts.body, color = palette.text)
                        if (row.line.isNotEmpty()) Text(
                            row.line, style = PhoneFonts.caption, color = if (row.tone == PhoneDotTone.Danger) palette.danger else palette.secondary,
                        )
                    }
                    RowChevron()
                }
            }
        }
        page.blocked?.let { NoteLine(it, if (page.checking) palette.secondary else palette.warning, tag = "connections-blocked") }
        page.unable?.let { NoteLine(it, tag = "connections-unable") }
        if (page.adds.isNotEmpty()) {
            SectionLabel(page.addTitle)
            Rows(page.adds) { add ->
                Pressed("connection-add-${add.what}", enabled = !add.off, onPress = { onAdd(add.what) }) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(add.label, style = PhoneFonts.body, color = if (add.off) palette.muted else palette.text)
                        add.note?.let { Text(it, style = PhoneFonts.caption, color = palette.secondary) }
                    }
                    Icon(PhoneIcons.plus, contentDescription = null, tint = palette.muted, modifier = Modifier.size(16.dp))
                }
            }
        }
    }
}

/** One pressable row of a [Rows] group. */
@Composable
private fun Pressed(tag: String, enabled: Boolean = true, onPress: () -> Unit, content: @Composable RowScope.() -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(enabled = enabled, role = Role.Button, onClick = onPress)
            .padding(horizontal = PhoneTheme.space4, vertical = PhoneTheme.space3).testTag(tag),
        horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space3), verticalAlignment = Alignment.CenterVertically, content = content,
    )
}

/** Keeps the connections read while Settings is open, opens a sign-in's page over the app, and shows the steps. */
@Composable
internal fun ConnectionSteps(session: PhoneSession, connections: PhoneConnections, frosted: Boolean) {
    val context = LocalContext.current
    val state by connections.state.collectAsState()
    val reach by session.reach.collectAsState()
    val reached by session.reachCount.collectAsState()
    LaunchedEffect(connections) { session.follow { connections.read() } }
    LaunchedEffect(connections, reach, reached) { connections.returned() }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { connections.returned() }
    LaunchedEffect(state.page) {
        val page = state.page ?: return@LaunchedEffect
        openSignInPage(context, page)
        connections.shown()
    }
    val step = state.step ?: return
    // A swipe that slips never stops a sign-in under way: Cancel, Close and Back do.
    PhoneSheet(frosted, onClose = connections::close, tall = true, stays = step.waiting != null || step.form != null) {
        ConnectionStepBody(
            step, state.sending, onPress = connections::press, onSubmit = connections::submit, onOpen = { openSignInPage(context, it) },
            onCopy = { context.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(ClipData.newPlainText(null, it)) },
        )
    }
}

/** One step, drawn as the computer's script answers it, the iPhone's `PhoneConnectionSheet`. */
@Composable
internal fun ConnectionStepBody(
    step: PhoneConnectionStep, sending: Boolean, onPress: (String) -> Unit, onSubmit: (Map<String, String>) -> Unit, onOpen: (String) -> Unit, onCopy: (String) -> Unit,
) {
    Column(
        Modifier.fillMaxWidth().verticalScroll(rememberScrollState().also { PhoneMotion.Scroll(it) }).padding(horizontal = PhoneTheme.space5)
            .padding(bottom = PhoneTheme.space5).testTag("sign-in-step-${step.id}"),
        verticalArrangement = Arrangement.spacedBy(PhoneTheme.space4),
    ) {
        StepHead(step.title, step.lines)
        HowSteps(step, onOpen, onCopy)
        if (step.choices.isNotEmpty()) SignInChoices(step.choices, onPress = onPress)
        step.form?.let { Form(step, it, sending, onSubmit) }
        step.notes.forEachIndexed { at, note -> NoteLine(note, tag = "sign-in-note-$at") }
        for (link in step.links) StepLink(link, Modifier, onOpen)
        StepFoot(step.waiting, step.problem, step.buttons, step.foot, onPress)
        step.rules?.let { RulesShown(step.id, it) }
    }
}

/** The steps on another site: each with its page, or the value to copy there. */
@Composable
private fun HowSteps(step: PhoneConnectionStep, onOpen: (String) -> Unit, onCopy: (String) -> Unit) {
    val palette = LocalPalette.current
    var copied by remember(step.id) { mutableStateOf<Int?>(null) }
    step.how.forEachIndexed { at, how ->
        Column(verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
            Text(
                buildAnnotatedString {
                    if (step.how.size > 1) withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { append("${at + 1}. ") }
                    append(how.text)
                },
                style = PhoneFonts.callout, color = palette.text, modifier = Modifier.testTag("sign-in-how-$at"),
            )
            how.link?.let { StepLink(it, Modifier.testTag("sign-in-how-$at-link"), onOpen) }
            how.copy?.let { copy ->
                Row(
                    Modifier.fillMaxWidth().inset(palette).padding(PhoneTheme.space3),
                    horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space3), verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(copy.label, style = PhoneFonts.caption, color = palette.secondary)
                        SelectionContainer {
                            Text(
                                copy.value, color = palette.text, maxLines = 8, overflow = TextOverflow.Ellipsis,
                                style = PhoneFonts.mono.copy(fontSize = 14.sp, lineHeight = 19.sp, textDirection = TextDirection.Ltr, textAlign = TextAlign.Left),
                                modifier = Modifier.testTag("sign-in-how-$at-value"),
                            )
                        }
                    }
                    PhoneButton(
                        if (copied == at) PhoneMessages.`integrationsMcpOwnAppCopied`() else PhoneMessages.`integrationsMcpOwnAppCopy`(), tag = "sign-in-how-$at-copy",
                    ) { onCopy(copy.value); copied = at }
                }
            }
        }
    }
}

/** What a step asks to be typed. A new step starts from its own words, so nothing typed for one is left for another. */
@Composable
private fun Form(step: PhoneConnectionStep, form: PhoneConnectionStep.Form, sending: Boolean, onSubmit: (Map<String, String>) -> Unit) {
    val palette = LocalPalette.current
    // Kept in memory alone, never in the window's saved state, since a key may be typed here.
    var drafts by remember(step.id) { mutableStateOf(form.fields.associate { it.id to it.value.orEmpty() }) }
    val ready = !sending && form.fields.all { it.optional || !drafts[it.id].isNullOrBlank() }
    val send = {
        if (ready) {
            val values = drafts
            // A key leaves the field with the press that sends it.
            drafts = drafts + form.fields.filter { it.secret }.associate { it.id to "" }
            onSubmit(values)
        }
    }
    Column(verticalArrangement = Arrangement.spacedBy(PhoneTheme.space4)) {
        form.fields.forEach { field ->
            val last = field.id == form.fields.last().id
            Column(verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
                Text(field.label, style = PhoneFonts.caption, color = palette.secondary)
                PhoneField(
                    drafts[field.id].orEmpty(), { drafts = drafts + (field.id to it) }, field.placeholder.orEmpty(), singleLine = true,
                    tag = "sign-in-field-${field.id}", secret = field.secret, label = field.label,
                    keyboard = KeyboardOptions(
                        keyboardType = if (field.secret) KeyboardType.Password else KeyboardType.Text, autoCorrectEnabled = false,
                        imeAction = if (last) ImeAction.Send else ImeAction.Next,
                    ),
                    actions = KeyboardActions(onSend = { send() }),
                )
                field.hint?.let { Text(it, style = PhoneFonts.caption, color = palette.secondary) }
            }
        }
        PhoneButton(form.send, primary = step.buttons.none { it.tone == PhoneSignInStep.Tone.Primary }, enabled = ready, tag = "sign-in-send", onClick = send)
    }
}

/** What the integration may do without asking, one group a row; pressing a group shows its actions. */
@Composable
private fun RulesShown(stepId: String, rules: PhoneConnectionStep.Rules) {
    val palette = LocalPalette.current
    var opened by remember(stepId) { mutableStateOf(setOf<String>()) }
    Column(verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
        SectionLabel(rules.title)
        Rows(rules.groups) { group ->
            val open = group.id in opened
            Column {
                Pressed("sign-in-rule-${group.id}", onPress = { opened = if (open) opened - group.id else opened + group.id }) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(group.label, style = PhoneFonts.body, color = palette.text)
                        Text(group.rule, style = PhoneFonts.caption, color = palette.secondary)
                        group.note?.let { Text(it, style = PhoneFonts.caption, color = palette.secondary) }
                    }
                    Icon(PhoneIcons.chevronRight, contentDescription = null, tint = palette.muted, modifier = Modifier.size(16.dp).rotate(if (open) -90f else 90f))
                }
                if (open) Column(
                    Modifier.padding(horizontal = PhoneTheme.space4).padding(bottom = PhoneTheme.space3), verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2),
                ) {
                    for (action in group.actions) Row(
                        Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}, horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space3),
                    ) {
                        Text(action.label, style = PhoneFonts.callout, color = palette.text, modifier = Modifier.weight(1f))
                        Text(action.rule, style = PhoneFonts.caption, color = palette.secondary, textAlign = TextAlign.End)
                    }
                }
            }
        }
        NoteLine(rules.note, tag = "sign-in-rules-note")
    }
}
