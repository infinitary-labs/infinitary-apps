package com.getinfinitary.app

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.getinfinitary.kit.PhoneCard
import com.getinfinitary.kit.PhoneSession
import com.getinfinitary.kit.PhoneWaitingForCard
import com.getinfinitary.kit.PhoneWaitingLine
import kotlinx.coroutines.delay

/**
 * What waits for the card on other screens, above its field (docs/card-authoring.md, "Files that wait elsewhere"), the
 * iPhone's `PhoneFilesElsewhere`: one quiet line for each device that holds something, in the computer's words. It is
 * information, never a control, and no press waits on it. This phone's own photos are in the field itself.
 */
@Composable
internal fun FilesElsewhere(session: PhoneSession, card: PhoneCard, modifier: Modifier = Modifier) {
    val own = session.mac.value.deviceId
    val waiting by session.drafts.elsewhere.collectPart(card.id, card.lifecycleId, own) { held ->
        PhoneWaitingForCard.of(card, held[card.id]).filter { it.device != own }
    }
    if (waiting.isEmpty()) return
    // A device out of reach says the time it was last heard today, and the day too once that day is over.
    var now by remember(waiting) { mutableLongStateOf(System.currentTimeMillis()) }
    if (waiting.any { it.heardAt != null }) LaunchedEffect(waiting) { while (true) { delay(60_000); now = System.currentTimeMillis() } }
    val palette = LocalPalette.current
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        for (line in PhoneWaitingLine.lines(waiting, own, now.toDouble())) Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Icon(if (line.filesOnly) PhoneIcons.fileText else PhoneIcons.image, contentDescription = null, tint = palette.secondary, modifier = Modifier.padding(top = 1.dp).size(14.dp))
            Text(line.words, style = PhoneFonts.caption, color = palette.secondary, modifier = Modifier.testTag("files-elsewhere"))
        }
    }
}

/**
 * Tells the computer how many photos wait in each card's field here, which other screens show as waiting on this phone
 * (docs/android/files-that-wait-elsewhere.md). The fields' photos go with the workspace, so leaving it drops the counts.
 * Opening another computer ends this one's connection first, so this one hears that none wait at the phone's next welcome;
 * while a choice held for Undo is still being sent the connection stays (`PhoneHome.letGo`), and this one hears it at once.
 */
@Composable
internal fun TellPhotosWaiting(session: PhoneSession, photos: CardFieldPhotos) = LaunchedEffect(session, photos) {
    try { snapshotFlow { photos.counts }.collect { session.drafts.photosWait(it) } } finally { session.drafts.photosWait(emptyMap()) }
}
