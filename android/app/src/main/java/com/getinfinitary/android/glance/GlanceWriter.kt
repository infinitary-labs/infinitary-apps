package com.getinfinitary.android.glance

import android.content.Context
import androidx.compose.runtime.snapshotFlow
import com.getinfinitary.android.net.Reach
import com.getinfinitary.android.net.Session
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.json.JSONObject

/**
 * Keeps the widget's record current from the one connection the app holds (`PhoneGlanceWriter`). It writes once the
 * computer's board and cards are both read, so a computer being switched to leaves the last one's facts until its own
 * are read, and only when what the record holds changes or the computer's reach does. Each write is stamped with the
 * last time the computer was heard, never later than the write, so facts kept while it is out of reach never read as
 * true just now. The sample writes nothing.
 */
class GlanceWriter(private val context: Context, private val session: Session) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var last: Glance? = null
    private var lastLive = false

    private data class Seen(val name: String, val reach: Reach, val read: Boolean, val cards: List<JSONObject>, val tasks: List<JSONObject>, val projects: List<JSONObject>)

    fun start() {
        scope.launch {
            snapshotFlow { Seen(session.computerName, session.reach, session.cardsRead && session.boardRead, session.cards.toList(), session.tasks.toList(), session.projects.toList()) }
                .collect { write(force = false) }
        }
    }

    fun stop() = scope.cancel()

    /** Writes the record now, as the app does once more when it goes to the background. */
    fun write(force: Boolean) {
        if (!(session.cardsRead && session.boardRead)) return
        val live = session.reach == Reach.Live
        val now = System.currentTimeMillis()
        val heard = if (live) now else session.lastHeard.takeIf { it > 0 } ?: now
        val glance = Glance.of(GlanceComputer(session.mac.pin, session.computerName), session.tasks, session.projects, session.cards, heard / 1000.0)
        val before = last
        if (!force && before != null && before.sameFacts(glance) && lastLive == live) return
        last = glance; lastLive = live
        GlanceStore.write(context, glance)
    }
}
