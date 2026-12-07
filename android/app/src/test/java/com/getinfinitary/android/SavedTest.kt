package com.getinfinitary.android

import androidx.test.core.app.ApplicationProvider
import com.getinfinitary.android.net.JoinedMac
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** What the phone keeps between launches: the computer it joined, and nothing a link or a card holds. */
@RunWith(RobolectricTestRunner::class)
class SavedTest {
    private val studio = JoinedMac(listOf("100.82.4.17:47120", "studio.local:47120"), "c2VwYXJhdGUtc3R1ZGlvLXBpbg", "phone-on-studio", "Personal server")

    @Test
    fun keepsTheComputerAcrossALaunch() {
        Saved(ApplicationProvider.getApplicationContext()).mac = studio
        assertEquals(studio, Saved(ApplicationProvider.getApplicationContext()).mac)
    }

    @Test
    fun forgettingTheComputerLeavesNoneKept() {
        val saved = Saved(ApplicationProvider.getApplicationContext())
        saved.mac = studio
        saved.mac = null
        assertNull(Saved(ApplicationProvider.getApplicationContext()).mac)
    }

    @Test
    fun aDamagedRecordReadsAsNoComputer() {
        ApplicationProvider.getApplicationContext<android.content.Context>().getSharedPreferences("infinitary", 0).edit().putString("mac", "{\"pin\":1").commit()
        assertNull(Saved(ApplicationProvider.getApplicationContext()).mac)
    }
}
