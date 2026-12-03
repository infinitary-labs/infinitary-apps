package com.getinfinitary.android.ui

import android.view.ViewGroup
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.getinfinitary.android.R
import com.getinfinitary.android.net.PhoneError
import com.getinfinitary.android.net.PhonePhoto
import com.getinfinitary.android.net.Reach
import com.getinfinitary.android.net.addHeld
import com.getinfinitary.android.net.carryOf
import com.getinfinitary.android.net.heldValue
import com.getinfinitary.android.net.holds
import com.getinfinitary.android.net.noteId
import com.getinfinitary.android.net.queuing
import com.getinfinitary.android.net.replyFits
import com.getinfinitary.android.net.sameNote
import com.getinfinitary.android.net.takesReplies
import com.getinfinitary.android.net.withComment
import com.getinfinitary.android.net.cardWorking
import com.getinfinitary.android.net.hasBack
import com.getinfinitary.android.net.offerOf
import com.getinfinitary.android.net.threadState
import com.getinfinitary.android.net.updatedBehind
import com.getinfinitary.android.net.Session
import com.getinfinitary.android.net.objects
import com.getinfinitary.android.net.pageOf
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

/** Home: the cards waiting on the captain, one at a time, a swipe to the next, and the message box under them. */
@Composable
fun HomeScreen(session: Session, openCard: String? = null, focusMessage: Boolean = false, onFocused: () -> Unit = {}, onOpened: () -> Unit = {}) {
    val palette = LocalPalette.current
    val stack = session.stack
    Column(Modifier.fillMaxSize()) {
        Box(Modifier.weight(1f).fillMaxWidth()) {
            if (stack.isEmpty()) {
                Column(Modifier.align(Alignment.Center).padding(DesignTokens.space5), horizontalAlignment = Alignment.CenterHorizontally) {
                    Tesseract(Modifier.size(112.dp))
                    Spacer(Modifier.height(DesignTokens.space4))
                    Text(words(R.string.phoneShortcutNothingWaiting, "computer" to session.computerName), style = Type.body,
                        color = palette.secondary, textAlign = TextAlign.Center)
                }
            } else {
                val pager = rememberPagerState { stack.size }
                // A notification's tap names a card: Home shows it, or just Home when it has since left the stack.
                LaunchedEffect(openCard, stack.map { it.optString("id") }) {
                    val page = openCard?.let { pageOf(stack, it) } ?: return@LaunchedEffect
                    pager.scrollToPage(page); onOpened()
                }
                Column {
                    HorizontalPager(pager, Modifier.weight(1f), contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = DesignTokens.space4),
                        pageSpacing = DesignTokens.space3, key = { stack.getOrNull(it)?.optString("id") ?: it }) { index ->
                        stack.getOrNull(index)?.let { CardPage(session, it) }
                    }
                    if (stack.size > 1) {
                        Text(words(R.string.phoneCardsPagerPosition, "position" to (pager.currentPage + 1).toString(), "total" to stack.size.toString()),
                            style = Type.data, color = palette.muted, modifier = Modifier.align(Alignment.CenterHorizontally).padding(top = DesignTokens.space2))
                    }
                }
            }
        }
        MessageBox(session, focusMessage, onFocused)
    }
    // Once the computer's cards are read, a card that is not on the stack is not coming: the tap ends at Home.
    LaunchedEffect(openCard, session.cardsRead, stack.isEmpty()) {
        if (openCard != null && session.cardsRead && pageOf(stack, openCard) == null) onOpened()
    }
}

