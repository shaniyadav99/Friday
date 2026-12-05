package com.shaniyadav.friday.notifications

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class ReminderReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val reminderId = intent.getIntExtra("reminderId", 1001)
    val title = intent.getStringExtra("title") ?: "FRIDAY Reminder"
    val body = intent.getStringExtra("body") ?: title
    PhoneHelper.postReminderNotification(context, reminderId, title, body)
    if (NotificationStore.getAnnounce(context)) {
      FridaySpeaker.speak(context, "Reminder: $body")
    }
  }
}
