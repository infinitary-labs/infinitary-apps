package com.getinfinitary.app.journeys

import android.accessibilityservice.AccessibilityServiceInfo
import android.app.Instrumentation
import android.app.UiAutomation
import android.graphics.Rect
import android.util.Log
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import android.os.SystemClock
import androidx.test.uiautomator.By
import androidx.test.uiautomator.Configurator
import androidx.test.uiautomator.Direction
import androidx.test.uiautomator.UiDevice
import java.util.regex.Pattern

/** One node of the screen's accessibility tree, read once: what a card body's page and the app's own views publish. */
data class CardNode(
    val className: String,
    val text: String,
    val description: String,
    val id: String,
    val checkable: Boolean,
    val checked: Boolean,
    val visible: Boolean,
    val bounds: Rect,
    /** The window's kind (`AccessibilityWindowInfo.TYPE_*`) and its place in the stack, the highest drawn on top. */
    val window: Int,
    val layer: Int,
) {
    /** The words a person hears for it: a web node names itself in either field. */
    val label: String get() = text.ifEmpty { description }
}

/**
 * Reads the whole accessibility tree of every window, the nodes scrolled out of sight included. UiAutomator's selectors
 * match only nodes visible to the user, so a card body's rows that sit below the card's fold, or a checked state, read
 * here instead; a step that presses a node still finds it on the screen first.
 */
object CardNodes {
    private const val MOST_DEPTH = 120
    private const val MOST_SCROLLS = 16
    private const val SCROLL_SPEED = 1500
    private val CARD_PAGE: Pattern = Pattern.compile("card-card-.+")

    private fun automation(instrumentation: Instrumentation): UiAutomation {
        val automation = instrumentation.getUiAutomation(Configurator.getInstance().uiAutomationFlags)
        val info = automation.serviceInfo
        if (info.flags and AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS == 0) {
            info.flags = info.flags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS
            automation.serviceInfo = info
        }
        return automation
    }

    fun read(instrumentation: Instrumentation): List<CardNode> {
        val automation = automation(instrumentation)
        val windows = runCatching { automation.windows }.getOrDefault(emptyList())
        val roots = windows.mapNotNull { window -> window.root?.let { Triple(it, window.type, window.layer) } }
            .ifEmpty { listOfNotNull(automation.rootInActiveWindow?.let { Triple(it, AccessibilityWindowInfo.TYPE_APPLICATION, 0) }) }
        val nodes = mutableListOf<CardNode>()
        fun walk(node: AccessibilityNodeInfo?, window: Int, layer: Int, depth: Int) {
            if (node == null || depth > MOST_DEPTH) return
            val bounds = Rect().also(node::getBoundsInScreen)
            nodes += CardNode(
                node.className?.toString().orEmpty().substringAfterLast('.'), node.text?.toString().orEmpty(),
                node.contentDescription?.toString().orEmpty(), node.viewIdResourceName.orEmpty(), node.isCheckable,
                node.isChecked, node.isVisibleToUser, bounds, window, layer,
            )
            for (index in 0 until node.childCount) walk(node.getChild(index), window, layer, depth + 1)
        }
        roots.forEach { (root, type, layer) -> walk(root, type, layer, 0) }
        return nodes
    }

    /** The nodes of the app's window drawn on top: a cover or sheet while one shows, Home otherwise. */
    fun topmost(instrumentation: Instrumentation): List<CardNode> {
        val nodes = read(instrumentation).filter { it.window == AccessibilityWindowInfo.TYPE_APPLICATION }
        val top = nodes.maxOfOrNull { it.layer } ?: return emptyList()
        return nodes.filter { it.layer == top }
    }

    /** The bounds of the input method's window while a keyboard shows, or null. */
    fun keyboard(instrumentation: Instrumentation): Rect? =
        runCatching { automation(instrumentation).windows }.getOrDefault(emptyList())
            .firstOrNull { it.type == AccessibilityWindowInfo.TYPE_INPUT_METHOD }
            ?.let { window -> Rect().also(window::getBoundsInScreen) }

    /** One line a node that names something, for a failure's message and the run's log. */
    fun describe(nodes: List<CardNode>): String = nodes
        .filter { it.label.isNotEmpty() || it.id.isNotEmpty() || it.checkable }
        .joinToString("\n") { node ->
            val state = if (node.checkable) (if (node.checked) "checked" else "unchecked") else ""
            "${node.layer} | ${node.id} | ${node.text} | ${node.description} | ${node.className} | $state | ${if (node.visible) "" else "hidden"} | ${node.bounds.toShortString()}"
        }

    /** Writes the whole tree to the run's log, which the failed run's report keeps beside the test's own failure. */
    fun log(instrumentation: Instrumentation, moment: String) {
        Log.i("journey", "--- $moment ---")
        describe(read(instrumentation)).lines().forEach { Log.i("journey", it) }
    }

    /** The bounds of the node with this tag, read wherever it sits, or null while it has none on the screen. */
    fun bounds(instrumentation: Instrumentation, id: String): Rect? =
        read(instrumentation).firstOrNull { it.id == id }?.bounds?.takeUnless { it.isEmpty }

    /**
     * Scrolls the shown card, the row's card page most of the screen shows, until `where` names bounds inside it, as the
     * iPhone's `reveal` does, and answers them, or null when the card never shows them. Unknown bounds scroll on down,
     * then back up.
     */
    fun reveal(device: UiDevice, where: () -> Rect?): Rect? {
        var downward = true
        repeat(MOST_SCROLLS) {
            val page = device.findObjects(By.res(CARD_PAGE)).maxByOrNull { runCatching { it.visibleBounds.width() }.getOrDefault(0) }
                ?: return where()
            val frame = page.visibleBounds
            val target = where()?.takeUnless { it.isEmpty }
            if (target != null && target.top >= frame.top && target.bottom <= frame.bottom) return target
            val direction = when {
                target == null -> if (downward) Direction.DOWN else Direction.UP
                target.top < frame.top -> Direction.UP
                else -> Direction.DOWN
            }
            page.setGestureMarginPercentage(0.2f)
            val more = page.scroll(direction, 0.3f, SCROLL_SPEED)
            if (!more && target == null) downward = !downward
            device.waitForIdle()
        }
        return where()?.takeUnless { it.isEmpty }
    }

    /** Reads `test` until it holds or `timeout` passes; a read that throws, as a node redrawn under it does, reads false. */
    fun waitUntil(timeout: Long, test: () -> Boolean): Boolean {
        val deadline = SystemClock.uptimeMillis() + timeout
        while (SystemClock.uptimeMillis() < deadline) {
            if (runCatching(test).getOrDefault(false)) return true
            SystemClock.sleep(200)
        }
        return runCatching(test).getOrDefault(false)
    }

    /** The screen as it is drawn now, or null when the system gives no picture. */
    fun screen(instrumentation: Instrumentation): android.graphics.Bitmap? = automation(instrumentation).takeScreenshot()

    /** The whole tree, nodes below the card's fold included, for a failure's message. */
    fun tree(instrumentation: Instrumentation): String = describe(read(instrumentation)).take(12_000)
}
