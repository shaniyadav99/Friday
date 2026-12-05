package com.shaniyadav.friday.notifications

import android.content.Context
import android.content.Intent
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** JS bridge: permission status, reading captured messages, sending quick replies. */
class FridayNotificationsModule : Module() {

  companion object {
    @Volatile
    var instance: FridayNotificationsModule? = null
      private set
  }

  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  /** Called by the listener service when new messages were stored. */
  fun notifyNewMessages(count: Int) {
    try {
      sendEvent("onMessages", mapOf("count" to count))
    } catch (_: Exception) {
      // JS not ready; messages stay in the store until drained.
    }
  }

  override fun definition() = ModuleDefinition {
    Name("FridayNotifications")

    Events("onMessages")

    OnCreate {
      instance = this@FridayNotificationsModule
    }

    OnDestroy {
      if (instance === this@FridayNotificationsModule) instance = null
    }

    Function("isPermissionGranted") {
      NotificationManagerCompat.getEnabledListenerPackages(context).contains(context.packageName)
    }

    Function("isListenerConnected") {
      FridayNotificationListener.instance != null
    }

    Function("openPermissionSettings") {
      val intent = Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      context.startActivity(intent)
    }

    Function("getAllowedApps") {
      NotificationStore.getAllowedApps(context).toList()
    }

    Function("setAllowedApps") { apps: List<String> ->
      NotificationStore.setAllowedApps(context, apps)
    }

    Function("getAnnounce") {
      NotificationStore.getAnnounce(context)
    }

    Function("setAnnounce") { on: Boolean ->
      NotificationStore.setAnnounce(context, on)
    }

    AsyncFunction("drainPending") {
      NotificationStore.drain(context)
    }

    AsyncFunction("reply") { key: String, text: String ->
      val listener = FridayNotificationListener.instance ?: return@AsyncFunction false
      listener.reply(key, text)
    }
  }
}