/** One card: its title, its body drawn by the card runtime, its choices in a row and a reply field under them. */
@Composable
private fun CardPage(session: Session, card: JSONObject) {
    val palette = LocalPalette.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val dark = LocalDark.current
    var height by remember { mutableIntStateOf(48) }
    var notice by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var reply by remember { mutableStateOf("") }
    // What else waits in the field: pictures and queued notes, kept with the card's draft while it pages (`PhoneCardPane`).
    var photos by remember { mutableStateOf<List<PhonePhoto>>(emptyList()) }
    var notes by remember { mutableStateOf<List<JSONObject>>(emptyList()) }
    var pointAt by remember { mutableStateOf(false) }
    var pick by remember { mutableStateOf<NotePick?>(null) }
    var noteFailures by remember { mutableStateOf<Map<String, String>>(emptyMap()) }
    val web = remember(card.optString("id"), card.optString("body")) {
        CardWebView(context, session, card).apply { onHeight = { height = it } }
    }
    DisposableEffect(web) { onDispose { web.close() } }
    val colors = LocalColorTheme.current
    LaunchedEffect(web) { web.load(if (dark) "dark" else "light", colors) }
    LaunchedEffect(dark, colors) { web.theme(if (dark) "dark" else "light", colors) }

    // The thread: read once while the card is shown, again each time the computer comes back in reach, and followed by its pushes.
    val id = card.optString("id")
    val side = session.side(id)
    val thread = session.threads[id]
    val messages = thread ?: emptyList()
    val offer = offerOf(card)
    val showsBack = side.turned && hasBack(messages)
    val working = cardWorking(card, session.firstmateBusy, session.tasks)
    val bodyScroll = rememberScrollState()
    val threadScroll = rememberScrollState()
    LaunchedEffect(id, session.reach) { if (session.reach == com.getinfinitary.android.net.Reach.Live) runCatching { session.readThread(id) } }
    // A reply that lands while the face shows lights the latest line and never turns the card.
    LaunchedEffect(thread?.size, showsBack) { if (thread != null) side.heard(thread.size, showsBack) }

    val takesNotes = takesReplies(card) && session.home.cardNotes
    val carry = carryOf(photos.size, notes.size, session.home.choiceAttachments)
    // The body lights what Point at, the queue and the open note say, and tells the card what the person picked.
    SideEffect {
        web.annotates = takesNotes
        web.onAnnotate = { note, _, _ ->
            if (takesNotes && !busy && pick?.comment.isNullOrEmpty()) {
                if (showsBack) side.turn(false, messages.size, offer)
                pointAt = false
                pick = NotePick(note, note.optString("comment"), notes.any { sameNote(it, note) })
            }
        }
        web.onPointExit = { pointAt = false }
    }
    LaunchedEffect(web.drawn, takesNotes, pointAt, notes, pick?.note) {
        if (takesNotes) web.annotate(pointAt && pick == null, notes, pick?.note) else web.annotate(false, emptyList(), null)
    }

    fun failed(error: Throwable) {
        notice = (error as? PhoneError)?.let { it.detail ?: context.getString(it.words) } ?: context.getString(R.string.phoneCardWebNoAnswer)
    }

    fun choose(action: JSONObject) {
        val kind = action.optJSONObject("effect")?.optString("kind")
        // A choice that opens something on the computer, such as its settings, is done there.
        if (kind == "open" || kind == "host") { notice = context.getString(R.string.phoneCardsDoThisOn).fill("computer" to session.computerName); return }
        scope.launch {
            busy = true; notice = null
            runCatching {
                val reading = web.collect()
                if (action.optBoolean("default") && reading.opt("answered") != reading.opt("of")) {
                    throw PhoneError(R.string.phoneCardsAnswerRequiredFirst)
                }
                val answers = answersWith(reading, reply)
                // A computer that takes the field's pictures and notes gets them in the same press; an older one waits (`carry.holds`).
                val held = if (carry.holds) emptyList<JSONObject>() to emptyList() else photos.map { it.wire() } to notes
                session.change("inf:cards:act", JSONArray().put(card.optString("id")).put(action.optString("id")).put("chrome")
                    .put(heldValue(answers, held.first, held.second)).put(web.submission(reading)))
                reply = ""
                if (!carry.holds) { photos = emptyList(); notes = emptyList() }
            }.onFailure(::failed)
            busy = false
        }
    }

    /** A live note's one button, Got it or Done: the computer decides whether it reads the note or closes its task. */
    fun pressNote() {
        val words = reply
        scope.launch {
            busy = true; notice = null
            runCatching {
                val reading = web.collect()
                val args = JSONArray().put(card.optString("id")).put(web.submission(reading))
                val held = if (carry.holds) emptyList<JSONObject>() to emptyList() else photos.map { it.wire() } to notes
                if (words.isNotBlank() || held.first.isNotEmpty() || held.second.isNotEmpty()) {
                    val written = if (words.isBlank()) JSONArray() else JSONArray().put(JSONObject().put("name", ANYTHING_ELSE).put("values", JSONArray())
                        .put("changed", true).put("written", words))
                    args.put(heldValue(written, held.first, held.second))
                }
                session.change("inf:cards:note-done", args)
                reply = ""
                if (!carry.holds) { photos = emptyList(); notes = emptyList() }
            }.onFailure(::failed)
            busy = false
        }
    }

    fun sendReply() {
        val text = reply
        val sending = photos.map { it.wire() } to notes
        scope.launch {
            busy = true; notice = null
            runCatching {
                val reading = web.collect()
                // Every queued note goes with the words and pictures as one reply; a refusal leaves them all in the field.
                session.change("inf:cards:reply", JSONArray().put(card.optString("id"))
                    .put(addHeld(JSONObject().put("text", text).put("answers", reading.optJSONArray("answers") ?: JSONArray()), sending.first, sending.second))
                    .put(web.submission(reading)))
                reply = ""; photos = emptyList(); notes = emptyList(); pointAt = false
            }.onFailure(::failed)
            busy = false
        }
    }

    Panel(Modifier.fillMaxSize().padding(vertical = DesignTokens.space2)) {
        if (showsBack) {
            ThreadHead(card.optString("title"), messages.size, updatedBehind(true, side.faceOffer, offer)) { side.turn(false, messages.size, offer) }
            ThreadMessages(messages, working, threadScroll, Modifier.weight(1f))
        }
        // The body stays drawn on the hidden face, so turning back to it rebuilds nothing.
        Column(if (showsBack) Modifier.height(0.dp).clipToBounds() else Modifier.weight(1f).verticalScroll(bodyScroll).padding(DesignTokens.space4)) {
            card.optString("meta").takeIf { it.isNotEmpty() }?.let { Micro(it) }
            Spacer(Modifier.height(DesignTokens.space2))
            Text(card.optString("title"), style = Type.title, color = palette.text)
            card.optJSONObject("changes")?.let { changes ->
                Text(revisedLine(context, changes), style = Type.caption, color = palette.secondary, modifier = Modifier.testTag("card-revised"))
            }
            Spacer(Modifier.height(DesignTokens.space3))
            val heightDp = with(LocalDensity.current) { height.dp }
            AndroidView({ web.apply { layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT) } },
                Modifier.fillMaxWidth().height(heightDp))
        }
        if (!showsBack && messages.isNotEmpty()) {
            LatestLine(messages, threadState(messages, side.readCount, working)) { side.turn(true, messages.size, offer) }
        }
        Column(Modifier.padding(horizontal = DesignTokens.space4).padding(bottom = DesignTokens.space4)) {
            notice?.let { Callout(it) }
            pick?.let { open ->
                NoteEditor(open, { words -> pick = open.copy(comment = words) }, { pick = null }) {
                    val written = withComment(open.note, open.comment)
                    notes = queuing(written, notes)
                    noteFailures = noteFailures - noteId(open.note)
                    pick = null
                    web.annotate(pointAt, notes, null, clearsSelection = written.has("span"))
                }
                Spacer(Modifier.height(DesignTokens.space2))
            }
            if (notes.isNotEmpty()) {
                QueuedNotes(notes, !busy && pick == null, noteFailures, onEdit = { note ->
                    scope.launch {
                        if (showsBack) side.turn(false, messages.size, offer)
                        when (web.reveal(note)) {
                            is CardWebView.Reveal.Shown -> { noteFailures = noteFailures - noteId(note); pick = NotePick(note, note.optString("comment"), true) }
                            CardWebView.Reveal.Missing -> noteFailures = noteFailures + (noteId(note) to context.getString(R.string.cardNoteStale))
                            CardWebView.Reveal.Unavailable -> noteFailures = noteFailures + (noteId(note) to context.getString(R.string.cardNoteUnavailable))
                        }
                    }
                }, onRemove = { note -> notes = notes.filterNot { sameNote(it, note) }; noteFailures = noteFailures - noteId(note) })
            }
            if (photos.isNotEmpty()) PhotoStrip(photos, !busy) { gone -> photos = photos.filterNot { it.id == gone.id } }
            CarryLine(carry)
            val actions = card.optJSONArray("actions")?.objects() ?: emptyList()
            if (actions.isNotEmpty()) {
                FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(DesignTokens.space2, Alignment.End),
                    verticalArrangement = Arrangement.spacedBy(DesignTokens.space2)) {
                    // The default goes last, at the trailing edge, as on the Mac.
                    for (action in actions.sortedBy { it.optBoolean("default") }) {
                        val kind = when {
                            action.optBoolean("default") -> Choice.Primary
                            action.optBoolean("danger") || action.optString("variant") == "danger" -> Choice.Danger
                            else -> Choice.Secondary
                        }
                        ChoiceButton(action.optString("label").ifEmpty { action.optString("id") }, kind, enabled = !busy && session.canChange && !carry.holds) { choose(action) }
                    }
                }
                Spacer(Modifier.height(DesignTokens.space3))
            } else {
                // The iPhone's rule: a live note without choices carries its own button, which the computer words.
                card.optJSONObject("noteDone")?.optString("label")?.takeIf { it.isNotEmpty() }?.let { label ->
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                        ChoiceButton(label, Choice.Primary, enabled = !busy && session.canChange && !carry.holds) { pressNote() }
                    }
                    Spacer(Modifier.height(DesignTokens.space3))
                }
            }
            val canTake = takesReplies(card)
            Capsule(reply, { reply = it }, stringResource(R.string.cardThreadReplyField), stringResource(R.string.phoneCardsSendReply),
                enabled = !busy && session.canChange, canSend = replyFits(reply, photos.size, notes.size),
                leading = if (!canTake) null else ({
                    Row {
                        PhotoButton(PhonePhoto.MAX_PHOTOS - photos.size, !busy, { photos = (photos + it).take(PhonePhoto.MAX_PHOTOS) }) { notice = it }
                        if (takesNotes) PointButton(pointAt, !busy && pick == null) { pointAt = !pointAt }
                    }
                })) { sendReply() }
        }
    }
}

