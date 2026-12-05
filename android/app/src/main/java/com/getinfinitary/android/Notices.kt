package com.getinfinitary.android

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.core.content.ContextCompat
import com.getinfinitary.android.net.CardNews
import com.getinfinitary.android.net.CardNotice
import com.getinfinitary.android.net.Connection
import com.getinfinitary.android.net.Reach
import com.getinfinitary.android.net.Session
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/** Whether Infinitary is on screen: while it is, Home shows each card itself and no notification is raised. */
object Foreground {
    var visible by mutableStateOf(false)
    /** Counts each return to the front, so Settings reads the notification switch again after the person used Android's. */
    var resumes by mutableIntStateOf(0)
}

/**
 * Card notifications while Infinitary is in the background (docs/android.md, "Card notifications"): one for each new
 * card and each answered reply, in the words the computer's own notification shows, and a tap opens that card on Home.
 * The iPhone is woken by Apple through Infinitary's relay; Android has no wake of ours, so [NoticeService] keeps the
 * phone's connection and this raises the notifications on the phone, from what the computer sends.
 */
class Notices(private val context: Context) {
    private val manager = context.getSystemService(NotificationManager::class.java)
    private val posted = mutableSetOf<String>()

    init {
        manager.createNotificationChannel(NotificationChannel(CARDS, context.getString(R.string.phoneSettingsNotifications), NotificationManager.IMPORTANCE_HIGH))
    }

    fun deliver(news: CardNews) {
        // A card that left the stage, answered or closed anywhere, has nothing left to say.
        news.gone.forEach(::withdraw)
        if (Foreground.visible || !allowed(context)) return
        news.notices.forEach(::post)
    }

    /** The app is in front and Home shows the cards: what waited in the shade is read. */
    fun clear() = posted.toList().forEach(::withdraw)

    private fun withdraw(cardId: String) {
        if (posted.remove(cardId)) manager.cancel(cardId, NOTICE_ID)
    }

    private fun post(notice: CardNotice) {
        val tap = PendingIntent.getActivity(context, notice.cardId.hashCode(), openCard(context, notice.cardId),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        posted += notice.cardId
        manager.notify(notice.cardId, NOTICE_ID, Notification.Builder(context, CARDS)
            .setSmallIcon(R.drawable.ic_notice)
            .setContentTitle(context.getString(notice.ask))
            .setContentText(notice.body.substringBefore('\n'))
            .setStyle(Notification.BigTextStyle().bigText(notice.body))
            .setContentIntent(tap)
            .setAutoCancel(true)
            .build())
    }

    companion object {
        const val CARDS = "cards"
        const val CONNECTION = "connection"
        const val NOTICE_ID = 1
        const val EXTRA_CARD = "card"

        /** The launch a notification's tap sends: Infinitary on Home, at that card. */
        fun openCard(context: Context, cardId: String): Intent = Intent(context, MainActivity::class.java)
            .putExtra(EXTRA_CARD, cardId)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)

        /** Whether the person lets Infinitary show notifications: Android 13 asks, older Android allows them. */
        fun allowed(context: Context): Boolean =
            Build.VERSION.SDK_INT < 33 ||
                ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
    }
}

/**
 * Keeps the phone's connection to its computer while the app is in the background, so a new card reaches it and
 * [Notices] can raise it. Android requires the standing notification a foreground service shows; it names the
 * computer and whether it is in reach, and sits quietly at the bottom of the shade.
 */
class NoticeService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var watching: Job? = null
    private var held: Session? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        running = true
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val mac = Saved(this).kept.shown ?: return START_NOT_STICKY.also { stopSelf() }
        // Another computer may show since the last start: the connection is then the new one's, taken afresh.
        val session = held?.takeIf { Connection.isCurrent(it) && it.mac.pin == mac.pin } ?: Connection.open(this, mac).also { held = it }
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel(Notices.CONNECTION, getString(R.string.phoneComputerTitle), NotificationManager.IMPORTANCE_MIN))
        startForeground(STANDING_ID, standing(session.computerName, session.reach),
            if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0)
        watching?.cancel()
        watching = scope.launch {
            snapshotFlow { session.computerName to session.reach }.collect { (name, reach) -> manager.notify(STANDING_ID, standing(name, reach)) }
        }
        return START_STICKY
    }

    override fun onDestroy() {
        running = false
        scope.cancel()
        // The connection ends with its last holder: the screens while the app is up, this service when it is not.
        held?.let(Connection::release)
        held = null
    }

    private fun standing(name: String, reach: Reach): Notification {
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val state = getString(when (reach) { Reach.Live -> R.string.phoneReachLive; Reach.Reaching -> R.string.phoneReachReaching; Reach.OutOfReach -> R.string.phoneReachOutOfReach })
        return Notification.Builder(this, Notices.CONNECTION)
            .setSmallIcon(R.drawable.ic_notice).setContentTitle(name).setContentText(state)
            .setContentIntent(open).setOngoing(true).build()
    }

    companion object {
        private const val STANDING_ID = 2
        @Volatile var running = false
            private set

        fun start(context: Context) = ContextCompat.startForegroundService(context, Intent(context, NoticeService::class.java))
        fun stop(context: Context) { context.stopService(Intent(context, NoticeService::class.java)) }
    }
}
