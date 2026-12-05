package com.getinfinitary.android.net

import android.content.Context
import com.getinfinitary.android.NoticeService
import com.getinfinitary.android.Notices
import com.getinfinitary.android.Saved
import com.getinfinitary.android.glance.GlanceStore
import com.getinfinitary.android.glance.GlanceWriter

/**
 * The one connection the app holds, to the computer it shows, shared by the screens and by the service that keeps it in
 * the background (docs/android.md, "Card notifications"). Each holder takes it with [open] and gives it back with
 * [release]; it ends when the last one has. Showing another computer ends this connection and opens the other's.
 */
object Connection {
    private var session: Session? = null
    private var notices: Notices? = null
    private var glance: GlanceWriter? = null
    private var holders = 0

    /** Told, with the computer's name, when a computer removed this phone and was forgotten, so the screens show what is left. */
    var onRemoved: ((name: String) -> Unit)? = null

    fun open(context: Context, mac: JoinedMac, sample: Boolean = false): Session {
        val app = context.applicationContext
        val kept = session
        // A computer is its pin: a record renamed once the computer told its name is still the connection that is held.
        if (kept != null && kept.mac.pin == mac.pin) { holders++; return kept }
        // Another computer shows: what the one before had raised is no longer on the stage, so it is read.
        notices?.clear()
        end()
        val shown = Notices(app).also { notices = it }
        holders = 1
        // The sample sends no card news and is never removed by a computer (docs/android.md, "The sample").
        return Session(app, mac, if (sample) SampleHome(app) else null) { removed(app, mac) }.also {
            if (!sample) {
                it.onNews = shown::deliver
                // The Home Screen widget's record follows this connection; the sample writes nothing (docs/android.md).
                glance = GlanceWriter(app, it).also { writer -> writer.start() }
            }
            session = it
            it.start()
        }
    }

    /** Gives back a holder of [held]; a holder of a connection that another computer's replaced has nothing to give back. */
    fun release(held: Session) {
        if (session === held && holders > 0 && --holders == 0) end()
    }

    /** Whether [held] is still the connection the app holds. */
    fun isCurrent(held: Session) = session === held

    /** The app is in front: Home shows the cards, so the notifications waiting for them are read. */
    fun read() { notices?.clear() }

    /** The app is in front again: the held connection looks at once instead of waiting out its pause. */
    fun look() { session?.look() }

    /** Writes the widget's record from what the held connection knows now (Check what's waiting does, once its reads answered). */
    fun writeGlance() { glance?.write(force = true) }

    /** The app goes to the background: the widget's record is written once more. */
    fun background() { glance?.write(force = true) }

    private fun end() {
        glance?.stop(); glance = null
        session?.stop(); session = null
        notices = null
        holders = 0
    }

    // The computer took this phone off its list: that computer alone is forgotten, with the screens up or not.
    private fun removed(app: Context, mac: JoinedMac) {
        val saved = Saved(app)
        saved.kept = saved.kept.forget(mac.pin)
        notices?.clear()
        if (session?.mac?.pin == mac.pin) end()
        // The computer removed this phone: the widget names no computer until another shows and is read.
        if (saved.kept.shown == null || GlanceStore.read(app)?.computer?.pin == mac.pin) GlanceStore.clear(app)
        if (saved.kept.shown == null) NoticeService.stop(app)
        else if (NoticeService.running) NoticeService.start(app)
        onRemoved?.invoke(mac.name)
    }
}
