package com.getinfinitary.kit

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * #1196: each phone keeps its own choice to hide the first mate's figure, and starts from the computer's, as the
 * iPhone's `PhoneHomeFigureTests` checks.
 */
class PhoneHomeFigureTest {
    private val kept = mutableMapOf<String, String>()
    private val saved = object : PhoneSaved {
        override fun read(key: String) = kept[key]
        override fun write(key: String, value: String?) { if (value == null) kept.remove(key) else kept[key] = value }
    }

    @Test fun startsFromTheComputersChoiceOnceAndKeepsItsOwn() {
        assertNull(PhoneHomeFigure.seed(null, saved))
        assertNull(PhoneHomeFigure.saved(saved))
        assertEquals(false, PhoneHomeFigure.seed(false, saved))
        assertEquals(false, PhoneHomeFigure.seed(true, saved))
        PhoneHomeFigure.save(true, saved)
        assertEquals(true, PhoneHomeFigure.seed(false, saved))
    }

    @Test fun drawsTheFigureUntilAChoiceSaysOtherwise() {
        assertEquals(true, PhoneHomeFigure.drawn(null, null))
        assertEquals(false, PhoneHomeFigure.drawn(null, false))
        assertEquals(true, PhoneHomeFigure.drawn(true, false))
        assertEquals(false, PhoneHomeFigure.drawn(false, true))
    }
}
