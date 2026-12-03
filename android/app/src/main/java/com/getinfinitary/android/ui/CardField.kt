package com.getinfinitary.android.ui

import android.content.Context
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import com.getinfinitary.android.R
import com.getinfinitary.android.net.Carry
import com.getinfinitary.android.net.FILES_FIRST
import com.getinfinitary.android.net.PhoneError
import com.getinfinitary.android.net.PhonePhoto
import com.getinfinitary.android.net.COMMENT_MAX_CHARS
import com.getinfinitary.android.net.noteId
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File

/** A part or words picked in the card's body, whose note is being written (`PhoneNotePick`). */
data class NotePick(val note: JSONObject, val comment: String, val queued: Boolean)

/** What a note points at, as a reader reads it (`noteLabel`, PhoneCardWords.generated.swift). */
fun noteLabel(context: Context, note: JSONObject): String =
    context.getString(R.string.cardNoteLabel).fill("kind" to note.optString("kind"), "excerpt" to note.optString("excerpt"))

/** The words a picture a person chose is read with, never more than a camera or library hands over. */
private const val MAX_READ_BYTES = 64 * 1024 * 1024

private fun readBounded(context: Context, uri: Uri): ByteArray {
    val stream = context.contentResolver.openInputStream(uri) ?: throw PhoneError(R.string.phoneComposerPhotoFailed)
    return stream.use { input ->
        val out = java.io.ByteArrayOutputStream()
        val buffer = ByteArray(64 * 1024)
        while (true) {
            val count = input.read(buffer)
            if (count < 0) break
            out.write(buffer, 0, count)
            if (out.size() > MAX_READ_BYTES) throw PhoneError(R.string.phoneComposerPhotoTooLarge)
        }
        out.toByteArray()
    }
}

/**
 * The photo control in the reply field: a menu of the library and the camera, each handing back pictures scaled and
 * turned upright as the iPhone's are. A refusal says why in the catalog's words and adds nothing.
 */
@Composable
fun PhotoButton(room: Int, enabled: Boolean, onPhotos: (List<PhonePhoto>) -> Unit, onProblem: (String) -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var open by remember { mutableStateOf(false) }
    var shot by remember { mutableStateOf<File?>(null) }

    fun add(sources: List<() -> ByteArray>) {
        scope.launch {
            val taken = mutableListOf<PhonePhoto>()
            for (source in sources.take(room)) {
                runCatching { withContext(Dispatchers.IO) { PhonePhoto.from(source()) } }
                    .onSuccess { taken += it }
                    .onFailure { onProblem((it as? PhoneError)?.let { error -> context.getString(error.words) } ?: context.getString(R.string.phoneCardsPhotoNotAdded)) }
            }
            if (taken.isNotEmpty()) onPhotos(taken)
        }
    }

    val library = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(PhonePhoto.MAX_PHOTOS)) { uris ->
        add(uris.map { uri -> { readBounded(context, uri) } })
    }
    val camera = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { taken ->
        val file = shot
        shot = null
        if (file != null) add(if (taken) listOf({ file.readBytes().also { file.delete() } }) else emptyList<() -> ByteArray>().also { file.delete() })
    }

    Box {
        IconButton({ open = true }, Modifier.size(40.dp).testTag("photo-button"), enabled = enabled && room > 0) {
            Icon(Icons.image, stringResource(R.string.phoneComposerPhotos), Modifier.size(20.dp), tint = LocalPalette.current.secondary)
        }
        DropdownMenu(open, { open = false }) {
            DropdownMenuItem({ Text(stringResource(R.string.phoneComposerPhotos), style = Type.callout) }, { open = false
                library.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
            }, Modifier.testTag("photo-library"))
            DropdownMenuItem({ Text(stringResource(R.string.phoneCardsTakePhoto), style = Type.callout) }, {
                open = false
                runCatching {
                    val dir = File(context.cacheDir, "photos").apply { mkdirs() }
                    val file = File.createTempFile("shot", ".jpg", dir)
                    shot = file
                    camera.launch(FileProvider.getUriForFile(context, "${context.packageName}.photos", file))
                }.onFailure {
                    shot?.delete(); shot = null
                    onProblem(context.getString(R.string.phoneCardsPhotoNotAdded))
                }
            }, Modifier.testTag("photo-camera"))
        }
    }
}

