package com.getinfinitary.app

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.getinfinitary.kit.PhoneCardRequest
import com.getinfinitary.kit.PhoneChangeAnswer
import com.getinfinitary.kit.PhoneChangedFile
import com.getinfinitary.kit.PhoneLineCounts
import com.getinfinitary.kit.PhoneMessages
import com.getinfinitary.kit.PhoneSession
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive

/** What the reader shows of a change: its files once read, or why they could not be. */
internal sealed interface ChangeState {
    data object Reading : ChangeState
    data object Failed : ChangeState
    data class Answered(val answer: PhoneChangeAnswer) : ChangeState
}

/**
 * A card's change (docs/android/changes-lines.md), the iPhone's `CardChangeView`: its files, then one file's added
 * and deleted lines, in the proof log's sheet. Back goes from a file's lines to the files, and from the files to the card.
 * It stays on the version it opened while the card moves on, and offers the newer one.
 */
@Composable
internal fun CardChangeSheet(cardId: String, session: PhoneSession, onClose: () -> Unit) {
    var state by remember { mutableStateOf<ChangeState>(ChangeState.Reading) }
    // The version being read and the file opened in it, by its place, so the app made again shows the same lines.
    var version by rememberSaveable { mutableStateOf<String?>(null) }
    var opened by rememberSaveable { mutableStateOf<Int?>(null) }
    var attempt by remember { mutableIntStateOf(0) }
    val cards by session.cards.collectAsState()
    val past by session.pastCards.collectAsState()
    val face = (cards.firstOrNull { it.id == cardId } ?: past.firstOrNull { it.id == cardId })?.faceId

    suspend fun read(of: String?): PhoneChangeAnswer? = try {
        val answer = session.ask(PhoneCardRequest.`changeFiles`, listOf(JsonPrimitive(cardId), of?.let(::JsonPrimitive) ?: JsonNull))
        withContext(Dispatchers.Default) { PhoneChangeAnswer.of(answer) }
    } catch (error: CancellationException) {
        throw error
    } catch (_: Exception) {
        null
    }
    LaunchedEffect(attempt) {
        state = ChangeState.Reading
        val answer = read(version)
        if (answer is PhoneChangeAnswer.Ready) version = answer.version
        state = answer?.let { ChangeState.Answered(it) } ?: ChangeState.Failed
    }
    // The card changed: asks only whether it has a newer version than the one being read.
    LaunchedEffect(face) {
        if ((state as? ChangeState.Answered)?.answer !is PhoneChangeAnswer.Ready) return@LaunchedEffect
        (read(version) as? PhoneChangeAnswer.Ready)?.let { state = ChangeState.Answered(it) }
    }
    PhoneSheet(frosted = false, onClose = onClose, tall = true) {
        val files = (state as? ChangeState.Answered)?.answer as? PhoneChangeAnswer.Ready
        val file = files?.all?.firstOrNull { it.id == opened }
        // Kept while a file's lines show, so Back finds the list where it was left.
        val place = rememberLazyListState()
        var generatedOpen by rememberSaveable { mutableStateOf(false) }
        BackHandler(enabled = file != null) { opened = null }
        CardChangeReader(
            state, file, place, generatedOpen, onGenerated = { generatedOpen = !generatedOpen }, onOpen = { opened = it?.id },
            onRetry = { attempt += 1 }, onNewer = { opened = null; version = it; attempt += 1 }, onClose = onClose,
        ) { shown ->
            ChangeLines(cardId, ChangeOpening(files?.version.orEmpty(), shown), session)
        }
    }
}

