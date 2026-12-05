package com.getinfinitary.android.glance

import android.content.Context

/**
 * The widget's record, kept on this device in the app's own storage (`PhoneGlanceStore` on the iPhone keeps it in a
 * keychain group): never backed up, never synchronized. The app's connection writes it whenever the board or the cards
 * change ([GlanceWriter]), and each write draws the widget again.
 */
object GlanceStore {
    private const val FILE = "glance"
    private const val KEY = "record"

    private fun prefs(context: Context) = context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    /** The record, or null when none was kept or it is damaged or of another shape. */
    fun read(context: Context): Glance? = Glance.parse(prefs(context).getString(KEY, null))

    fun write(context: Context, glance: Glance) {
        prefs(context).edit().putString(KEY, glance.toJson()).apply()
        GlanceWidget.refresh(context)
    }

    /** Leaving or forgetting the computer shown, or the computer removing the phone: the record names no computer. */
    fun clear(context: Context) = write(context, Glance.none(System.currentTimeMillis() / 1000.0))
}
