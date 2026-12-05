package com.getinfinitary.android.ui

import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.unit.dp
import androidx.compose.ui.graphics.Color

/**
 * The few Lucide symbols the app shows (the design skill's icon set, ISC license), drawn as 24-unit strokes at
 * Lucide's 1.5 weight in the current color, as the desktop's components draw theirs inline.
 */
object Icons {
    private fun lucide(name: String, vararg paths: String): ImageVector = ImageVector.Builder(name, 24.dp, 24.dp, 24f, 24f).apply {
        for (data in paths) {
            addPath(PathParser().parsePathString(data).toNodes(), stroke = SolidColor(Color.Black), strokeLineWidth = 1.5f,
                strokeLineCap = StrokeCap.Round, strokeLineJoin = StrokeJoin.Round)
        }
    }.build()

    val house = lucide("house", "M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8",
        "M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z")
    val listChecks = lucide("list-checks", "m3 17 2 2 4-4", "m3 7 2 2 4-4", "M13 6h8", "M13 12h8", "M13 18h8")
    val activity = lucide("activity", "M22 12h-4l-3 9L9 3l-3 9H2")
    val settings = lucide("settings-2", "M20 7h-9", "M14 17H5", "M17 14a3 3 0 1 0 0 6a3 3 0 1 0 0-6z", "M7 4a3 3 0 1 0 0 6a3 3 0 1 0 0-6z")
    val scan = lucide("scan-line", "M3 7V5a2 2 0 0 1 2-2h2", "M17 3h2a2 2 0 0 1 2 2v2", "M21 17v2a2 2 0 0 1-2 2h-2",
        "M7 21H5a2 2 0 0 1-2-2v-2", "M7 12h10")
    val clipboard = lucide("clipboard", "M9 2h6a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z",
        "M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2")
    val atSign = lucide("at-sign", "M16 12a4 4 0 1 1-8 0a4 4 0 0 1 8 0z", "M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8")
    val chevronRight = lucide("chevron-right", "m9 18 6-6-6-6")
    val chevronLeft = lucide("chevron-left", "m15 18-6-6 6-6")
    val plus = lucide("plus", "M5 12h14", "M12 5v14")
    val arrowUp = lucide("arrow-up", "m5 12 7-7 7 7", "M12 19V5")
    val close = lucide("x", "M18 6 6 18", "m6 6 12 12")
    val image = lucide("image", "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z", "M9 8a1 1 0 1 0 0 2a1 1 0 1 0 0-2z", "m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21")
    /** The Mac's outline pointer for Point at (`AnnotationControls.tsx`), Lucide's mouse-pointer. */
    val pointer = lucide("mouse-pointer", "M12.586 12.586 19 19", "M3.688 3.037a.497.497 0 0 0-.651.651l6.5 15.999a.501.501 0 0 0 .947-.062l1.569-6.083a2 2 0 0 1 1.448-1.479l6.124-1.579a.5.5 0 0 0 .063-.947z")
}
