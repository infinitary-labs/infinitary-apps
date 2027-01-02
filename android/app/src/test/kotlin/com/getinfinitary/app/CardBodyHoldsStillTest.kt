package com.getinfinitary.app

import android.app.Application
import androidx.compose.ui.test.junit4.AndroidComposeTestRule
import com.getinfinitary.kit.StandInComputer
import com.getinfinitary.kit.list
import kotlinx.coroutines.Dispatchers
import kotlinx.serialization.json.JsonArray
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * A card's body stays at y = 0 inside its card (#3867): the card's own scroller keeps a typed box in view, so newer
 * System WebViews that pan the page to the focused box must never leave the body scrolled inside itself.
 */
@RunWith(RobolectricTestRunner::class)
@Config(
    application = Application::class, sdk = [35], qualifiers = "w405dp-h880dp-480dpi", instrumentedPackages = ["androidx.webkit"],
    shadows = [StandInWebView::class, StandInMessages::class, StandInFeatures::class],
)
class CardBodyHoldsStillTest : PhoneScreenFixture() {
    private fun body(): CardBody {
        inReach(StandInComputer(), cards = JsonArray(StandInComputer.home.list.take(1)), decoding = Dispatchers.Main)
        compose.waitForIdle()
        return cardPages((compose as AndroidComposeTestRule<*, *>).activity.window.decorView).single { it.front }
    }

    @Test fun thePageNeverStaysScrolledInsideTheBody() {
        val body = body()
        compose.runOnUiThread { body.scrollTo(0, 2_283) }
        compose.waitForIdle()
        assertEquals(0, body.scrollY)
    }
}