/** The reader's face: its head, the files or one file's lines, and how much there is in a bar of its own. */
@Composable
internal fun CardChangeReader(
    state: ChangeState, file: PhoneChangedFile?, place: LazyListState, generatedOpen: Boolean,
    onGenerated: () -> Unit, onOpen: (PhoneChangedFile?) -> Unit, onRetry: () -> Unit, onNewer: (String) -> Unit, onClose: () -> Unit,
    lines: @Composable (PhoneChangedFile) -> Unit,
) {
    val palette = LocalPalette.current
    val answer = (state as? ChangeState.Answered)?.answer
    val files = answer as? PhoneChangeAnswer.Ready
    Column(Modifier.fillMaxSize().testTag("card-change")) {
        ViewerHead(file?.name ?: PhoneMessages.`settleChangedFiles`(), onClose, doneTag = "close-change")
        if (file != null) BackToFiles { onOpen(null) }
        files?.newer?.let { NewerChange { onNewer(it) } }
        HorizontalDivider(thickness = 1.dp, color = palette.line)
        Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
            when {
                file != null -> lines(file)
                files != null && files.all.isEmpty() -> Standing(PhoneMessages.`uiChangeReaderNone`(), null)
                files != null -> Files(files, place, generatedOpen, onGenerated, onOpen)
                answer is PhoneChangeAnswer.Unavailable -> Standing(
                    answer.computer?.let { PhoneMessages.`uiChangeReaderOutOfReach`(computer = it) } ?: PhoneMessages.`uiChangeReaderUnreadable`(), onRetry,
                )
                state is ChangeState.Failed -> Standing(PhoneMessages.`uiChangeReaderUnreachable`(), onRetry)
                else -> ChangeReadingNow()
            }
        }
        if (file?.hasLines == true) SizeBar(null, PhoneLineCounts(listOf(file)))
        else if (file == null && files != null && files.all.isNotEmpty()) SizeBar(PhoneMessages.`uiChangeReaderFiles`(count = files.all.size), PhoneLineCounts(files.all))
    }
}

@Composable
private fun BackToFiles(onBack: () -> Unit) {
    val palette = LocalPalette.current
    Row(
        Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onBack).heightIn(min = 48.dp).padding(horizontal = PhoneTheme.space4).testTag("change-back"),
        horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2), verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(PhoneIcons.backChevron, contentDescription = null, tint = palette.accent, modifier = Modifier.size(18.dp))
        Text(PhoneMessages.`uiChangeReaderAllFiles`(), style = PhoneFonts.callout, color = palette.accent)
    }
}

@Composable
private fun NewerChange(onRead: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = PhoneTheme.space4, vertical = PhoneTheme.space2),
        horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space3), verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(PhoneMessages.`uiChangeReaderNewer`(), style = PhoneFonts.callout, color = LocalPalette.current.text, modifier = Modifier.weight(1f))
        PhoneButton(PhoneMessages.`uiChangeReaderReadNewer`(), tag = "change-read-newer", onClick = onRead)
    }
}

@Composable
private fun Standing(words: String, onRetry: (() -> Unit)?) {
    Column(
        Modifier.padding(PhoneTheme.space4), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(PhoneTheme.space3),
    ) {
        Text(words, style = PhoneFonts.callout, color = LocalPalette.current.secondary, textAlign = TextAlign.Center, modifier = Modifier.testTag("change-standing"))
        if (onRetry != null) PhoneButton(PhoneMessages.`uiChangeReaderTryAgain`(), tag = "change-try-again", onClick = onRetry)
    }
}

@Composable
private fun ChangeReadingNow() {
    val palette = LocalPalette.current
    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
        CircularProgressIndicator(color = palette.accent, modifier = Modifier.size(24.dp), strokeWidth = 2.dp)
        Text(PhoneMessages.`uiChangeReaderReading`(), style = PhoneFonts.callout, color = palette.secondary)
    }
}

@Composable
private fun Files(files: PhoneChangeAnswer.Ready, place: LazyListState, generatedOpen: Boolean, onGenerated: () -> Unit, onOpen: (PhoneChangedFile) -> Unit) {
    val palette = LocalPalette.current
    LazyColumn(Modifier.fillMaxSize().testTag("change-files"), state = place) {
        items(files.written, key = { it.id }) { FileRow(it, onOpen) }
        if (files.generated.isNotEmpty()) item(key = "generated") {
            val standing = if (generatedOpen) PhoneMessages.`phoneTasksGroupExpanded`() else PhoneMessages.`phoneTasksGroupCollapsed`()
            ChangeRow(Modifier.semantics { stateDescription = standing }.testTag("change-generated"), PhoneLineCounts(files.generated), onGenerated) {
                Row(horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2), verticalAlignment = Alignment.CenterVertically) {
                    Icon(if (generatedOpen) PhoneIcons.chevronDown else PhoneIcons.rowChevron, contentDescription = null, tint = palette.muted, modifier = Modifier.size(16.dp))
                    Text(PhoneMessages.`uiChangeReaderGenerated`(count = files.generated.size), style = PhoneFonts.body.copy(fontSize = PhoneFonts.subheadline.fontSize, lineHeight = PhoneFonts.subheadline.lineHeight), color = palette.secondary)
                }
            }
        }
        if (generatedOpen) items(files.generated, key = { it.id }) { FileRow(it, onOpen) }
    }
}

