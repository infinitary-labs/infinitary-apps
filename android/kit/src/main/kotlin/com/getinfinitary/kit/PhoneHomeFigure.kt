package com.getinfinitary.kit

/**
 * #1196: whether Home draws the first mate's figure on this phone, under Settings, Appearance, kept in the app's
 * preferences and never sent to the computer (docs/android.md, "Hiding the first mate's figure"), as the iPhone's
 * `PhoneHomeFigure`. Nothing saved means this phone has not chosen yet, so it starts from the computer's own choice,
 * once.
 */
object PhoneHomeFigure {
    const val KEY = "phone-home-figure"

    fun saved(saved: PhoneSaved): Boolean? = saved.read(KEY)?.toBooleanStrictOrNull()

    fun save(drawn: Boolean, saved: PhoneSaved) = saved.write(KEY, drawn.toString())

    /**
     * The choice this phone keeps once it hears the computer's: its own saved choice stays whatever it hears, and with
     * none, the one heard becomes this phone's own, saved. Null while neither is known.
     */
    fun seed(heard: Boolean?, saved: PhoneSaved): Boolean? {
        saved(saved)?.let { return it }
        if (heard == null) return null
        save(heard, saved)
        return heard
    }

    /** Whether the figure is drawn: this phone's choice, else the computer's as heard, else drawn. */
    fun drawn(saved: Boolean?, heard: Boolean?): Boolean = saved ?: heard ?: true
}