/** The Mac's input on a phone: a pill at one line and a 22 dp rounded rectangle as it grows, its send circle inside. */
@Composable
fun Capsule(
    text: String, onText: (String) -> Unit, placeholder: String, sendLabel: String, enabled: Boolean,
    canSend: Boolean = text.isNotBlank(), leading: (@Composable () -> Unit)? = null,
    focuser: androidx.compose.ui.focus.FocusRequester? = null, onSend: () -> Unit,
) {
    val palette = LocalPalette.current
    Row(verticalAlignment = Alignment.Bottom) {
        OutlinedTextField(text, onText, Modifier.weight(1f).then(if (focuser != null) Modifier.focusRequester(focuser) else Modifier), textStyle = Type.callout, maxLines = 6,
            placeholder = { Text(placeholder, style = Type.callout) }, shape = RoundedCornerShape(22.dp), colors = fieldColors(),
            leadingIcon = leading,
            trailingIcon = {
                FilledIconButton(onSend, Modifier.size(32.dp), enabled = enabled && canSend, shape = CircleShape,
                    colors = IconButtonDefaults.filledIconButtonColors(containerColor = palette.accent, contentColor = palette.onAccent,
                        disabledContainerColor = palette.raised, disabledContentColor = palette.muted)) {
                    Icon(Icons.arrowUp, sendLabel, Modifier.size(18.dp))
                }
            })
    }
}

