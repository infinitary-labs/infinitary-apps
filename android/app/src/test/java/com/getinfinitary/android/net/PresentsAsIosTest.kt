package com.getinfinitary.android.net

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/**
 * The computer's list of systems is `macos`, `linux`, `windows` and `ios` (`deviceSystemSchema`, src/shared/devices.ts),
 * so the Android app says `ios` in its hello and in its join request until the computer learns another word. The
 * expected values are typed from that list and from the hello's and the pair request's shapes in src/shared/connection.ts.
 */
@RunWith(RobolectricTestRunner::class)
class PresentsAsIosTest {
    private val key = "EWYEB9cN7aueQ-3-92zsfCE0H58PPzZo7KnPANeYnnE"
    private val code = "hwoCevg-RrOQRQz1rZFgKZu3oHrxs6foW9V3Bqnm15k"
    private val link = JoinLink.parse("infinitary://join?as=view&at=studio.local:47623&key=$key&code=$code", 0, 0)

    @Test
    fun theHelloIsAViewThatSaysItIsIos() {
        val hello = helloFrame("0.1.0")
        assertEquals("hello", hello.getString("t"))
        assertEquals("view", hello.getString("as"))
        assertEquals("ios", hello.getString("system"))
        assertEquals("16.0.0", hello.getString("protocolVersion"))
        assertEquals(15, hello.getInt("viewFloor"))
        assertEquals("0.1.0", hello.getString("appVersion"))
    }

    @Test
    fun theJoinRequestCarriesTheCodeTheKindAndTheSystem() {
        val body = pairBody(link, "Pixel 9", again = false)
        assertEquals(code, body.getString("code"))
        assertEquals("view", body.getString("kind"))
        assertEquals("ios", body.getString("system"))
        assertEquals("Pixel 9", body.getString("name"))
        assertFalse(body.has("again"))
    }

    @Test
    fun aRepeatedJoinSaysItIsAgain() {
        assertEquals(true, pairBody(link, "Pixel 9", again = true).getBoolean("again"))
    }
}