/** Point at: the Mac's outline pointer, lit while a tap on the body picks a whole part. */
@Composable
fun PointButton(on: Boolean, enabled: Boolean, onToggle: () -> Unit) {
    val palette = LocalPalette.current
    IconButton(onToggle, Modifier.size(40.dp).testTag("point-button"), enabled = enabled) {
        Box(Modifier.size(32.dp).clip(CircleShape).background(if (on) palette.accentDim else androidx.compose.ui.graphics.Color.Transparent), contentAlignment = Alignment.Center) {
            Icon(Icons.pointer, stringResource(R.string.cardNotePointAt), Modifier.size(20.dp), tint = if (on) palette.accent else palette.secondary)
        }
    }
}

/** The pictures waiting in the field, each with a way to take it out. */
@Composable
fun PhotoStrip(photos: List<PhonePhoto>, enabled: Boolean, onRemove: (PhonePhoto) -> Unit) {
    val palette = LocalPalette.current
    Row(Modifier.fillMaxWidth().padding(bottom = DesignTokens.space2).testTag("photo-strip"), horizontalArrangement = Arrangement.spacedBy(DesignTokens.space2)) {
        for (photo in photos) {
            Box(Modifier.size(56.dp)) {
                Image(photo.thumbnail.asImageBitmap(), null, Modifier.size(56.dp).clip(RoundedCornerShape(8.dp)), contentScale = ContentScale.Crop)
                IconButton({ onRemove(photo) }, Modifier.align(Alignment.TopEnd).size(24.dp).testTag("photo-remove"), enabled = enabled) {
                    Box(Modifier.size(18.dp).clip(CircleShape).background(palette.background), contentAlignment = Alignment.Center) {
                        Icon(Icons.close, stringResource(R.string.phoneCommonRemovePhoto), Modifier.size(12.dp), tint = palette.text)
                    }
                }
            }
        }
    }
}

/** What goes with whichever button is pressed, or why the buttons wait (`PhoneCarryLine`). */
@Composable
fun CarryLine(carry: Carry) {
    val palette = LocalPalette.current
    val context = LocalContext.current
    val line = when (carry) {
        Carry.Nothing -> return
        is Carry.Carries -> {
            val items = buildList {
                if (carry.photos > 0) add(context.plural(R.plurals.cardCarriedPictures, carry.photos))
                if (carry.notes > 0) add(context.plural(R.plurals.cardCarriedNotes, carry.notes))
            }
            context.resources.getQuantityString(R.plurals.cardCarriedWithChoice, carry.photos + carry.notes)
                .fill("items" to android.icu.text.ListFormatter.getInstance().format(items))
        }
        is Carry.Holds -> if (carry.notesFirst) context.getString(R.string.shellCardNotesFirst) else FILES_FIRST
    }
    Text(line, style = Type.caption, color = palette.secondary, modifier = Modifier.padding(bottom = DesignTokens.space2).testTag(if (carry.holdsLine) "carried-hold" else "carried-line"))
}

private val Carry.holdsLine: Boolean get() = this is Carry.Holds

