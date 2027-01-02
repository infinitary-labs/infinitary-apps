package com.getinfinitary.app.pictures

import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.RoborazziComposeOptions
import com.github.takahirom.roborazzi.RoborazziComposeSetupOption
import com.github.takahirom.roborazzi.captureRoboImage
import com.github.takahirom.roborazzi.fontScale
import com.github.takahirom.roborazzi.locale
import com.github.takahirom.roborazzi.size
import com.github.takahirom.roborazzi.uiMode
import android.content.res.Configuration
import android.provider.Settings
import androidx.compose.runtime.Composable
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.ParameterizedRobolectricTestRunner.Parameters
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.GraphicsMode
import java.io.File
import javax.imageio.ImageIO

/**
 * The approved Android plan (INF-10335, its quality answer): every screen is pictured in light, dark, Arabic, 200%
 * text and the compact, wide and folded sizes on every Android check, and the check keeps the pictures as its
 * `android-pictures` artifact. Robolectric draws each with Android's own graphics on the JVM, so no emulator runs.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ScreenPicturesTest(private val screen: PicturedScreen, private val variant: PictureVariant) {
    @Test
    fun picture() {
        val file = File(PICTURES, "${screen.name}-${variant.label}.png")
        pictureScreen(file, variant) { screen.content() }

        // The look's size reached the drawing: a picture at another size drew some other window.
        val picture = ImageIO.read(file)
        assertEquals(variant.widthDp * PICTURE_DENSITY, picture.width)
        assertEquals(variant.heightDp * PICTURE_DENSITY, picture.height)
    }

    companion object {
        /** Where android.yml uploads the pictures from. */
        private val PICTURES = File("build/outputs/roborazzi")

        @JvmStatic
        @Parameters(name = "{0}-{1}")
        fun cases(): List<Array<Any>> =
            PICTURED_SCREENS.flatMap { screen -> PictureVariant.entries.map { arrayOf(screen, it) } }
    }
}

/**
 * Draws [content] in [variant]'s look with the phone's animations off, as its Remove animations setting leaves them, so
 * a spinner stands still. The drawing waits for the window to settle, and Robolectric moves its clock on with each
 * frame, so a turning spinner held it for hours of the phone's time: one such screen took three minutes a picture.
 */
@OptIn(ExperimentalRoborazziApi::class)
internal fun pictureScreen(file: File, variant: PictureVariant, content: @Composable () -> Unit) {
    Settings.Global.putFloat(RuntimeEnvironment.getApplication().contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 0f)
    val options = RoborazziComposeOptions {
        size(widthDp = variant.widthDp, heightDp = variant.heightDp)
        uiMode(if (variant.dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO)
        locale(variant.locale)
        fontScale(variant.fontScale)
        addOption(Xhdpi)
    }
    captureRoboImage(file, roborazziComposeOptions = options, content = content)
}

@OptIn(ExperimentalRoborazziApi::class)
private object Xhdpi : RoborazziComposeSetupOption {
    override fun configure(configBuilder: RoborazziComposeSetupOption.ConfigBuilder) {
        configBuilder.addRobolectricQualifier("xhdpi")
    }
}
