package com.shaniyadav.friday.notifications

import android.app.Notification
import android.app.RemoteInput
import android.content.Intent
import android.os.Bundle
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.util.Log
import androidx.core.app.NotificationCompat
import org.json.JSONObject

class FridayNotificationListener : NotificationListenerService() {

  companion object {
    private const val TAG = "FridayNotifications"

    @Volatile
    var instance: FridayNotificationListener? = null
      private set

    private val APP_NAMES = mapOf(
      "com.whatsapp" to "WhatsApp",
      "com.whatsapp.w4b" to "WhatsApp Business",
      "com.google.android.apps.messaging" to "Messages",
      "com.samsung.android.messaging" to "Messages",
      "org.telegram.messenger" to "Telegram",
      "com.instagram.android" to "Instagram",
    )

    private val IGNORED_PACKAGES = setOf(
      "android",
      "com.android.systemui",
      "com.android.settings",
      "com.google.android.gms",
      "com.android.vending",
    )

    private val lastAppSpokenAt = mutableMapOf<String, Long>()
    private val lastChatSpokenAt = mutableMapOf<String, Long>()
  }

  override fun onListenerConnected() {
    super.onListenerConnected()
    instance = this
    Log.i(TAG, "listener connected")
    if (NotificationStore.getWakeEnabled(this) && !FridayForegroundService.isRunning) {
      try {
        FridayForegroundService.start(this)
      } catch (_: Exception) {
      }
    }
  }

  override fun onListenerDisconnected() {
    if (instance === this) instance = null
    super.onListenerDisconnected()
  }

  override fun onDestroy() {
    if (instance === this) instance = null
    super.onDestroy()
  }

  override fun onNotificationPosted(sbn: StatusBarNotification) {
    try {
      handle(sbn)
    } catch (e: Exception) {
      Log.w(TAG, "failed to read notification from ${sbn.packageName}", e)
    }
  }

  private fun handle(sbn: StatusBarNotification) {
    val pkg = sbn.packageName
    if (pkg == packageName) return

    val label = friendlyAppName(pkg)
    if (NotificationStore.isPackageExcluded(this, pkg, label)) return

    val n = sbn.notification
    if (n.flags and Notification.FLAG_GROUP_SUMMARY != 0) return
    if (n.flags and Notification.FLAG_ONGOING_EVENT != 0) return

    if (NotificationStore.isAllowed(this, pkg)) {
      handleChatMessage(sbn, pkg, n)
      return
    }

    if (!NotificationStore.getReadPhoneEvents(this) || IGNORED_PACKAGES.contains(pkg)) return
    if (n.category == Notification.CATEGORY_TRANSPORT || n.category == Notification.CATEGORY_PROGRESS) return
    handleGeneralEvent(sbn, pkg, label, n)
  }

  private fun handleChatMessage(sbn: StatusBarNotification, pkg: String, n: Notification) {
    val extras = n.extras
    val canReply = findReplyAction(n) != null
    val style = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(n)
    var added = 0
    var lastSender = ""
    var lastText = ""

    if (style != null && style.messages.isNotEmpty()) {
      val me = style.user.name?.toString()
      val conversation = style.conversationTitle?.toString()
        ?: extras.getCharSequence(Notification.EXTRA_TITLE)?.toString().orEmpty()
      for (m in style.messages) {
        val sender = m.person?.name?.toString() ?: continue
        if (sender == me) continue
        val text = m.text?.toString()?.trim().orEmpty()
        if (text.isEmpty()) continue
        if (store(sbn, pkg, conversation.ifEmpty { sender }, sender, text, style.isGroupConversation, m.timestamp, canReply)) {
          added++
          lastSender = sender
          lastText = text
        }
      }
    } else {
      val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString().orEmpty()
      val text = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()?.trim().orEmpty()
      if (title.isEmpty() || text.isEmpty()) return
      if (store(sbn, pkg, title, title, text, false, sbn.postTime, canReply)) {
        added++
        lastSender = title
        lastText = text
      }
    }

    if (added > 0) {
      FridayNotificationsModule.instance?.notifyNewMessages(added)
      val hint = NotificationStore.findPersonHint(this, lastSender)
      if (hint?.priority != "low" && NotificationStore.getAnnounce(this) && !NotificationStore.isQuietNow(this)) {
        val now = System.currentTimeMillis()
        val chatKey = "$pkg|$lastSender"
        val prevAt = lastChatSpokenAt[chatKey] ?: 0L
        if (now - prevAt >= 4000L) {
          lastChatSpokenAt[chatKey] = now
          val boss = NotificationStore.getBossName(this)
          val appLabel = APP_NAMES[pkg] ?: "Chat"
          val who = if (hint?.relationship?.isNotEmpty() == true) "$lastSender (${hint.relationship})" else lastSender
          val preview = lastText.take(100)
          val speech = if (NotificationStore.getAnnounceMode(this) == "sender") {
            "$boss, $appLabel message from $who"
          } else {
            "$boss, $who messaged on $appLabel: $preview"
          }
          FridaySpeaker.suppressWake(3000L)
          FridaySpeaker.speak(this, speech)
          FridayOverlayIsland.show(this, "alert", "$who ($appLabel): $preview", autoHideMs = 4500L)
        }
      }
    }
  }

