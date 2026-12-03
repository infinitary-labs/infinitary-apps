package com.getinfinitary.android.glance

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.os.Bundle
import android.view.View
import android.widget.RemoteViews
import androidx.compose.ui.graphics.toArgb
import com.getinfinitary.android.MainActivity
import com.getinfinitary.android.R
import com.getinfinitary.android.Saved
import com.getinfinitary.android.ui.DesignTokens
import com.getinfinitary.android.ui.Look
import com.getinfinitary.android.ui.Palette
import com.getinfinitary.android.ui.fill
import kotlin.math.cos
import kotlin.math.sin

/** The widget's three sizes, drawn as the iPhone's are (docs/android.md, "The widget and the shortcuts"). */
enum class GlanceSize { Small, Medium, Large;
    companion object {
        /** From the room the launcher gives it, in dp: a wide, short widget is the medium, a tall one the large. */
        fun of(width: Int, height: Int): GlanceSize = when {
            height >= 200 && width >= 200 -> Large
            width >= 200 -> Medium
            else -> Small
        }
    }
}

/**
 * The Home Screen widget: what Home shows, at a glance. It draws the record the app keeps ([GlanceStore]), holds no
 * connection and changes nothing, so every tap opens the app. Cards and working tasks each link to their own place
 * ([GlanceLink]); the large widget's message box only opens Home ready to type.
 */
class GlanceWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) = ids.forEach { update(context, manager, it) }

    override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) = update(context, manager, id)

    companion object {
        /** Draws every placed widget again from the record. */
        fun refresh(context: Context) {
            val manager = AppWidgetManager.getInstance(context)
            manager.getAppWidgetIds(ComponentName(context, GlanceWidget::class.java)).forEach { update(context, manager, it) }
        }

        private fun update(context: Context, manager: AppWidgetManager, id: Int) {
            val options = manager.getAppWidgetOptions(id)
            val size = GlanceSize.of(options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 110), options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 110))
            manager.updateAppWidget(id, views(context, GlanceStore.read(context), size, System.currentTimeMillis()))
        }

        /** The palette the widget wears: the phone's own Theme, which Device reads from the device. */
        fun palette(context: Context): Palette {
            val dark = when (Saved(context).look) {
                Look.Dark -> true
                Look.Light -> false
                Look.Device -> context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
            }
            return if (dark) DesignTokens.dark else DesignTokens.light
        }

        fun views(context: Context, glance: Glance?, size: GlanceSize, now: Long, colors: Palette = palette(context)): RemoteViews {
            val computer = glance?.computer
            if (glance == null || computer == null) return join(context, colors)
            val waiting = glance.waiting > 0 || glance.cards.isNotEmpty()
            return when (size) {
                GlanceSize.Small -> small(context, glance, computer, waiting, now, colors)
                GlanceSize.Medium -> medium(context, glance, computer, waiting, now, colors)
                GlanceSize.Large -> large(context, glance, computer, waiting, now, colors)
            }
        }

        private fun open(context: Context, link: GlanceLink): PendingIntent =
            PendingIntent.getActivity(context, link.hashCode(), Intent(context, MainActivity::class.java).setData(link.uri())
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

        private fun plate(context: Context, views: RemoteViews, colors: Palette, link: GlanceLink) {
            views.setInt(R.id.plate, "setColorFilter", colors.background.toArgb())
            views.setOnClickPendingIntent(R.id.root, open(context, link))
        }

        private fun join(context: Context, colors: Palette): RemoteViews {
            return RemoteViews(context.packageName, R.layout.widget_join).apply {
                plate(context, this, colors, GlanceLink.Home)
                setTextViewText(R.id.join_line, context.getString(R.string.phoneWidgetJoin))
                setTextColor(R.id.join_line, colors.secondary.toArgb())
            }
        }

        private fun count(views: RemoteViews, context: Context, glance: Glance, waiting: Boolean, colors: Palette) {
            views.setTextViewText(R.id.count, if (waiting) glance.waiting.toString() else "")
            views.setViewVisibility(R.id.count, if (waiting) View.VISIBLE else View.GONE)
            views.setTextColor(R.id.count, colors.text.toArgb())
            views.setTextViewText(R.id.label, context.getString(if (waiting) R.string.phoneWorkStateWaitingOnYou else R.string.cardOverlayNothing))
            views.setTextColor(R.id.label, colors.secondary.toArgb())
            views.setViewVisibility(R.id.mate, if (waiting) View.GONE else View.VISIBLE)
            if (!waiting) views.setImageViewBitmap(R.id.mate, firstMate(glance.working, colors))
        }

        private fun working(views: RemoteViews, context: Context, glance: Glance, colors: Palette) {
            views.setTextViewText(R.id.working, "● " + context.resources.getQuantityString(R.plurals.phoneWidgetWorking, glance.working).fill("count" to glance.working.toString()))
            views.setTextColor(R.id.working, colors.secondary.toArgb())
        }

        private fun time(views: RemoteViews, glance: Glance, now: Long, colors: Palette, id: Int = R.id.when_) {
            views.setTextViewText(id, Shortcut.since((glance.at * 1000).toLong(), now))
            views.setTextColor(id, colors.muted.toArgb())
        }

        private fun small(context: Context, glance: Glance, computer: GlanceComputer, waiting: Boolean, now: Long, colors: Palette): RemoteViews {
            val first = glance.cards.firstOrNull()
            return RemoteViews(context.packageName, R.layout.widget_small).apply {
                plate(context, this, colors, first?.let { GlanceLink.Card(it.id, computer.pin) } ?: GlanceLink.Home)
                count(this, context, glance, waiting, colors)
                setTextViewText(R.id.card_title, if (waiting && first != null) (first.key?.let { "$it " } ?: "") + first.title else "")
                setTextColor(R.id.card_title, colors.text.toArgb())
                working(this, context, glance, colors)
                setTextColor(R.id.working, colors.secondary.toArgb())
                time(this, glance, now, colors)
            }
        }

        private fun medium(context: Context, glance: Glance, computer: GlanceComputer, waiting: Boolean, now: Long, colors: Palette): RemoteViews {
            return RemoteViews(context.packageName, R.layout.widget_medium).apply {
                plate(context, this, colors, GlanceLink.Home)
                count(this, context, glance, waiting, colors)
                working(this, context, glance, colors)
                time(this, glance, now, colors)
                setInt(R.id.divider, "setBackgroundColor", colors.line.toArgb())
                rows(this, context, glance, computer, waiting, 2, colors)
            }
        }

        private fun large(context: Context, glance: Glance, computer: GlanceComputer, waiting: Boolean, now: Long, colors: Palette): RemoteViews {
            return RemoteViews(context.packageName, R.layout.widget_large).apply {
                plate(context, this, colors, GlanceLink.Home)
                count(this, context, glance, waiting, colors)
                setTextViewText(R.id.place, (if (computer.name.isEmpty()) "" else computer.name + " · ") + Shortcut.since((glance.at * 1000).toLong(), now))
                setTextColor(R.id.place, colors.muted.toArgb())
                setInt(R.id.divider, "setBackgroundColor", colors.line.toArgb())
                rows(this, context, glance, computer, waiting, 3, colors)
                working(this, context, glance, colors)
                removeAllViews(R.id.tasks)
                for (task in glance.tasks) addView(R.id.tasks, taskRow(context, computer, task, colors))
                // The captain's pick on the iPhone's preview: the large widget carries the message box, which only opens Home ready to type.
                setOnClickPendingIntent(R.id.message, open(context, GlanceLink.Message))
                setInt(R.id.message_plate, "setColorFilter", colors.line.toArgb())
                setTextViewText(R.id.message_hint, context.getString(R.string.phoneComposerPlaceholder))
                setTextColor(R.id.message_hint, colors.muted.toArgb())
            }
        }

        /** Waiting cards while any task waits or any card is open; else, in the medium, the working tasks beside the first mate. */
        private fun rows(views: RemoteViews, context: Context, glance: Glance, computer: GlanceComputer, waiting: Boolean, limit: Int, colors: Palette) {
            views.removeAllViews(R.id.rows)
            views.setTextViewText(R.id.more, "")
            if (waiting) {
                val shown = glance.cards.take(limit)
                for (card in shown) views.addView(R.id.rows, cardRow(context, computer, card, colors))
                val more = (glance.open - shown.size).coerceAtLeast(0)
                if (more > 0) {
                    views.setTextViewText(R.id.more, context.resources.getQuantityString(R.plurals.phoneWidgetMore, more).fill("count" to more.toString()))
                    views.setTextColor(R.id.more, colors.muted.toArgb())
                }
            } else if (limit == 2) {
                for (task in glance.tasks.take(2)) views.addView(R.id.rows, taskRow(context, computer, task, colors))
            }
        }

        private fun cardRow(context: Context, computer: GlanceComputer, card: GlanceCard, colors: Palette): RemoteViews =
            RemoteViews(context.packageName, R.layout.widget_row).apply {
                setImageViewResource(R.id.row_mark, R.drawable.widget_ring)
                setInt(R.id.row_mark, "setColorFilter", colors.accent.toArgb())
                setTextViewText(R.id.row_title, (card.key?.let { "$it " } ?: "") + card.title)
                setTextColor(R.id.row_title, colors.text.toArgb())
                val ask = context.getString(when (card.ask) {
                    GlanceAsk.Merge -> R.string.noticeReadyToMerge
                    GlanceAsk.Decision -> R.string.phoneRecordCardDecision
                    GlanceAsk.Note -> R.string.phoneRecordCardNote
                })
                setTextViewText(R.id.row_sub, card.project?.let { "$ask · $it" } ?: ask)
                setTextColor(R.id.row_sub, colors.muted.toArgb())
                setOnClickPendingIntent(R.id.row, open(context, GlanceLink.Card(card.id, computer.pin)))
            }

        private fun taskRow(context: Context, computer: GlanceComputer, task: GlanceTask, colors: Palette): RemoteViews =
            RemoteViews(context.packageName, R.layout.widget_row).apply {
                setImageViewResource(R.id.row_mark, R.drawable.widget_dot)
                setInt(R.id.row_mark, "setColorFilter", colors.warning.toArgb())
                setTextViewText(R.id.row_title, task.key + " " + task.title)
                setTextColor(R.id.row_title, colors.text.toArgb())
                setViewVisibility(R.id.row_sub, View.GONE)
                setOnClickPendingIntent(R.id.row, open(context, GlanceLink.Task(task.id, computer.pin)))
            }

        /**
         * The first mate in its settled pose, still: the tesseract in the accent, with an ember dot for each working task
         * beside it, up to six (the same drawing Home's empty stack shows, at rest).
         */
        fun firstMate(working: Int, colors: Palette, size: Int = 288): Bitmap {
            val bitmap = Bitmap.createBitmap(size * 2, size, Bitmap.Config.ARGB_8888)
            val canvas = Canvas(bitmap)
            val line = Paint(Paint.ANTI_ALIAS_FLAG).apply { strokeWidth = size / 90f }
            val dot = Paint(Paint.ANTI_ALIAS_FLAG)
            val center = size to size / 2f
            val corners = (0 until 16).map { bits -> FloatArray(4) { axis -> if (bits shr axis and 1 == 1) 1f else -1f } }
            val turn = 0.6f
            val points = corners.map { c ->
                val x = c[0] * cos(turn) - c[3] * sin(turn)
                val w = c[0] * sin(turn) + c[3] * cos(turn)
                val y = c[1] * cos(turn * 0.6f) - c[2] * sin(turn * 0.6f)
                val z = c[1] * sin(turn * 0.6f) + c[2] * cos(turn * 0.6f)
                val depth = 1f / (3f - w)
                val near = 1f / (2.6f - z * depth)
                Triple(center.first + x * depth * near * size * 0.62f, center.second + y * depth * near * size * 0.62f, depth)
            }
            val accent = colors.accent.toArgb()
            fun fade(alpha: Float) = (accent and 0x00FFFFFF) or ((alpha.coerceIn(0f, 1f) * 255).toInt() shl 24)
            for (a in 0 until 16) for (axis in 0 until 4) {
                val b = a xor (1 shl axis)
                if (b > a) {
                    line.color = fade(0.18f + (points[a].third + points[b].third) * 0.55f)
                    canvas.drawLine(points[a].first, points[a].second, points[b].first, points[b].second, line)
                }
            }
            for ((x, y, depth) in points) { dot.color = fade(0.4f + depth); canvas.drawCircle(x, y, size / 55f, dot) }
            // An ember dot for each working task, up to six, in a column beside the first mate.
            dot.color = colors.warning.toArgb()
            for (i in 0 until working.coerceAtMost(6)) canvas.drawCircle(size * 1.62f, size * (0.18f + 0.13f * i), size / 40f, dot)
            return bitmap
        }
    }
}
