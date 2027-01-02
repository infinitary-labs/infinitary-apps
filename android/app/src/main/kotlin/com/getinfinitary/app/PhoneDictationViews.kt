package com.getinfinitary.app

import android.animation.ValueAnimator
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.dp
import com.getinfinitary.kit.PhoneCallAudio
import com.getinfinitary.kit.PhoneDictation
import com.getinfinitary.kit.PhoneDictationAnswer
import com.getinfinitary.kit.PhoneMessages
import com.getinfinitary.kit.PhoneReach
import com.getinfinitary.kit.PhoneRecordingPieces
import com.getinfinitary.kit.PhoneSession
import com.getinfinitary.kit.PhoneSpokenField

// The phone's microphone in a field (docs/android.md, "Dictation that keeps listening"; the iPhone's
// PhoneDictationViews.swift): the button that stands by while the keyboard is down, the row that stands in the field's
// place while it listens, and the line under the field. Each field draws these with its own shape; `PhoneDictation` holds
// all they show.

/**
 * The phone's sound for a recording, as the workspace makes it. The workspace asks Android's question for the microphone,
 * since the button that was pressed leaves as its field listens.
 */
internal val LocalPhoneSound = staticCompositionLocalOf<() -> PhoneCallAudio> { { error("No sound outside the workspace") } }

/** Whether a field offers the microphone now. It and a call never listen together, and one field listens at a time. */
@Composable
internal fun offersMicrophone(session: PhoneSession): Boolean {
    val offered by session.dictation.shown.collectPart { it.view.offered && it.listening == null }
    val onCall by session.call.shown.collectPart { it.on }
    val off by session.changesOff.collectAsState()
    val reach by session.reach.collectAsState()
    return offered && !onCall && off == null && reach == PhoneReach.InReach && !session.isSample
}

/** Where the cursor stands in a field, or stood as the field let its focus go. A field that changed since has none. */
@Stable
class PhoneSpokenCaret internal constructor() {
    private var left: Pair<String, Int>? = null
    private var now: (() -> Pair<String, Int>)? = null
    internal fun last(text: String): Int? = (now?.invoke() ?: left)?.takeIf { it.first == text }?.second

    internal fun watch(read: () -> Pair<String, Int>): Modifier = Modifier.onFocusChanged {
        if (it.isFocused) now = read else if (now != null) { left = read(); now = null }
    }
}

/** Starts listening, in Send's place or just before it. */
@Composable
internal fun PhoneDictateButton(
    session: PhoneSession, field: PhoneSpokenField, caret: PhoneSpokenCaret, text: () -> String, modifier: Modifier = Modifier,
    height: Dp = 44.dp,
    /** Off on a card beside the shown one and on a side turned away, which the key never means. */
    keys: Boolean = true,
) {
    val sound = LocalPhoneSound.current
    val down = rememberKeyboardDown()
    val listen = {
        val words = text()
        val at = caret.last(words)
        down()
        session.dictation.start(field, at, sound())
    }
    PhoneDictateKeys.Register(keys, field, listen)
    Box(
        modifier.size(44.dp, height).clickable(role = Role.Button, onClick = listen).testTag("dictate")
            .semantics { contentDescription = PhoneMessages.`phoneDictationStart`() },
        contentAlignment = Alignment.Center,
    ) { Icon(PhoneIcons.microphone, contentDescription = null, tint = LocalPalette.current.secondary, modifier = Modifier.size(20.dp)) }
}

/**
 * The microphones on screen, which Ctrl+Alt+D presses: the one over the others where several show. A record's box covers
 * the card, a note's comment stands in it, and the message box is under both.
 */
internal object PhoneDictateKeys {
    private class Entry(val field: PhoneSpokenField, val press: () -> Unit)
    private val shown = mutableListOf<Entry>()
    private fun rank(field: PhoneSpokenField) = when (field) {
        PhoneSpokenField.Message -> 1
        is PhoneSpokenField.Reply -> 2
        is PhoneSpokenField.Note -> 3
        is PhoneSpokenField.Steer -> 4
    }

    /** Presses it and answers true, or answers false while none shows. [home] says Home is in sight, where all but a task's box stand. */
    fun press(home: Boolean): Boolean =
        shown.filter { home || it.field is PhoneSpokenField.Steer }.maxByOrNull { rank(it.field) }?.let { it.press(); true } ?: false

    @Composable
    fun Register(active: Boolean, field: PhoneSpokenField, press: () -> Unit) {
        val current by rememberUpdatedState(press)
        DisposableEffect(active, field) {
            val entry = Entry(field) { current() }
            if (active) shown += entry
            onDispose { shown -= entry }
        }
    }
}

/** A 32 dp circle in a 44 dp touch area. */
@Composable
private fun RowControl(icon: ImageVector, words: String, tag: String, tint: Color, fill: Color, press: () -> Unit) {
    Box(
        Modifier.size(44.dp).clickable(role = Role.Button, onClick = press).testTag(tag).semantics { contentDescription = words },
        contentAlignment = Alignment.Center,
    ) {
        Box(Modifier.size(32.dp).background(fill, CircleShape), contentAlignment = Alignment.Center) {
            Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(16.dp))
        }
    }
}

