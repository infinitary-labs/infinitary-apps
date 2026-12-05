package com.getinfinitary.android.net

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/**
 * Pairing: a computer sends a large frame in parts (src/core/connection/frameParts.ts), and the phone joins them
 * before it reads a card, a task or a refusal. Expected frames are typed from that sender's header shape.
 */
@RunWith(RobolectricTestRunner::class)
class FramePartsTest {
    @Test
    fun passesAWholeFrameStraightThrough() {
        val frame = """{"t":"welcome","access":"full","name":"Studio"}"""
        assertEquals(frame, FrameParts().read(frame))
    }

    @Test
    fun joinsAFrameSentInPartsOnceTheNamedBytesHaveArrived() {
        val parts = FrameParts()
        val whole = """{"t":"push","channel":"inf:cards","payload":[{"id":"card-1"}]}"""
        val bytes = whole.toByteArray(Charsets.UTF_8).size
        assertNull(parts.read("""{"t":"parts","bytes":$bytes}"""))
        assertNull(parts.read(whole.substring(0, 20)))
        assertEquals(whole, parts.read(whole.substring(20)))
        // The reader is ready for the next frame afterwards.
        assertEquals("""{"t":"unpaired"}""", parts.read("""{"t":"unpaired"}"""))
    }

    @Test
    fun countsBytesNotCharactersSoAccentedWordsDoNotEndAFrameEarly() {
        val parts = FrameParts()
        val whole = """{"text":"Revisão pronta — aprovar?"}"""
        assertNull(parts.read("""{"t":"parts","bytes":${whole.toByteArray(Charsets.UTF_8).size}}"""))
        assertNull(parts.read(whole.substring(0, 12)))
        assertEquals(whole, parts.read(whole.substring(12)))
    }

    @Test
    fun refusesPartsThatRunPastTheirHeader() {
        val parts = FrameParts()
        parts.read("""{"t":"parts","bytes":10}""")
        try {
            parts.read("x".repeat(11))
        } catch (_: IllegalStateException) {
            return
        }
        fail("Parts longer than the header named must be refused")
    }

    @Test
    fun refusesAHeaderThatNamesNoUsableLength() {
        for (bytes in listOf(0, -1, FrameParts.MAX_FRAME_BYTES + 1)) {
            try {
                FrameParts().read("""{"t":"parts","bytes":$bytes}""")
                fail("A header naming $bytes bytes must be refused")
            } catch (_: IllegalStateException) {
            }
        }
    }
}
