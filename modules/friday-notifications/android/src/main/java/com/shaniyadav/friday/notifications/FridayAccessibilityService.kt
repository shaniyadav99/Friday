package com.shaniyadav.friday.notifications

import android.accessibilityservice.AccessibilityService
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo

/**
 * Optional cross-app screen reader/controller (strictly excludes payment/banking apps and passwords).
 */
class FridayAccessibilityService : AccessibilityService() {

  companion object {
    @Volatile
    var instance: FridayAccessibilityService? = null
      private set
  }

  private enum class PendingWaAction { NONE, SEND, VOICE_CALL, VIDEO_CALL }

  @Volatile private var pendingAction = PendingWaAction.NONE
  @Volatile private var pendingActionUntil = 0L
  private val main = Handler(Looper.getMainLooper())

  override fun onServiceConnected() {
    super.onServiceConnected()
    instance = this
  }

  override fun onDestroy() {
    if (instance === this) instance = null
    super.onDestroy()
  }

  private fun scheduleWhatsAppAction(action: PendingWaAction, windowMs: Long = 6000L) {
    pendingAction = action
    pendingActionUntil = System.currentTimeMillis() + windowMs
    listOf(650L, 1300L, 2200L).forEach { delay ->
      main.postDelayed({ tryPendingWhatsAppAction() }, delay)
    }
  }

  fun armWhatsAppAutoSend() = scheduleWhatsAppAction(PendingWaAction.SEND)

  fun armWhatsAppAutoCall(video: Boolean) =
    scheduleWhatsAppAction(if (video) PendingWaAction.VIDEO_CALL else PendingWaAction.VOICE_CALL)

  override fun onAccessibilityEvent(event: AccessibilityEvent?) {
    if (pendingAction == PendingWaAction.NONE || System.currentTimeMillis() > pendingActionUntil) return
    val pkg = event?.packageName?.toString().orEmpty()
    if (pkg == "com.whatsapp" || pkg == "com.whatsapp.w4b") {
      tryPendingWhatsAppAction()
    }
  }

  override fun onInterrupt() {}

  private fun tryPendingWhatsAppAction() {
    val action = pendingAction
    if (action == PendingWaAction.NONE || System.currentTimeMillis() > pendingActionUntil) return
    val root = rootInActiveWindow ?: return
    val pkg = root.packageName?.toString().orEmpty()
    if (pkg != "com.whatsapp" && pkg != "com.whatsapp.w4b") return

    val target = when (action) {
      PendingWaAction.SEND ->
        root.findAccessibilityNodeInfosByViewId("$pkg:id/send").firstOrNull { it.isClickable && it.isEnabled }
          ?: findClickableByLabel(root, "send")
      PendingWaAction.VOICE_CALL ->
        findClickableByLabel(root, "voice call") ?: findClickableByLabel(root, "call")
      PendingWaAction.VIDEO_CALL ->
        findClickableByLabel(root, "video call")
      PendingWaAction.NONE -> null
    }
    if (target != null && target.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
      pendingAction = PendingWaAction.NONE
      pendingActionUntil = 0L
    }
  }

  fun readScreenSummary(maxLines: Int = 40): Map<String, Any> {
    val root = rootInActiveWindow ?: return mapOf("ok" to false, "error" to "No active screen available.")
    val pkg = root.packageName?.toString().orEmpty()
    if (NotificationStore.isPackageExcluded(this, pkg)) {
      return mapOf("ok" to false, "error" to "Screen reading is blocked on payment or excluded apps.")
    }
    val lines = mutableListOf<String>()
    collectText(root, lines, maxLines)
    return mapOf(
      "ok" to true,
      "package" to pkg,
      "lines" to lines,
    )
  }

  fun typeText(text: String): Boolean {
    val root = rootInActiveWindow ?: return false
    val pkg = root.packageName?.toString().orEmpty()
    if (NotificationStore.isPackageExcluded(this, pkg)) return false

    val editable = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)?.takeIf { it.isEditable }
      ?: findFirstEditable(root)
      ?: return false
    val args = Bundle().apply {
      putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
    }
    return editable.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
  }

  fun clickByText(query: String): Boolean {
    val root = rootInActiveWindow ?: return false
    val pkg = root.packageName?.toString().orEmpty()
    if (NotificationStore.isPackageExcluded(this, pkg)) return false

    val nodes = root.findAccessibilityNodeInfosByText(query)
    for (node in nodes) {
      var target: AccessibilityNodeInfo? = node
      while (target != null) {
        if (target.isClickable) return target.performAction(AccessibilityNodeInfo.ACTION_CLICK)
        target = target.parent
      }
    }
    val byDesc = findClickableByLabel(root, query.trim().lowercase())
    return byDesc?.performAction(AccessibilityNodeInfo.ACTION_CLICK) ?: false
  }

  fun performNavAction(action: String): Boolean {
    val code = when (action.lowercase()) {
      "back" -> GLOBAL_ACTION_BACK
      "home" -> GLOBAL_ACTION_HOME
      "recents" -> GLOBAL_ACTION_RECENTS
      "notifications" -> GLOBAL_ACTION_NOTIFICATIONS
      else -> return false
    }
    return performGlobalAction(code)
  }

  private fun findFirstEditable(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
    if (node == null) return null
    if (node.isEditable && !node.isPassword) return node
    for (i in 0 until node.childCount) {
      val hit = findFirstEditable(node.getChild(i))
      if (hit != null) return hit
    }
    return null
  }

  private fun findClickableByLabel(node: AccessibilityNodeInfo?, queryLower: String): AccessibilityNodeInfo? {
    if (node == null) return null
    val txt = node.text?.toString()?.lowercase().orEmpty()
    val desc = node.contentDescription?.toString()?.lowercase().orEmpty()
    if ((txt == queryLower || desc == queryLower || desc.contains(queryLower)) && !node.isPassword) {
      var cur: AccessibilityNodeInfo? = node
      while (cur != null) {
        if (cur.isClickable && cur.isEnabled) return cur
        cur = cur.parent
      }
    }
    for (i in 0 until node.childCount) {
      val hit = findClickableByLabel(node.getChild(i), queryLower)
      if (hit != null) return hit
    }
    return null
  }

  private fun collectText(node: AccessibilityNodeInfo?, out: MutableList<String>, maxLines: Int) {
    if (node == null || out.size >= maxLines) return
    if (!node.isPassword) {
      val txt = (node.text ?: node.contentDescription)?.toString()?.trim().orEmpty()
      if (txt.isNotEmpty() && (out.isEmpty() || out.last() != txt)) {
        out.add(txt.take(180))
      }
    }
    for (i in 0 until node.childCount) {
      if (out.size >= maxLines) break
      collectText(node.getChild(i), out, maxLines)
    }
  }
}