/**
 * A field that listens: cancel, the person's voice, and the check; in a message box ([sends]) Send too, which sends the
 * words once they are in.
 */
@Composable
internal fun PhoneListeningRow(dictation: PhoneDictation, sends: Boolean, modifier: Modifier = Modifier) {
    val palette = LocalPalette.current
    Row(
        modifier.fillMaxWidth().heightIn(min = 44.dp).testTag("dictation-row").semantics { contentDescription = PhoneMessages.`phoneDictationListening`() },
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        RowControl(PhoneIcons.close, PhoneMessages.`phoneDictationCancel`(), "dictation-cancel", palette.secondary, palette.line, dictation::cancel)
        PhoneDictationWave(dictation, Modifier.weight(1f))
        RowControl(PhoneIcons.check, PhoneMessages.`phoneDictationFinish`(), "dictation-finish",
            if (sends) palette.accent else palette.onAccent, if (sends) palette.accentDim else palette.accent) { dictation.finish() }
        if (sends) RowControl(PhoneIcons.send, PhoneMessages.`phoneCommonSend`(), "dictation-send", palette.onAccent, palette.accent) { dictation.finish(sending = true) }
    }
}

/** The person's voice as a call draws it; with the phone's animations off nothing moves. */
@Composable
private fun PhoneDictationWave(dictation: PhoneDictation, modifier: Modifier = Modifier) {
    val color = LocalPalette.current.accent
    val drawn = remember { PhoneDrawnLevel() }
    val still = remember { !ValueAnimator.areAnimatorsEnabled() }
    val clock = callFrames { drawn.step(dictation.level) }
    Canvas(modifier.height(24.dp).testTag("dictation-level").semantics { contentDescription = PhoneMessages.`phoneDictationListening`() }) {
        voiceBars(color, clock().toDouble(), if (still) 0.0 else drawn.level)
    }
}

/** Where a card's listening field keeps its room on each side, from the top of the card's own box, in pixels. */
@Stable
internal class PhoneSpokenTops {
    /** The card's box, which the row stands in. */
    var box: LayoutCoordinates? = null
    private val tops = mutableStateMapOf<Boolean, Float>()
    fun top(back: Boolean): Float? = tops[back]
    /** A note's field is narrower than the card's, so its row takes the field's own left and width. */
    var note: IntRect? by mutableStateOf(null)
        private set

    /** Keeps the listening field's room in the card. */
    @Composable
    fun Blank(back: Boolean, ofNote: Boolean) {
        Box(Modifier.fillMaxWidth().height(48.dp).onGloballyPositioned { at ->
            box?.takeIf { it.isAttached && at.isAttached }?.let {
                val corner = it.localPositionOf(at, Offset.Zero)
                tops[back] = corner.y
                if (ofNote) note = IntRect(corner.x.toInt(), 0, corner.x.toInt() + at.size.width, 0)
            }
        })
        DisposableEffect(back, ofNote) { onDispose { tops.remove(back); if (ofNote) note = null } }
    }
}

/**
 * The listening row of a card's reply or note. It stands over the card, outside what scrolls and turns: in its field's
 * place while that shows, and at the card's [foot] or under its [bar] once the field has scrolled past, both in pixels
 * from the top of the card's box. The place is read as the row is placed, so a scroll moves the row alone.
 */
@Composable
internal fun PhoneCardListening(dictation: PhoneDictation, tops: PhoneSpokenTops, back: Boolean, bar: Float, foot: Float) {
    val palette = LocalPalette.current
    val shape = RoundedCornerShape(24.dp)
    Box(
        Modifier.fillMaxWidth().offset { IntOffset(0, maxOf(bar, minOf(tops.top(back) ?: foot, foot - 48.dp.toPx())).toInt()) }
            .layout { measurable, room ->
                val sides = tops.note?.takeIf { !back }
                val margin = PhoneTheme.space3.roundToPx()
                val wide = sides?.width ?: (room.maxWidth - 2 * margin)
                val row = measurable.measure(Constraints.fixed(wide, 48.dp.roundToPx()))
                layout(room.maxWidth, row.height) { row.place(sides?.left ?: margin, 0) }
            }.background(palette.panel, shape)
            .border(1.dp, palette.accent.copy(alpha = 0.5f), shape)
            // A tap between its controls reaches no choice behind it.
            .pointerInput(Unit) { detectTapGestures { } }
            .padding(horizontal = 2.dp),
        contentAlignment = Alignment.Center,
    ) { PhoneListeningRow(dictation, sends = false) }
}

/** What a card's field draws for its microphone, in the field's own shape. */
internal class PhoneFieldSpeech(
    val caret: PhoneSpokenCaret,
    val listens: Boolean,
    /** Spoken words are still on their way. */
    val waits: Boolean,
    val blank: @Composable () -> Unit,
    /** The button, where the microphone is offered; the field steps it aside for its keyboard. */
    val microphone: (@Composable (Modifier) -> Unit)?,
    val lines: @Composable () -> Unit,
)

