package com.getinfinitary.app

import android.app.Application
import android.provider.MediaStore
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.requestFocus
import com.getinfinitary.kit.StandInComputer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** #1293: the message box takes a new photo from its photo button, as a card's reply does (`CardReplyPhotosTest`). */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = Application::class, sdk = [35], qualifiers = "w411dp-h891dp-xxhdpi")
class MessageBoxCameraTest : PhoneScreenFixture() {
    @Test fun aPhotoTakenWithTheCameraWaitsInTheBoxWithTheWords() {
        pressPhotos(camera = true, granted = true)
        compose.onNodeWithTag("take-photo").performClick()
        cameraSavesAPhoto()
        until { showing("photo-chip") }
        compose.onNodeWithTag("message-input").assertTextEquals(WORDS)
    }

    @Test fun aRefusedCameraSaysUnderTheBoxToAllowItInSettings() {
        pressPhotos(camera = true, granted = false)
        compose.onNodeWithTag("take-photo").performClick()
        personRefusesTheCamera()
        until { showing("message-line") }
        compose.onNodeWithTag("message-line").assertTextEquals("Allow Camera for Infinitary in Settings to take a photo.")
        assertFalse("A refused camera adds no photo", showing("photo-chip"))
        compose.onNodeWithTag("message-input").assertTextEquals(WORDS)
    }

    @Test fun aCameraThatCannotOpenSaysUnderTheBoxThatNoPhotoWasAdded() {
        pressPhotos(camera = true, granted = true)
        noAppAnswersACapture()
        compose.onNodeWithTag("take-photo").performClick()
        until { showing("message-line") }
        compose.onNodeWithTag("message-line").assertTextEquals("Could not add this photo. Choose another.")
        compose.onNodeWithTag("message-input").assertTextEquals(WORDS)
    }

    @Test fun withNoCameraThePhotoButtonOpensTheLibraryItself() {
        pressPhotos(camera = false, granted = false)
        compose.waitForIdle()
        assertFalse("A menu opened on a device with no camera", showing("choose-photos"))
        assertEquals(MediaStore.ACTION_PICK_IMAGES, openedForAnswer())
    }

    private fun pressPhotos(camera: Boolean, granted: Boolean) {
        deviceCamera(present = camera, granted)
        inReach(StandInComputer())
        until { showing("message-input") }
        // Beside a card the box at rest draws no photo button; focus draws it.
        compose.onNodeWithTag("message-input").requestFocus()
        compose.onNodeWithTag("message-input").performTextInput(WORDS)
        until { showing("photos-button") }
        compose.onNodeWithTag("photos-button").performClick()
        if (camera) until { showing("take-photo") }
    }

    private companion object { const val WORDS = "Is this the north entrance?" }
}
