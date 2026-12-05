package com.shaniyadav.friday.notifications

import android.app.Notification
import android.app.RemoteInput
import android.content.Intent
import android.os.Bundle
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.speech.tts.TextToSpeech
import android.util.Log
import androidx.core.app.NotificationCompat
import org.json.JSONObject
import java.util.Locale

/**
 * Receives every notification posted on the phone (once the user grants Notification access),
 * keeps only chat messages from allowed apps, stores them, and can send quick replies.
 */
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
  }

  private var tts: TextToSpeech? = null
  private var ttsReady = false

  override fun onListenerConnected() {
    super.onListenerConnected()
    instance = this
    Log.i(TAG, "listener connected")
  }

  override fun onListenerDisconnected() {
    if (instance === this) instance = null
    super.onListenerDisconnected()
  }

  override fun onDestroy() {
    if (instance === this) instance = null
    tts?.shutdown()
    tts = null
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
    if (!NotificationStore.isAllowed(this, pkg)) return

    val n = sbn.notification
    // Skip "5 new messages" group summaries and ongoing ones like "WhatsApp Web is active".
    if (n.flags and Notification.FLAG_GROUP_SUMMARY != 0) return
    if (n.flags and Notification.FLAG_ONGOING_EVENT != 0) return

    val extras = n.extras
    val canReply = findReplyAction(n) != null
    val style = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(n)
    var added = 0
    var lastSender = ""

    if (style != null && style.messages.isNotEmpty()) {
      val me = style.user.name?.toString()
      val conversation = style.conversationTitle?.toString()
        ?: extras.getCharSequence(Notification.EXTRA_TITLE)?.toString().orEmpty()
      for (m in style.messages) {
        val sender = m.person?.name?.toString() ?: continue // null person = sent by the user
        if (sender == me) continue
        val text = m.text?.toString()?.trim().orEmpty()
        if (text.isEmpty()) continue
        if (store(sbn, pkg, conversation.ifEmpty { sender }, sender, text, style.isGroupConversation, m.timestamp, canReply)) {
          added++
          lastSender = sender
        }
      }
    } else {
      val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString().orEmpty()
      val text = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()?.trim().orEmpty()
      if (title.isEmpty() || text.isEmpty()) return
      if (store(sbn, pkg, title, title, text, false, sbn.postTime, canReply)) {
        added++
        lastSender = title
      }
    }

    if (added > 0) {
      FridayNotificationsModule.instance?.notifyNewMessages(added)
      if (NotificationStore.getAnnounce(this)) {
        speak("${APP_NAMES[pkg] ?: "New"} message from $lastSender")
      }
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

  /**
   * Sends [text] through the notification's quick-reply action (like replying from the
   * notification shade). Only works while that notification is still showing.
   */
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

  private fun speak(text: String) {
    val engine = tts
    if (engine != null && ttsReady) {
      engine.speak(text, TextToSpeech.QUEUE_ADD, null, "friday-${System.currentTimeMillis()}")
      return
    }
    if (engine == null) {
      tts = TextToSpeech(applicationContext) { status ->
        ttsReady = status == TextToSpeech.SUCCESS
        if (ttsReady) {
          tts?.language = Locale.getDefault()
          tts?.speak(text, TextToSpeech.QUEUE_ADD, null, "friday-first")
        }
      }
    }
  }
}
