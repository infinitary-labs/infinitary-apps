package com.getinfinitary.android.net

import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Several computers (docs/ios.md, "Several computers"; the iPhone's `PhoneKeptMacsTests` is the oracle for the list's
 * rules): the phone keeps every computer it joined, shows one at a time, names a computer by its pin, and looks at the
 * others without ever switching by itself.
 */
class KeptMacsTest {
    private val studio = JoinedMac(listOf("100.82.4.17:47120"), "c2VwYXJhdGUtc3R1ZGlvLXBpbg", "phone-on-studio", "Personal server")
    private val office = JoinedMac(listOf("10.20.1.9:47120"), "c2VwYXJhdGUtb2ZmaWNlLXBpbg", "phone-on-office", "Work computer")
    private val lab = JoinedMac(listOf("192.168.1.40:47120"), "c2VwYXJhdGUtbGFiLXBpbi0", "phone-on-lab", "Lab Mac")

    @Test
    fun joiningAnotherKeepsTheFirstAndShowsTheNew() {
        val kept = KeptMacs(studio).joined(office)
        assertEquals(office, kept.shown)
        assertEquals(listOf(studio), kept.others)
    }

    @Test
    fun showingAnotherLeavesTheOneBeforeFirstAmongTheOthers() {
        val kept = KeptMacs(studio).joined(office).joined(lab).show(studio.pin)
        assertEquals(studio, kept.shown)
        assertEquals(listOf(lab, office), kept.others)
    }

    @Test
    fun showingAComputerThatIsNotKeptChangesNothing() {
        val kept = KeptMacs(studio).joined(office)
        assertEquals(kept, kept.show("not-kept"))
    }

    @Test
    fun joiningAComputerAgainReplacesItsRecordInsteadOfAddingASecond() {
        val renamed = office.copy(name = "Work laptop")
        val kept = KeptMacs(studio).joined(office).joined(lab).show(studio.pin).joined(renamed)
        assertEquals(renamed, kept.shown)
        assertEquals(listOf(studio, lab), kept.others)
        assertEquals(3, kept.all.size)
    }

    @Test
    fun forgettingTheShownShowsTheOneShownMostRecentlyAndKeepsTheRest() {
        val kept = KeptMacs(lab, listOf(office, studio)).forgetShown()
        assertEquals(office, kept.shown)
        assertEquals(listOf(studio), kept.others)
    }

    @Test
    fun forgettingTheLastComputerLeavesNoneShown() {
        val kept = KeptMacs(studio).forgetShown()
        assertNull(kept.shown)
        assertTrue(kept.all.isEmpty())
    }

    @Test
    fun forgettingAnotherComputerByItsPinLeavesTheShownOneAlone() {
        val kept = KeptMacs(lab, listOf(office, studio)).forget(office.pin)
        assertEquals(lab, kept.shown)
        assertEquals(listOf(studio), kept.others)
    }

    @Test
    fun theNameTheComputerTellsReplacesTheAddressOnlyOnTheShownRecord() {
        val named = office.copy(name = "Work Mac")
        val kept = KeptMacs(office, listOf(studio)).updated(named)
        assertEquals(named, kept.shown)
        assertEquals(listOf(studio), kept.others)
        assertEquals(kept, kept.updated(lab.copy(name = "Not kept")))
        assertEquals(kept, kept.updated(studio.copy(name = "Not shown")))
    }

    @Test
    fun forgettingTheShownComputerByItsPinShowsTheNext() {
        val kept = KeptMacs(lab, listOf(office, studio)).forget(lab.pin)
        assertEquals(office, kept.shown)
    }

    @Test
    fun aRecordListingTheShownComputerAmongTheOthersToo_showsItOnce() {
        val kept = KeptMacs.of(studio, listOf(studio, office, office))
        assertEquals(studio, kept.shown)
        assertEquals(listOf(office), kept.others)
    }

    @Test
    fun aComputerAnswersWhenAnyOfItsAddressesDoes_evenIfAnotherNeverReplies() = runBlocking {
        val both = JoinedMac(listOf("10.0.0.5:47120", "192.168.1.20:47120"), "c2FtZS1jb21wdXRlci1waW4", "phone-on-both", "Both routes")
        val marks = mutableMapOf<String, Boolean>()
        look(listOf(both), { _, address -> if (address.startsWith("10.")) { delay(60_000); false } else true }) { pin, answered -> marks[pin] = answered }
        assertEquals(mapOf(both.pin to true), marks)
    }

    @Test
    fun eachComputerIsMarkedByItsOwnAnswer() = runBlocking {
        val marks = mutableMapOf<String, Boolean>()
        look(listOf(office, lab), { mac, _ -> mac.pin == office.pin }) { pin, answered -> marks[pin] = answered }
        assertTrue(marks.getValue(office.pin))
        assertFalse(marks.getValue(lab.pin))
    }

}
