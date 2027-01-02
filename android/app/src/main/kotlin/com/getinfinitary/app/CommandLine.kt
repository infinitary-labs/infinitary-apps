package com.getinfinitary.app

import android.content.ClipData
import android.content.ClipboardManager
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.dp
import com.getinfinitary.kit.PhoneMessages
import kotlinx.coroutines.delay

/**
 * A line to run in a computer's terminal, the iPhone's `PhoneCommandLine`, drawn as a card's text to take out is: in a
 * box, wrapping beside a small Copy in its top corner, which reads Copied for a moment (`docs/card-authoring.md`, "Text
 * to take out").
 */
@Composable
internal fun CommandLine(command: String, tag: String, copyTag: String) {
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
            Text(command, style = PhoneFonts.mono.copy(textDirection = TextDirection.Ltr), color = palette.text, modifier = Modifier.testTag(tag))
        }
        Box(
            Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp).clip(shape).clickable(role = Role.Button) {
                context.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(ClipData.newPlainText(null, command))
                copied = true
            }.testTag(copyTag),
            contentAlignment = Alignment.Center,
        ) {
            Box(
                Modifier.padding(horizontal = PhoneTheme.space2).background(palette.raised, shape).border(1.dp, palette.line, shape)
                    .padding(horizontal = PhoneTheme.space2, vertical = 2.dp),
                contentAlignment = Alignment.Center,
            ) {
                // Room for the longer word, so the line beside it never wraps again as the word changes.
                for (word in listOf(PhoneMessages.`cardNoteCopy`(), PhoneMessages.`cardNoteCopied`()))
                    Text(word, style = PhoneFonts.caption, modifier = Modifier.alpha(0f).clearAndSetSemantics {})
                Text(
                    if (copied) PhoneMessages.`cardNoteCopied`() else PhoneMessages.`cardNoteCopy`(),
                    style = PhoneFonts.caption, color = if (copied) palette.ok else palette.secondary,
                )
            }
        }
    }
}

private const val COPIED_MS = 1_500L
