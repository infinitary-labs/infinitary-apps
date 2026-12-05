package com.getinfinitary.android.ui

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import kotlin.math.cos
import kotlin.math.sin

/**
 * The first mate at rest: the tesseract of lines and dots in the accent, drifting slowly in four dimensions. This is a
 * still, idle-only drawing for the experiment; the desktop's character and its states stay the reference.
 */
@Composable
fun Tesseract(modifier: Modifier = Modifier) {
    val accent = LocalPalette.current.accent
    val turn by rememberInfiniteTransition(label = "drift").animateFloat(
        0f, (2 * Math.PI).toFloat(), infiniteRepeatable(tween(60_000, easing = LinearEasing), RepeatMode.Restart), label = "turn",
    )
    val corners = (0 until 16).map { bits -> FloatArray(4) { axis -> if (bits shr axis and 1 == 1) 1f else -1f } }
    Canvas(modifier) {
        val points = corners.map { corner ->
            val (x0, y0, z0, w0) = corner.toList()
            // Rotation in the x-w and y-z planes, then a perspective drop from four dimensions to two.
            val x = x0 * cos(turn) - w0 * sin(turn)
            val w = x0 * sin(turn) + w0 * cos(turn)
            val y = y0 * cos(turn * 0.6f) - z0 * sin(turn * 0.6f)
            val z = y0 * sin(turn * 0.6f) + z0 * cos(turn * 0.6f)
            val depth = 1f / (3f - w)
            val px = x * depth
            val py = y * depth
            val pz = z * depth
            val near = 1f / (2.6f - pz)
            Offset(center.x + px * near * size.minDimension * 0.62f, center.y + py * near * size.minDimension * 0.62f) to depth
        }
        for (a in 0 until 16) for (axis in 0 until 4) {
            val b = a xor (1 shl axis)
            if (b > a) {
                val alpha = (0.18f + (points[a].second + points[b].second) * 0.55f).coerceIn(0.15f, 0.85f)
                drawLine(accent.copy(alpha = alpha), points[a].first, points[b].first, strokeWidth = 1.2f * density)
            }
        }
        for ((point, depth) in points) drawCircle(accent.copy(alpha = (0.4f + depth).coerceAtMost(1f)), radius = 2.2f * density, center = point)
    }
}
