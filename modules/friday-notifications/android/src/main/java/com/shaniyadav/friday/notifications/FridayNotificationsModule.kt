package com.shaniyadav.friday.notifications

import android.Manifest
import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.runBlocking

class FridayNotificationsModule : Module() {

  companion object {
    @Volatile
    var instance: FridayNotificationsModule? = null
      private set
  }

  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  private var speechHelper: SpeechHelper? = null
  private var pendingHealthPromise: Promise? = null
  private val REQ_HEALTH_PERMS = 9102

  fun notifyNewMessages(count: Int) {
    try {
      sendEvent("onMessages", mapOf("count" to count))
    } catch (_: Exception) {
    }
  }

  fun notifyCallEvent(callType: String, who: String) {
    try {
      sendEvent("onCalls", mapOf("callType" to callType, "who" to who))
    } catch (_: Exception) {
    }
  }

  fun notifyPhoneEvent(count: Int) {
    try {
      sendEvent("onPhoneEvents", mapOf("count" to count))
    } catch (_: Exception) {
    }
  }

  fun notifyWakeAudio(base64Wav: String, voiceMatchPct: Int) {
    try {
      sendEvent("onWakeAudio", mapOf("base64Wav" to base64Wav, "voiceMatchPct" to voiceMatchPct))
    } catch (_: Exception) {
    }
  }

  fun notifyWakeState(phase: String) {
    try {
      sendEvent("onWakeState", mapOf("phase" to phase))
    } catch (_: Exception) {
    }
  }

  fun notifyTtsDone() {
    try {
      sendEvent("onTtsDone", emptyMap<String, Any>())
    } catch (_: Exception) {
    }
  }

  override fun definition() = ModuleDefinition {
    Name("FridayNotifications")

    Events("onMessages", "onCalls", "onPhoneEvents", "onSpeechAudio", "onSpeechError", "onWakeAudio", "onWakeState", "onTtsDone")

    OnCreate {
      instance = this@FridayNotificationsModule
      speechHelper = SpeechHelper(
        context,
        onAudio = { base64Wav, voiceMatchPct, durationMs ->
          try {
            sendEvent(
              "onSpeechAudio",
              mapOf(
                "base64Wav" to base64Wav,
                "voiceMatchPct" to voiceMatchPct,
                "durationMs" to durationMs,
              ),
            )
          } catch (_: Exception) {
          }
        },
        onErr = { msg ->
          try {
            sendEvent("onSpeechError", mapOf("message" to msg))
          } catch (_: Exception) {
          }
        },
      )
    }

    OnDestroy {
      speechHelper?.stop()
      speechHelper = null
      pendingHealthPromise = null
      if (instance === this@FridayNotificationsModule) instance = null
    }

    OnActivityResult { _, payload ->
      if (payload.requestCode == REQ_HEALTH_PERMS) {
        val promise = pendingHealthPromise
        pendingHealthPromise = null
        if (promise != null) {
          val status = runBlocking { HealthConnectHelper.getStatus(context) }
          promise.resolve(status)
        }
      }
    }

    Function("isPermissionGranted") {
      NotificationManagerCompat.getEnabledListenerPackages(context).contains(context.packageName)
    }

    Function("isListenerConnected") {
      FridayNotificationListener.instance != null
    }

    Function("getPermissionStatuses") {
      val postNotif = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        PhoneHelper.hasPermission(context, Manifest.permission.POST_NOTIFICATIONS)
      } else {
        true
      }
      mapOf(
        "notificationAccess" to NotificationManagerCompat.getEnabledListenerPackages(context).contains(context.packageName),
        "listenerConnected" to (FridayNotificationListener.instance != null),
        "phoneState" to PhoneHelper.hasPermission(context, Manifest.permission.READ_PHONE_STATE),
        "callLog" to PhoneHelper.hasPermission(context, Manifest.permission.READ_CALL_LOG),
        "contacts" to PhoneHelper.hasPermission(context, Manifest.permission.READ_CONTACTS),
        "callPhone" to PhoneHelper.hasPermission(context, Manifest.permission.CALL_PHONE),
        "recordAudio" to PhoneHelper.hasPermission(context, Manifest.permission.RECORD_AUDIO),
        "postNotifications" to postNotif,
        "overlay" to FridayOverlayIsland.canDraw(context),
        "accessibility" to (FridayAccessibilityService.instance != null),
        "usageStats" to PhoneHelper.hasUsageStatsPermission(context),
      )
    }

    Function("openUsageAccessSettings") {
      val intent = Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      context.startActivity(intent)
    }

    AsyncFunction("drainActivityEvents") {
      NotificationStore.drainActivityEvents(context)
    }

    AsyncFunction("getNewAppOpenEvents") {
      PhoneHelper.getNewAppOpenEvents(context)
    }

