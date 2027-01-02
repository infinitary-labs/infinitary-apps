package com.getinfinitary.app

import android.app.Application
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performSemanticsAction
import com.getinfinitary.kit.PhoneRowPage
import com.getinfinitary.kit.PhoneSettingRow
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** docs/android/settings-pages-that-change.md: what the sheet adds to its rows. Fixture: one invented page longer than the screen. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = Application::class, sdk = [35], qualifiers = "w320dp-h640dp-mdpi")
class RowPageSheetTest : PhoneScreenFixture() {
    @Test fun aScreenReadersScrollPastTheTopLeavesTheSheetWhereItIs() {
        val page = PhoneRowPage("models", "Models", under = true, rows = List(30) { PhoneSettingRow("line-$it", PhoneSettingRow.Kind.Line, label = "Line $it") })
        compose.setContent {
            PhoneLook(dark = false) {
                PhoneSheet(frosted = false, onClose = {}, tall = true) { RowPageBody(page, onPress = { _, _ -> }, onSeal = { _, _ -> }, onBack = {}) }
            }
        }
        val back = compose.onNodeWithTag("row-page-back")
        fun top() = back.fetchSemanticsNode().positionOnScreen.y
        fun scroll(by: Float) { compose.onNodeWithTag("row-page").performSemanticsAction(SemanticsActions.ScrollBy) { it(0f, by) }; compose.waitForIdle() }
        back.assertIsDisplayed()
        val opened = top()
        scroll(200f)
        scroll(-600f)
        back.assertIsDisplayed()
        assertEquals(opened, top())
    }
}
