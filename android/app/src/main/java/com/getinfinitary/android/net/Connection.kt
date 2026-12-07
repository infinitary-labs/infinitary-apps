package com.getinfinitary.android.net

import android.content.Context
import com.getinfinitary.android.Saved

/**
 * The one connection the app holds, to the computer it shows, shared by every screen that reads it. Each holder takes it
 * with [open] and gives it back with [release]; it ends when the last one has.
 */
object Connection {
    private var session: Session? = null
    private var holders = 0

    /** Told, with the computer's name, when the computer removed this phone and it was forgotten, so the screens show the first screen. */
    var onRemoved: ((name: String) -> Unit)? = null

    fun open(context: Context, mac: JoinedMac): Session {
        val app = context.applicationContext
        val kept = session
        // A computer is its pin: a record renamed once the computer told its name is still the connection that is held.
        if (kept != null && kept.mac.pin == mac.pin) { holders++; return kept }
        end()
        holders = 1
        return Session(app, mac) { removed(app, mac) }.also { session = it; it.start() }
    }

    /** Gives back a holder of [held]; a holder of a connection that another computer's replaced has nothing to give back. */
    fun release(held: Session) {
        if (session === held && holders > 0 && --holders == 0) end()
    }

    /** The app is in front again: the held connection looks at once instead of waiting out its pause. */
    fun look() { session?.look() }

    private fun end() {
        session?.stop(); session = null
        holders = 0
    }

    private fun removed(app: Context, mac: JoinedMac) {
        Saved(app).mac = null
        if (session?.mac?.pin == mac.pin) end()
        onRemoved?.invoke(mac.name)
    }
}
