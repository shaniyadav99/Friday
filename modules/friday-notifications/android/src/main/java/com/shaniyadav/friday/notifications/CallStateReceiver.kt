package com.shaniyadav.friday.notifications

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.telephony.TelephonyManager
import org.json.JSONObject

/**
 * Listens for phone call state changes (RINGING / OFFHOOK / IDLE), announces incoming
 * callers by contact name + relationship hint, and records missed/answered calls.
 */
class CallStateReceiver : BroadcastReceiver() {

  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != TelephonyManager.ACTION_PHONE_STATE_CHANGED) return
    val state = intent.getStringExtra(TelephonyManager.EXTRA_STATE) ?: return
    @Suppress("DEPRECATION")
    val incomingNumber = intent.getStringExtra(TelephonyManager.EXTRA_INCOMING_NUMBER)?.trim().orEmpty()
    val now = System.currentTimeMillis()

    val prev = NotificationStore.getLastCallTracker(context)

    when (state) {
      TelephonyManager.EXTRA_STATE_RINGING -> {
        val number = incomingNumber.ifEmpty { prev.number }
        val contactName = PhoneHelper.resolveContactName(context, number).orEmpty()
        val hint = NotificationStore.findPersonHint(context, contactName.ifEmpty { number })
        val displayName = contactName.ifEmpty { hint?.name.orEmpty() }

        // Android fires PHONE_STATE twice on some devices (first without number, then with number).
        val isDuplicateRing = prev.state == TelephonyManager.EXTRA_STATE_RINGING &&
          (now - prev.at) < 4000 &&
          (displayName.isEmpty() || displayName == prev.name)

        NotificationStore.setLastCallTracker(
          context,
          TelephonyManager.EXTRA_STATE_RINGING,
          number,
          displayName.ifEmpty { prev.name },
          now,
        )

        if (!isDuplicateRing && (number.isNotEmpty() || prev.state != TelephonyManager.EXTRA_STATE_RINGING)) {
          val label = when {
            displayName.isNotEmpty() && hint?.relationship?.isNotEmpty() == true ->
              "$displayName (${hint.relationship})"
            displayName.isNotEmpty() -> displayName
            number.isNotEmpty() -> number
            else -> "an unknown caller"
          }

          val boss = NotificationStore.getBossName(context)
          if (NotificationStore.getAnnounceCalls(context) && !NotificationStore.isQuietNow(context)) {
            val prefix = if (hint?.priority == "vip") "$boss, important call" else "$boss,"
            val msg = if (hint?.priority == "vip") "$prefix from $label" else "$prefix $label is calling"
            FridaySpeaker.suppressWake(3500L)
            FridaySpeaker.speak(context, msg)
            FridayOverlayIsland.show(context, "alert", msg, autoHideMs = 6000L)
          }

          val event = JSONObject()
            .put("id", "call|ring|$now|${number.ifEmpty { label }}")
            .put("number", number)
            .put("name", displayName)
            .put("callType", "incoming")
            .put("timestamp", now)
          NotificationStore.addCall(context, event)
          FridayNotificationsModule.instance?.notifyCallEvent("incoming", displayName.ifEmpty { number })
        }
      }

      TelephonyManager.EXTRA_STATE_OFFHOOK -> {
        val number = incomingNumber.ifEmpty { prev.number }
        val name = prev.name.ifEmpty { PhoneHelper.resolveContactName(context, number).orEmpty() }
        if (prev.state == TelephonyManager.EXTRA_STATE_RINGING) {
          val event = JSONObject()
            .put("id", "call|answered|$now|${number.ifEmpty { name }}")
            .put("number", number)
            .put("name", name)
            .put("callType", "answered")
            .put("timestamp", now)
          NotificationStore.addCall(context, event)
          FridayNotificationsModule.instance?.notifyCallEvent("answered", name.ifEmpty { number })
        }
        NotificationStore.setLastCallTracker(context, TelephonyManager.EXTRA_STATE_OFFHOOK, number, name, now)
      }

      TelephonyManager.EXTRA_STATE_IDLE -> {
        if (prev.state == TelephonyManager.EXTRA_STATE_RINGING) {
          val who = prev.name.ifEmpty { prev.number }.ifEmpty { "Unknown caller" }
          val event = JSONObject()
            .put("id", "call|missed|$now|${prev.number.ifEmpty { who }}")
            .put("number", prev.number)
            .put("name", prev.name)
            .put("callType", "missed")
            .put("timestamp", now)
          NotificationStore.addCall(context, event)
          FridayNotificationsModule.instance?.notifyCallEvent("missed", who)
          if (NotificationStore.getAnnounceCalls(context) && !NotificationStore.isQuietNow(context)) {
            val boss = NotificationStore.getBossName(context)
            val msg = "$boss, missed call from $who"
            FridaySpeaker.suppressWake(3000L)
            FridaySpeaker.speak(context, msg)
            FridayOverlayIsland.show(context, "alert", msg, autoHideMs = 5000L)
          }
        }
        NotificationStore.setLastCallTracker(context, TelephonyManager.EXTRA_STATE_IDLE, "", "", now)
      }
    }
  }
}
