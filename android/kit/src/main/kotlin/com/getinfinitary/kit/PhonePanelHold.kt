package com.getinfinitary.kit

/**
 * The computer's pushes a panel's page is not handed while nobody sees it (docs/ios.md, "Panels"), so pages out of sight
 * do no work for them. The iPhone's `PhonePanelHold` keeps the same rule.
 */
class PhonePanelHold {
    sealed class Due {
        data object Nothing : Due()
        /** Every push it missed, in order. */
        data class Pushes(val list: List<PhonePanelPush>) : Due()
        /** What it missed was not kept: every read it made runs again. */
        data object Reread : Due()
    }

    private var held = emptyList<PhonePanelPush>()
    private var missed = false

    /** Its page did not hear these. Only a page handed them soon keeps them, so a page out of sight all day holds none. */
    fun miss(pushes: List<PhonePanelPush>, keep: Boolean) {
        if (keep && !missed) held = held + pushes else missReload()
    }

    /** The phone reloaded what it held, which no push it kept brings. */
    fun missReload() { missed = true; held = emptyList() }

    /**
     * What its page is handed now, once: all it missed when it [hears] or [acts] out of sight, nothing otherwise. A
     * reread waits for the computer to be in reach: the page lists its store once and an ask out of reach is refused.
     */
    fun take(hears: Boolean, acts: Boolean, inReach: Boolean): Due {
        if (!hears && !acts) return Due.Nothing
        if (missed) {
            if (!inReach) return Due.Nothing
            missed = false
            return Due.Reread
        }
        val owed = held
        held = emptyList()
        return if (owed.isEmpty()) Due.Nothing else Due.Pushes(owed)
    }

    /** Its page reads everything anew. */
    fun clear() { missed = false; held = emptyList() }

    companion object {
        /**
         * How often a page that acts out of sight ([PhonePanel.actsOutOfSight]) is handed what it missed, in
         * milliseconds: the iPhone's `handOverSeconds`.
         */
        const val HAND_OVER_MS = 15_000L

        /** Whether a page hears each push as it lands: in view, or until its own code first says whether it shows. */
        fun hears(sight: PhonePanelStops.Sight, said: Boolean): Boolean =
            sight == PhonePanelStops.Sight.InView || sight == PhonePanelStops.Sight.Deciding && !said
    }
}