    Function("postBrainNotification") { id: Int, title: String, body: String, urgent: Boolean ->
      PhoneHelper.postBrainOutboxNotification(context, id, title, body, urgent)
    }

    Function("scheduleBrainSync") {
      BrainSyncWorker.schedule(context)
      true
    }

    Function("cancelBrainSync") {
      BrainSyncWorker.cancel(context)
      true
    }

    AsyncFunction("getHealthConnectStatus") {
      runBlocking { HealthConnectHelper.getStatus(context) }
    }

    AsyncFunction("requestHealthConnectPermissions") { promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null) {
        promise.resolve(runBlocking { HealthConnectHelper.getStatus(context) })
        return@AsyncFunction
      }
      if (HealthConnectHelper.sdkStatus(context) != "available") {
        val play = Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=com.google.android.apps.healthdata"))
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
          context.startActivity(play)
        } catch (_: Exception) {
        }
        promise.resolve(runBlocking { HealthConnectHelper.getStatus(context) })
        return@AsyncFunction
      }
      try {
        pendingHealthPromise = promise
        val intent = HealthConnectHelper.createPermissionRequestIntent(context)
        activity.startActivityForResult(intent, REQ_HEALTH_PERMS)
      } catch (_: Exception) {
        pendingHealthPromise = null
        promise.resolve(runBlocking { HealthConnectHelper.getStatus(context) })
      }
    }

    Function("openHealthConnectSettings") {
      val intent = Intent("androidx.health.ACTION_HEALTH_CONNECT_SETTINGS")
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      try {
        context.startActivity(intent)
      } catch (_: Exception) {
        val fallback = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}"))
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(fallback)
      }
    }

    AsyncFunction("syncHealthConnectChanges") {
      runBlocking { HealthConnectHelper.syncChanges(context) }
    }

    Function("openAccessibilitySettings") {
      val intent = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      context.startActivity(intent)
    }

    Function("openApp") { query: String ->
      PhoneHelper.launchAppByName(context, query)
    }

    Function("muteWakeMinutes") { minutes: Int ->
      FridayForegroundService.muteForMinutes(context, minutes)
      FridayOverlayIsland.hide()
    }

    AsyncFunction("sendWhatsAppMessage") { phoneOrName: String, message: String ->
      PhoneHelper.sendWhatsAppMessage(context, phoneOrName, message)
    }

    Function("typeScreenText") { text: String ->
      FridayAccessibilityService.instance?.typeText(text) ?: false
    }

    Function("readCurrentScreen") {
      val svc = FridayAccessibilityService.instance
        ?: return@Function mapOf("ok" to false, "error" to "Accessibility Screen Control is not enabled yet.")
      svc.readScreenSummary()
    }

    Function("clickScreenText") { query: String ->
      FridayAccessibilityService.instance?.clickByText(query) ?: false
    }

    Function("performScreenAction") { action: String ->
      FridayAccessibilityService.instance?.performNavAction(action) ?: false
    }

    Function("openOverlaySettings") {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        val intent = Intent(
          Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
          Uri.parse("package:${context.packageName}"),
        ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
      }
    }

    Function("showIsland") { mode: String, message: String, autoHideMs: Double ->
      FridayOverlayIsland.show(context, mode, message, autoHideMs.toLong())
    }

    Function("hideIsland") {
      FridayOverlayIsland.hide()
    }

    Function("openPermissionSettings") {
      val intent = Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      context.startActivity(intent)
    }

    Function("getAllowedApps") { NotificationStore.getAllowedApps(context).toList() }
    Function("setAllowedApps") { apps: List<String> -> NotificationStore.setAllowedApps(context, apps) }

    Function("getAnnounce") { NotificationStore.getAnnounce(context) }
    Function("setAnnounce") { on: Boolean -> NotificationStore.setAnnounce(context, on) }

    Function("getAnnounceMode") { NotificationStore.getAnnounceMode(context) }
    Function("setAnnounceMode") { mode: String -> NotificationStore.setAnnounceMode(context, mode) }

    Function("getAnnounceCalls") { NotificationStore.getAnnounceCalls(context) }
    Function("setAnnounceCalls") { on: Boolean -> NotificationStore.setAnnounceCalls(context, on) }

    Function("getAnnounceEvents") { NotificationStore.getAnnounceEvents(context) }
    Function("setAnnounceEvents") { on: Boolean -> NotificationStore.setAnnounceEvents(context, on) }

    Function("getReadPhoneEvents") { NotificationStore.getReadPhoneEvents(context) }
    Function("setReadPhoneEvents") { on: Boolean -> NotificationStore.setReadPhoneEvents(context, on) }

    Function("getExcludePayments") { NotificationStore.getExcludePayments(context) }
    Function("setExcludePayments") { on: Boolean -> NotificationStore.setExcludePayments(context, on) }

    Function("getExcludedApps") { NotificationStore.getExcludedApps(context).toList() }
    Function("setExcludedApps") { apps: List<String> -> NotificationStore.setExcludedApps(context, apps) }

    Function("getBossName") { NotificationStore.getBossName(context) }
    Function("setBossName") { name: String -> NotificationStore.setBossName(context, name) }

    Function("getWakeEnabled") { NotificationStore.getWakeEnabled(context) }
    Function("setWakeEnabled") { on: Boolean ->
      NotificationStore.setWakeEnabled(context, on)
      if (FridayForegroundService.isRunning) {
        FridayForegroundService.start(context)
      }
    }

    Function("startBackgroundService") {
      FridayForegroundService.start(context)
      true
    }

    Function("stopBackgroundService") {
      FridayForegroundService.stop(context)
      true
    }

    Function("isBackgroundServiceRunning") {
      FridayForegroundService.isRunning
    }

    Function("isIgnoringBatteryOptimizations") {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        val pm = context.getSystemService(Context.POWER_SERVICE) as PowerManager
        pm.isIgnoringBatteryOptimizations(context.packageName)
      } else {
        true
      }
    }

    Function("openBatteryOptimizationSettings") {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS)
          .setData(Uri.parse("package:${context.packageName}"))
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
      }
    }

    Function("getVoiceProfile") {
      val p = VoicePrintHelper.getProfile(context)
      if (p == null) null
      else mapOf("enrolled" to p.enrolled, "pitchHz" to p.pitchHz, "createdAt" to p.createdAt.toDouble())
    }

    AsyncFunction("enrollVoiceSample") { durationMs: Int, promise: Promise ->
      VoicePrintHelper.enrollSampleAsync(context, durationMs) { ok, message, profile ->
        promise.resolve(
          mapOf(
            "ok" to ok,
            "message" to message,
            "pitchHz" to (profile?.pitchHz ?: 0.0),
          ),
        )
      }
    }

    AsyncFunction("getInstalledApps") {
      PhoneHelper.listUserApps(context)
    }

    Function("speakText") { text: String ->
      FridaySpeaker.speak(context, text)
    }

    Function("stopSpeaking") {
      FridaySpeaker.stop()
    }

    Function("syncPeopleHints") { peopleJson: String ->
      NotificationStore.setPeopleHints(context, peopleJson)
    }

    AsyncFunction("drainPending") { NotificationStore.drain(context) }
    AsyncFunction("drainCalls") { NotificationStore.drainCalls(context) }
    AsyncFunction("drainEvents") { NotificationStore.drainEvents(context) }

    AsyncFunction("getRecentCallLog") { limit: Int ->
      PhoneHelper.readRecentCallLog(context, limit)
    }

    AsyncFunction("searchContacts") { query: String ->
      PhoneHelper.searchContacts(context, query)
    }

    AsyncFunction("getContactHints") { limit: Int ->
      PhoneHelper.getContactHints(context, limit)
    }

    Function("dialNumber") { phone: String ->
      val clean = phone.trim()
      if (clean.isEmpty()) return@Function false
      val canCall = PhoneHelper.hasPermission(context, Manifest.permission.CALL_PHONE)
      val action = if (canCall) Intent.ACTION_CALL else Intent.ACTION_DIAL
      val intent = Intent(action, Uri.parse("tel:${Uri.encode(clean)}"))
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      context.startActivity(intent)
      true
    }

    AsyncFunction("placeWhatsAppCall") { phoneOrName: String, video: Boolean ->
      PhoneHelper.placeWhatsAppCall(context, phoneOrName, video)
    }

    Function("scheduleReminder") { id: Int, title: String, body: String, triggerAtMs: Double ->
      val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
      val intent = Intent(context, ReminderReceiver::class.java).apply {
        putExtra("reminderId", id)
        putExtra("title", title)
        putExtra("body", body)
      }
      val pi = PendingIntent.getBroadcast(
        context,
        id,
        intent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
      val at = triggerAtMs.toLong()
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !am.canScheduleExactAlarms()) {
        am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi)
      } else {
        am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi)
      }
      true
    }

    Function("cancelReminder") { id: Int ->
      val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
      val intent = Intent(context, ReminderReceiver::class.java)
      val pi = PendingIntent.getBroadcast(
        context,
        id,
        intent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
      am.cancel(pi)
    }

    Function("startListening") {
      if (!PhoneHelper.hasPermission(context, Manifest.permission.RECORD_AUDIO)) {
        return@Function false
      }
      speechHelper?.start() ?: false
    }

    Function("stopListening") {
      speechHelper?.stop()
    }

    AsyncFunction("reply") { key: String, text: String ->
      val listener = FridayNotificationListener.instance ?: return@AsyncFunction false
      listener.reply(key, text)
    }
  }
}
