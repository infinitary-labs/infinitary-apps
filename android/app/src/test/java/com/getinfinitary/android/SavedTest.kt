package com.getinfinitary.android

import androidx.test.core.app.ApplicationProvider
import com.getinfinitary.android.net.JoinedMac
import com.getinfinitary.android.net.KeptMacs
import com.getinfinitary.android.ui.Look
import com.getinfinitary.android.ui.OwnTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/**
 * Settings: what the phone keeps between launches (docs/android.md, "What it does"): the computers it joined, the one
 * shown first, so a relaunch reconnects to it, and its own Theme. Leaving or forgetting a computer drops that one and
 * keeps the others; the Theme stays the person's. A phone that kept one computer before reads it as that computer, shown
 * (docs/ios.md, "Several computers").
 */
@RunWith(RobolectricTestRunner::class)
class SavedTest {
    private fun context() = ApplicationProvider.getApplicationContext<android.content.Context>()
    private fun saved() = Saved(context())
    private val studio = JoinedMac(listOf("studio.local:47623", "192.168.1.20:47623"), "EWYEB9cN7aueQ-3-92zsfCE0H58PPzZo7KnPANeYnnE", "device-1", "Studio")
    private val office = JoinedMac(listOf("10.20.1.9:47623"), "c2VwYXJhdGUtb2ZmaWNlLXBpbg", "device-2", "Work computer")

    @Test
    fun startsWithNoComputerAndFollowingTheDevice() {
        assertEquals(KeptMacs(), saved().kept)
        assertEquals(Look.Device, saved().look)
    }

    @Test
    fun keepsTheJoinedComputerAcrossLaunches() {
        saved().kept = KeptMacs().joined(studio)
        assertEquals(studio, saved().kept.shown)
    }

    @Test
    fun keepsEveryComputerAndWhichOneShowsAcrossLaunches() {
        saved().kept = KeptMacs().joined(studio).joined(office).show(studio.pin)
        assertEquals(KeptMacs(studio, listOf(office)), saved().kept)
    }

    @Test
    fun aPhoneThatKeptOneComputerBeforeReadsItAsThatComputerShownAndThenSavesTheList() {
        // The record the build before wrote: one computer under "mac".
        context().getSharedPreferences("infinitary", android.content.Context.MODE_PRIVATE).edit().putString("mac",
            """{"addresses":["studio.local:47623","192.168.1.20:47623"],"pin":"EWYEB9cN7aueQ-3-92zsfCE0H58PPzZo7KnPANeYnnE","deviceId":"device-1","name":"Studio"}""").commit()
        assertEquals(KeptMacs(studio), saved().kept)
        saved().kept = saved().kept.joined(office)
        assertEquals(KeptMacs(office, listOf(studio)), saved().kept)
        assertNull(context().getSharedPreferences("infinitary", android.content.Context.MODE_PRIVATE).getString("mac", null))
    }

    @Test
    fun leavingOneComputerKeepsTheOtherAndTheTheme() {
        saved().apply { kept = KeptMacs().joined(studio).joined(office); look = Look.Light }
        saved().kept = saved().kept.forgetShown()
        assertEquals(KeptMacs(studio), saved().kept)
        assertEquals(Look.Light, saved().look)
    }

    @Test
    fun leavingTheLastComputerKeepsTheTheme() {
        saved().apply { kept = KeptMacs(studio); look = Look.Light }
        saved().kept = saved().kept.forgetShown()
        assertNull(saved().kept.shown)
        assertEquals(Look.Light, saved().look)
    }

    @Test
    fun aDamagedRecordOfOneComputerDropsThatComputerOnly() {
        context().getSharedPreferences("infinitary", android.content.Context.MODE_PRIVATE).edit().putString("kept",
            """{"shown":{"addresses":["studio.local:47623"],"pin":"EWYEB9cN7aueQ-3-92zsfCE0H58PPzZo7KnPANeYnnE","deviceId":"device-1","name":"Studio"},"others":[{"pin":"broken"}]}""").commit()
        assertEquals(KeptMacs(studio.copy(addresses = listOf("studio.local:47623"))), saved().kept)
    }

    @Test
    fun keepsEachThemeChoice() {
        for (choice in Look.entries) {
            saved().look = choice
            assertEquals(choice, saved().look)
        }
    }

    @Test
    fun anUnknownSavedThemeFallsBackToTheDevice() {
        context().getSharedPreferences("infinitary", android.content.Context.MODE_PRIVATE).edit().putString("look", "Sepia").commit()
        assertEquals(Look.Device, saved().look)
    }

    @Test
    fun keepsAColorThemePickAndEachComputersOwnThemes() {
        val mine = OwnTheme("sea", "Sea", true, mapOf("--bg-0" to "#001122", "--accent" to "#33ccff"))
        saved().theme = "rose-pine"
        saved().ownThemes = mapOf(studio.pin to listOf(mine))
        assertEquals("rose-pine", saved().theme)
        assertEquals(mapOf(studio.pin to listOf(mine)), saved().ownThemes)
        saved().theme = null
        assertNull(saved().theme)
    }
}