/**
 * What stands under a field about its speech: why the microphone did not open or stopped, what the computer could not
 * write with what to do about it, or that words are still on their way.
 */
@Composable
internal fun PhoneDictationLines(session: PhoneSession, field: PhoneSpokenField, modifier: Modifier = Modifier) {
    val dictation = session.dictation
    val shown by dictation.shown.collectAsState()
    val computer = session.mac.collectAsState().value.name
    val context = LocalContext.current
    val refusal = shown.refusal(field)
    val notice = shown.notices[field]
    val actions = modifier.fillMaxWidth()
    if (refusal != null) Row(actions, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
        Line(words(refusal, computer), "dictation-problem", Modifier.weight(1f))
        PhoneButton(PhoneMessages.`phoneCommonTryAgain`(), tag = "dictation-again") { dictation.tryAgain(field) }
        PhoneButton(PhoneMessages.`phoneDictationLeaveOut`(), tag = "dictation-leave-out") { dictation.leaveOut(field) }
    } else if (notice != null) Row(actions, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
        Line(
            when (notice) {
                PhoneDictation.Notice.MicrophoneOff -> PhoneMessages.`phoneCallMicrophoneOff`()
                PhoneDictation.Notice.NotOpened -> PhoneMessages.`phoneDictationNotOpened`()
                PhoneDictation.Notice.Limit -> PhoneMessages.`shellVoiceLimitReached`(`minutes` = "${PhoneRecordingPieces.LIMIT_MINUTES}")
            },
            "dictation-notice", Modifier.weight(1f),
        )
        // Once refused, Android may not ask again, so the app's own page in Settings is the way back.
        if (notice == PhoneDictation.Notice.MicrophoneOff) PhoneButton(PhoneMessages.`phoneCallOpenSettings`(), tag = "dictation-settings") {
            context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)))
        }
        Box(
            Modifier.size(44.dp).clickable(role = Role.Button) { dictation.dismiss(field) }.testTag("dictation-dismiss")
                .semantics { contentDescription = PhoneMessages.`phoneNoticeDismiss`() },
            contentAlignment = Alignment.Center,
        ) { Icon(PhoneIcons.close, contentDescription = null, tint = LocalPalette.current.muted, modifier = Modifier.size(20.dp)) }
    } else if (shown.waits(field)) {
        val off by session.changesOff.collectAsState()
        val reach by session.reach.collectAsState()
        val fraction = shown.view.fraction
        when {
            off != null || reach != PhoneReach.InReach -> PhoneMessages.`phoneDictationWaiting`(`computer` = computer)
            fraction != null -> PhoneMessages.`phoneDictationDownloading`(`computer` = computer, `percent` = "${(fraction * 100).toInt()}")
            shown.listening == field -> null
            else -> PhoneMessages.`phoneDictationWriting`()
        }?.let { Line(it, "dictation-progress", actions) }
    }
}

@Composable
private fun Line(words: String, tag: String, modifier: Modifier) =
    Text(words, style = PhoneFonts.caption, color = LocalPalette.current.secondary, modifier = modifier.testTag(tag))

private fun words(refusal: PhoneDictationAnswer.Failure, computer: String): String = when (refusal) {
    PhoneDictationAnswer.Failure.GraphicsMemory -> PhoneMessages.`phoneDictationGraphicsMemory`(`computer` = computer)
    PhoneDictationAnswer.Failure.GraphicsUnsupported -> PhoneMessages.`phoneDictationGraphicsUnsupported`(`computer` = computer)
    PhoneDictationAnswer.Failure.Off -> PhoneMessages.`phoneDictationOff`(`computer` = computer)
    PhoneDictationAnswer.Failure.Unable -> PhoneMessages.`phoneDictationUnable`(`computer` = computer)
    PhoneDictationAnswer.Failure.Download -> PhoneMessages.`phoneDictationDownloadFailed`(`computer` = computer)
    PhoneDictationAnswer.Failure.Failed -> PhoneMessages.`phoneDictationFailed`(`computer` = computer)
}

/** Holds a field open for spoken words while its view keeps the text. */
@Composable
internal fun TakesSpeech(dictation: PhoneDictation, field: PhoneSpokenField, read: () -> String, write: (String) -> Unit, send: () -> Unit = {}) {
    val reads by rememberUpdatedState(read)
    val writes by rememberUpdatedState(write)
    val goes by rememberUpdatedState(send)
    DisposableEffect(dictation, field) {
        val place = PhoneDictation.Place(read = { reads() }, write = { writes(it) }, send = { goes() })
        dictation.opens(field, place)
        onDispose { dictation.closes(field, place) }
    }
}

/** Takes a text that gained spoken words, touching only the part that differs, so a cursor elsewhere stays with its words. */
internal fun TextFieldState.takeSpoken(words: String) = edit {
    val old = asCharSequence().toString()
    val start = old.commonPrefixWith(words).length
    val end = old.drop(start).commonSuffixWith(words.drop(start)).length
    replace(start, old.length - end, words.substring(start, words.length - end))
    if (old.isEmpty()) selection = TextRange(words.length)
}