@Composable
private fun FileRow(file: PhoneChangedFile, onOpen: (PhoneChangedFile) -> Unit) {
    val palette = LocalPalette.current
    ChangeRow(Modifier.testTag("change-file-${file.id}"), PhoneLineCounts(listOf(file)).takeIf { file.hasLines }, { onOpen(file) }) {
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                buildAnnotatedString { withStyle(SpanStyle(color = palette.muted)) { append(file.folder) }; append(file.name) },
                style = PhoneFonts.mono.ownDirectionFromLeading(), color = palette.text,
            )
            for (words in file.words) Text(words, style = PhoneFonts.caption, color = palette.muted)
        }
    }
}

/**
 * One row of the list, the whole of it its touch area: what it names, then its counts at its end, or under it once the
 * text is too large for both.
 */
@Composable
private fun ChangeRow(modifier: Modifier, counts: PhoneLineCounts?, onPress: () -> Unit, name: @Composable () -> Unit) {
    val palette = LocalPalette.current
    val row = Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onPress).then(modifier).heightIn(min = 48.dp).padding(horizontal = PhoneTheme.space4, vertical = 10.dp)
    Column {
        if (LocalDensity.current.fontScale >= LARGE_TEXT) Column(row, verticalArrangement = Arrangement.spacedBy(2.dp)) {
            name()
            counts?.let { ChangeCounts(it) }
        } else Row(row, horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space3), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f)) { name() }
            counts?.let { ChangeCounts(it) }
        }
        HorizontalDivider(Modifier.padding(start = PhoneTheme.space4), thickness = 1.dp, color = palette.line)
    }
}

@Composable
private fun ChangeCounts(counts: PhoneLineCounts) {
    val palette = LocalPalette.current
    val style: TextStyle = PhoneFonts.micro.ownDirection()
    Row(Modifier.clearAndSetSemantics { contentDescription = counts.spoken }, horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space2)) {
        Text(counts.addedShown, style = style, color = palette.ok)
        Text(counts.deletedShown, style = style, color = palette.danger)
    }
}

/**
 * The log reader's bar: how much there is, under what it counts, so it never covers a line. The counts take a line of
 * their own once the text is too large for both.
 */
@Composable
private fun SizeBar(words: String?, counts: PhoneLineCounts) {
    val palette = LocalPalette.current
    HorizontalDivider(thickness = 1.dp, color = palette.line)
    FlowRow(
        Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}.padding(horizontal = PhoneTheme.space4, vertical = PhoneTheme.space2).testTag("change-size"),
        horizontalArrangement = Arrangement.spacedBy(PhoneTheme.space3, Alignment.CenterHorizontally),
    ) {
        words?.let { Text(it, style = PhoneFonts.micro, color = palette.secondary) }
        ChangeCounts(counts)
    }
}

/** One file's lines, drawn by the app's own page once the file it shows is the one asked for. */
@Composable
private fun ChangeLines(cardId: String, opening: ChangeOpening, session: PhoneSession) {
    val dark = LocalDark.current
    val colorTheme = LocalColorTheme.current
    var drawn by remember { mutableStateOf<ChangeOpening?>(null) }
    Box(Modifier.fillMaxSize().background(LocalPalette.current.panel), contentAlignment = Alignment.Center) {
        if (!CardBody.supported) return@Box Standing(PhoneMessages.`uiChangeReaderUnreadable`(), null)
        key(dark, colorTheme, WebRenderer.generation) {
            AndroidView(
                modifier = Modifier.fillMaxSize().alpha(if (drawn == opening) 1f else 0f).testTag("change-lines"),
                factory = { ChangeLinesView(it, cardId, session, dark, colorTheme) { drawn = it } },
                update = { it.open(opening) },
                onRelease = { it.close() },
            )
        }
        if (drawn != opening) ChangeReadingNow()
    }
}

/** The font scale from which a row puts its counts under its name, where the iPhone's accessibility sizes begin. */
private const val LARGE_TEXT = 1.5f