/** One note, queued or sent: a bar, one line naming what it points at, then the comment (`PhoneNoteRow`). */
@Composable
fun NoteRow(note: JSONObject, queued: Boolean, commentLines: Int?, below: @Composable () -> Unit = {}) {
    val palette = LocalPalette.current
    val context = LocalContext.current
    Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min)) {
        Box(Modifier.width(2.dp).fillMaxHeight().background(if (queued) palette.accent else palette.lineStrong))
        Spacer(Modifier.width(DesignTokens.space3))
        Column(Modifier.weight(1f)) {
            Text(noteLabel(context, note), style = Type.caption, color = palette.secondary, maxLines = if (queued) 1 else Int.MAX_VALUE,
                overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
            Text(note.optString("comment").ifEmpty { context.getString(R.string.cardNoteEmpty) }, style = Type.caption, color = palette.text,
                maxLines = commentLines ?: Int.MAX_VALUE, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
            below()
        }
    }
}

/** The notes waiting for the reply: how many, then each with Edit and Remove. The field's send takes them all. */
@Composable
fun QueuedNotes(notes: List<JSONObject>, enabled: Boolean, failures: Map<String, String>, onEdit: (JSONObject) -> Unit, onRemove: (JSONObject) -> Unit) {
    val palette = LocalPalette.current
    val context = LocalContext.current
    Column(Modifier.fillMaxWidth().padding(bottom = DesignTokens.space2).testTag("queued-notes"), verticalArrangement = Arrangement.spacedBy(DesignTokens.space2)) {
        Text(context.plural(R.plurals.cardNoteQueued, notes.size), style = Type.data, color = palette.accent, modifier = Modifier.testTag("queued-notes-count"))
        for (note in notes) {
            NoteRow(note, queued = true, commentLines = 2) {
                failures[noteId(note)]?.let { Text(it, style = Type.caption, color = palette.warning) }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    for ((label, act) in listOf(R.string.cardNoteEdit to onEdit, R.string.cardNoteRemove to onRemove)) {
                        Text(stringResource(label), style = Type.caption, color = if (enabled) palette.accent else palette.muted,
                            modifier = Modifier.defaultMinSize(minHeight = 32.dp, minWidth = 48.dp).clickable(enabled = enabled) { act(note) }
                                .padding(start = DesignTokens.space4).testTag(if (act === onEdit) "queued-note-edit" else "queued-note-remove"))
                    }
                }
            }
        }
    }
}

/** The Mac's annotation popover on a phone: a raised panel at the card's foot with what is picked, a comment that may stay empty, Cancel and Queue. */
@Composable
fun NoteEditor(pick: NotePick, onComment: (String) -> Unit, onCancel: () -> Unit, onQueue: () -> Unit) {
    val palette = LocalPalette.current
    val shape = RoundedCornerShape(DesignTokens.cardRadius)
    Column(Modifier.fillMaxWidth().clip(shape).background(palette.raised).padding(DesignTokens.space3).testTag("note-editor"),
        verticalArrangement = Arrangement.spacedBy(DesignTokens.space2)) {
        Text("${stringResource(R.string.cardNoteAnnotate)} ${pick.note.optString("kind")}", style = Type.headline, color = palette.text)
        Row(Modifier.height(IntrinsicSize.Min)) {
            Box(Modifier.width(2.dp).fillMaxHeight().background(palette.line))
            Text(pick.note.optString("excerpt"), style = Type.caption, color = palette.secondary, maxLines = 2,
                overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis, modifier = Modifier.padding(start = DesignTokens.space2).testTag("note-excerpt"))
        }
        OutlinedTextField(pick.comment, { onComment(it.take(COMMENT_MAX_CHARS)) }, Modifier.fillMaxWidth().testTag("note-comment"), textStyle = Type.callout,
            maxLines = 4, placeholder = { Text(stringResource(R.string.cardNotePlaceholder), style = Type.callout) },
            label = { Text(stringResource(R.string.cardNoteCommentLabel), style = Type.caption) },
            shape = RoundedCornerShape(DesignTokens.controlRadius), colors = fieldColors())
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(DesignTokens.space2, Alignment.End)) {
            ChoiceButton(stringResource(R.string.cardNoteCancel), Choice.Secondary, modifier = Modifier.testTag("note-cancel")) { onCancel() }
            ChoiceButton(stringResource(R.string.cardNoteQueue), Choice.Primary, modifier = Modifier.testTag("note-queue")) { onQueue() }
        }
    }
}