  private fun handleGeneralEvent(sbn: StatusBarNotification, pkg: String, label: String, n: Notification) {
    val extras = n.extras
    val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim().orEmpty()
    val text = (extras.getCharSequence(Notification.EXTRA_BIG_TEXT)
      ?: extras.getCharSequence(Notification.EXTRA_TEXT))?.toString()?.trim().orEmpty()
    if (title.isEmpty() && text.isEmpty()) return

    val id = "evt|$pkg|${sbn.postTime}|${title.hashCode()}|${text.hashCode()}"
    val json = JSONObject()
      .put("id", id)
      .put("app", label)
      .put("title", title)
      .put("text", text.take(300))
      .put("category", n.category ?: "")
      .put("timestamp", sbn.postTime)
    if (NotificationStore.addEvent(this, json)) {
      FridayNotificationsModule.instance?.notifyPhoneEvent(1)
      if (NotificationStore.getAnnounceEvents(this) && !NotificationStore.isQuietNow(this)) {
        val now = System.currentTimeMillis()
        val lastAt = lastAppSpokenAt[pkg] ?: 0L
        if (now - lastAt >= 20_000L) {
          lastAppSpokenAt[pkg] = now
          val boss = NotificationStore.getBossName(this)
          val headline = title.ifEmpty { text.take(60) }
          FridaySpeaker.suppressWake(2500L)
          FridaySpeaker.speak(this, "$boss, notification from $label: $headline")
          FridayOverlayIsland.show(this, "alert", "$label: $headline", autoHideMs = 4000L)
        }
      }
    }
  }

  private fun friendlyAppName(pkg: String): String {
    return try {
      val info = packageManager.getApplicationInfo(pkg, 0)
      packageManager.getApplicationLabel(info).toString()
    } catch (_: Exception) {
      pkg
    }
  }

  private fun store(
    sbn: StatusBarNotification,
    pkg: String,
    conversation: String,
    sender: String,
    text: String,
    isGroup: Boolean,
    timestamp: Long,
    canReply: Boolean,
  ): Boolean {
    val id = "$pkg|$conversation|$sender|$timestamp|${text.hashCode()}"
    val json = JSONObject()
      .put("id", id)
      .put("key", sbn.key)
      .put("app", pkg)
      .put("conversation", conversation)
      .put("sender", sender)
      .put("text", text)
      .put("isGroup", isGroup)
      .put("timestamp", timestamp)
      .put("canReply", canReply)
    return NotificationStore.add(this, json)
  }

  private fun findReplyAction(n: Notification): Notification.Action? =
    n.actions?.firstOrNull { a -> a.remoteInputs?.isNotEmpty() == true }

  fun reply(key: String, text: String): Boolean {
    val sbn = activeNotifications?.firstOrNull { it.key == key } ?: return false
    val action = findReplyAction(sbn.notification) ?: return false
    val inputs = action.remoteInputs ?: return false
    val intent = Intent()
    val results = Bundle()
    for (input in inputs) results.putCharSequence(input.resultKey, text)
    RemoteInput.addResultsToIntent(inputs, intent, results)
    return try {
      action.actionIntent.send(this, 0, intent)
      true
    } catch (e: Exception) {
      Log.w(TAG, "reply failed", e)
      false
    }
  }
}
