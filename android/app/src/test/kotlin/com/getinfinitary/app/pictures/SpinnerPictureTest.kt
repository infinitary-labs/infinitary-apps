package com.getinfinitary.app.pictures

import android.os.SystemClock
import androidx.compose.material3.CircularProgressIndicator
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.GraphicsMode
import java.io.File

/**
 * A screen with a spinner is pictured at once. Followed frame by frame, one such screen took its six pictures from
 * seconds to 18 minutes, and the Android check past its time limit.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class SpinnerPictureTest {
    @get:Rule val folder = TemporaryFolder()

    @Test
    fun aSpinnerIsNotFollowedFrameByFrame() {
        val from = SystemClock.uptimeMillis()
        pictureScreen(File(folder.root, "spinner.png"), PictureVariant.Light) { CircularProgressIndicator() }
        val waited = SystemClock.uptimeMillis() - from
        assertTrue("The picture waited $waited ms of the phone's clock on a spinner", waited < 5_000)
    }
}