/** The message box: words to the first mate, the way the Mac's composer sends them. */
@Composable
private fun MessageBox(session: Session, focus: Boolean = false, onFocused: () -> Unit = {}) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var text by remember { mutableStateOf("") }
    var sending by remember { mutableStateOf(false) }
    var notice by remember { mutableStateOf<String?>(null) }
    // The widget's message box only opens Home ready to type (docs/android.md, "The widget and the shortcuts").
    val focuser = remember { androidx.compose.ui.focus.FocusRequester() }
    LaunchedEffect(focus) { if (focus) { runCatching { focuser.requestFocus() }; onFocused() } }
    Column(Modifier.padding(horizontal = DesignTokens.space4, vertical = DesignTokens.space2)) {
        notice?.let { Callout(it) }
        Capsule(text, { text = it }, stringResource(R.string.phoneComposerPlaceholder), stringResource(R.string.phoneCommonSend), focuser = focuser,
            enabled = !sending && session.reach == com.getinfinitary.android.net.Reach.Live) {
            val words = text
            scope.launch {
                sending = true; notice = null
                runCatching { session.invoke("inf:converse", JSONArray().put(JSONObject().put("text", words))) }
                    .onSuccess { text = "" }
                    .onFailure { notice = (it as? PhoneError)?.let { error -> error.detail ?: context.getString(error.words) } ?: context.getString(R.string.phoneSessionChangeFailed) }
                sending = false
            }
        }
    }
}

/** What a choice carries: the card's answers, with the reply field's words as its Anything else answer when it holds any. */
fun answersWith(reading: JSONObject, reply: String): JSONArray {
    val answers = JSONArray(reading.optJSONArray("answers")?.objects()?.filter { it.optString("name") != ANYTHING_ELSE } ?: emptyList<JSONObject>())
    if (reply.isNotBlank()) answers.put(JSONObject().put("name", ANYTHING_ELSE).put("values", JSONArray()).put("changed", true).put("written", reply))
    return answers
}

private const val ANYTHING_ELSE = "anything_else"
