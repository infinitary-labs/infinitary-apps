package com.getinfinitary.android.net

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.util.Base64
import com.getinfinitary.android.R
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.util.UUID

/**
 * A photo the captain adds to a card's reply: scaled to at most 2,048 pixels on its longer side, turned upright by its
 * EXIF orientation and sent as a JPEG, as the iPhone's `PhonePhoto` does.
 */
class PhonePhoto private constructor(val id: String, private val jpeg: ByteArray, val thumbnail: Bitmap) {
    /** The picture as `inf:cards:reply` takes it (`turnImageSchema`, src/shared/cards.ts). */
    fun wire(): JSONObject = JSONObject().put("mimeType", "image/jpeg").put("data", Base64.encodeToString(jpeg, Base64.NO_WRAP)).put("name", "Photo.jpg")

    val bytes: Int get() = jpeg.size

    companion object {
        /** `PhoneLimits.images`: the pictures one reply takes. */
        const val MAX_PHOTOS = 4
        const val MAX_SIDE = 2048
        private const val MAX_BYTES = 5 * 1024 * 1024
        /** `PhoneLimits.imageBase64`: what one picture's base64 may weigh. */
        private const val MAX_BASE64 = 7_500_000
        private const val THUMBNAIL_SIDE = 192

        /** The size a picture is scaled to so its longer side is at most [limit]; a smaller one keeps its own. */
        fun scaled(width: Int, height: Int, limit: Int = MAX_SIDE): Pair<Int, Int> {
            val longer = maxOf(width, height)
            if (longer <= limit) return width to height
            val ratio = limit.toDouble() / longer
            return maxOf(1, Math.round(width * ratio).toInt()) to maxOf(1, Math.round(height * ratio).toInt())
        }

        /** Whether a JPEG of this many bytes is one the computer takes. */
        fun fits(jpegBytes: Int): Boolean = jpegBytes <= MAX_BYTES && ((jpegBytes + 2) / 3) * 4 <= MAX_BASE64

        /** Reads a picture the phone handed over; a refusal names why in the catalog's words. */
        fun from(source: ByteArray): PhonePhoto {
            val failed = PhoneError(R.string.phoneComposerPhotoFailed)
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(source, 0, source.size, bounds)
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) throw failed
            // Decode no larger than twice the target, so a 50-megapixel photo never sits whole in memory.
            var sample = 1
            while (maxOf(bounds.outWidth, bounds.outHeight) / (sample * 2) >= MAX_SIDE) sample *= 2
            val decoded = BitmapFactory.decodeByteArray(source, 0, source.size, BitmapFactory.Options().apply { inSampleSize = sample }) ?: throw failed
            val orientation = runCatching { ExifInterface(ByteArrayInputStream(source)).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL) }
                .getOrDefault(ExifInterface.ORIENTATION_NORMAL)
            val (width, height) = scaled(decoded.width, decoded.height)
            val upright = turned(if (width == decoded.width && height == decoded.height) decoded else Bitmap.createScaledBitmap(decoded, width, height, true), orientation)
            val out = ByteArrayOutputStream()
            if (!upright.compress(Bitmap.CompressFormat.JPEG, 85, out)) throw failed
            if (!fits(out.size())) throw PhoneError(R.string.phoneComposerPhotoTooLarge)
            val (tw, th) = scaled(upright.width, upright.height, THUMBNAIL_SIDE)
            return PhonePhoto(UUID.randomUUID().toString(), out.toByteArray(), Bitmap.createScaledBitmap(upright, tw, th, true))
        }

        private fun turned(bitmap: Bitmap, orientation: Int): Bitmap {
            val matrix = Matrix()
            when (orientation) {
                ExifInterface.ORIENTATION_ROTATE_90 -> matrix.postRotate(90f)
                ExifInterface.ORIENTATION_ROTATE_180 -> matrix.postRotate(180f)
                ExifInterface.ORIENTATION_ROTATE_270 -> matrix.postRotate(270f)
                ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> matrix.postScale(-1f, 1f)
                ExifInterface.ORIENTATION_FLIP_VERTICAL -> matrix.postScale(1f, -1f)
                ExifInterface.ORIENTATION_TRANSPOSE -> { matrix.postRotate(90f); matrix.postScale(-1f, 1f) }
                ExifInterface.ORIENTATION_TRANSVERSE -> { matrix.postRotate(270f); matrix.postScale(-1f, 1f) }
                else -> return bitmap
            }
            return Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, matrix, true)
        }
    }
}
