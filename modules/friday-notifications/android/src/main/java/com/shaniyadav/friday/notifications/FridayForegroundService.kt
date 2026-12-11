package com.shaniyadav.friday.notifications

import android.Manifest
import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.media.AudioRecord
import android.os.Build
import android.os.IBinder
import android.os.SystemClock
import android.util.Base64
import android.util.Log
import androidx.core.app.NotificationCompat
import java.io.File
import kotlin.concurrent.thread
import kotlin.math.sqrt

/**
 * Keeps FRIDAY active in background with adaptive noise-floor VAD so voice onset
 * and end-of-speech trigger fast without looping or clipping.
 */
class FridayForegroundService : Service() {

  companion object {
    const val CHANNEL_ID = "friday_assistant_bg"
    const val NOTIF_ID = 7001
    const val ACTION_START = "com.shaniyadav.friday.START_BG"
    const val ACTION_STOP = "com.shaniyadav.friday.STOP_BG"

    @Volatile
    var isRunning = false
      private set

    @Volatile
    var micPaused = false
      private set

    @Volatile
    private var wakeMicStreaming = false

    private val preRollLock = Any()
    private val sharedPreRoll = ShortArray(6 * 1024) // ~384ms @ 16kHz
    @Volatile private var sharedPreIdx = 0
    @Volatile private var sharedPreUpdatedAt = 0L

    fun setMicPaused(paused: Boolean) {
      micPaused = paused
    }

    /** Returns up to ~384ms of audio captured right before the mic was paused so orb taps never clip first syllables. */
    fun consumeRecentPreRoll(maxSamples: Int = 6 * 1024): ShortArray {
      synchronized(preRollLock) {
        if (System.currentTimeMillis() - sharedPreUpdatedAt > 900L) return ShortArray(0)
        val n = minOf(maxSamples, sharedPreRoll.size)
        val out = ShortArray(n)
        val start = (sharedPreIdx - n + sharedPreRoll.size) % sharedPreRoll.size
        for (i in 0 until n) {
          out[i] = sharedPreRoll[(start + i) % sharedPreRoll.size]
        }
        sharedPreUpdatedAt = 0L
        return out
      }
    }

    /** Pauses the wake listener and waits briefly for its AudioRecord to stop streaming. */
    fun pauseMicAndAwait(timeoutMs: Long = 350L) {
      micPaused = true
      val deadline = System.currentTimeMillis() + timeoutMs
      while (wakeMicStreaming && System.currentTimeMillis() < deadline) {
        try {
          Thread.sleep(15)
        } catch (_: InterruptedException) {
          break
        }
      }
    }

    fun muteForMinutes(ctx: Context, minutes: Int) {
      NotificationStore.setQuietMinutes(ctx, minutes)
    }

    fun start(ctx: Context) {
      val i = Intent(ctx, FridayForegroundService::class.java).setAction(ACTION_START)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ctx.startForegroundService(i)
      else ctx.startService(i)
    }

    fun stop(ctx: Context) {
      ctx.startService(Intent(ctx, FridayForegroundService::class.java).setAction(ACTION_STOP))
    }
  }

  @Volatile private var wakeLoopActive = false
  private var screenReceiver: BroadcastReceiver? = null

  override fun onCreate() {
    super.onCreate()
    val receiver = object : BroadcastReceiver() {
      override fun onReceive(ctx: Context, intent: Intent) {
        val now = System.currentTimeMillis()
        when (intent.action) {
          Intent.ACTION_SCREEN_ON -> NotificationStore.addActivityEvent(ctx, "screen_on", now)
          Intent.ACTION_USER_PRESENT -> NotificationStore.addActivityEvent(ctx, "unlock", now)
        }
      }
    }
    val filter = IntentFilter().apply {
      addAction(Intent.ACTION_SCREEN_ON)
      addAction(Intent.ACTION_USER_PRESENT)
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
    } else {
      registerReceiver(receiver, filter)
    }
    screenReceiver = receiver
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_STOP) {
      wakeLoopActive = false
      isRunning = false
      stopForeground(STOP_FOREGROUND_REMOVE)
      stopSelf()
      return START_NOT_STICKY
    }

    ensureChannel()
    val wantWake = NotificationStore.getWakeEnabled(this) &&
      PhoneHelper.hasPermission(this, Manifest.permission.RECORD_AUDIO)

    val launch = packageManager.getLaunchIntentForPackage(packageName)
    val pi = launch?.let {
      PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }
    val subText = if (wantWake) {
      "Listening for \"FRIDAY\" & watching calls/messages"
    } else {
      "Watching calls, messages & phone alerts in background"
    }
    val notif = NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(applicationInfo.icon)
      .setContentTitle("FRIDAY is active")
      .setContentText(subText)
      .setOngoing(true)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .apply { if (pi != null) setContentIntent(pi) }
      .build()

    var micAllowed = wantWake
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      val type = if (wantWake) {
        ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
      } else {
        ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
      }
      try {
        startForeground(NOTIF_ID, notif, type)
      } catch (_: SecurityException) {
        micAllowed = false
        startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
      }
    } else {
      startForeground(NOTIF_ID, notif)
    }

    isRunning = true
    FridaySpeaker.warmUp(this)
    BrainSyncWorker.schedule(this)
    if (micAllowed) startWakeMonitor() else wakeLoopActive = false
    return START_STICKY
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    if (NotificationStore.getWakeEnabled(this) && PhoneHelper.hasPermission(this, Manifest.permission.RECORD_AUDIO)) {
      try {
        val restartIntent = Intent(applicationContext, FridayForegroundService::class.java).setAction(ACTION_START)
        val pi = PendingIntent.getForegroundService(
          applicationContext,
          7002,
          restartIntent,
          PendingIntent.FLAG_ONE_SHOT or PendingIntent.FLAG_IMMUTABLE,
        )
        val am = getSystemService(Context.ALARM_SERVICE) as AlarmManager
        am.set(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + 800L, pi)
      } catch (_: Exception) {
      }
    }
    super.onTaskRemoved(rootIntent)
  }

  override fun onDestroy() {
    wakeLoopActive = false
    isRunning = false
    screenReceiver?.let {
      try {
        unregisterReceiver(it)
      } catch (_: Exception) {
      }
    }
    screenReceiver = null
    super.onDestroy()
  }

  private fun ensureChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    val ch = NotificationChannel(CHANNEL_ID, "FRIDAY Background Assistant", NotificationManager.IMPORTANCE_LOW)
    nm.createNotificationChannel(ch)
  }

  private fun startWakeMonitor() {
    if (wakeLoopActive) return
    wakeLoopActive = true
    thread(start = true) {
      val rate = 16000
      var handle: PhoneHelper.VoiceRecorderHandle? = null
      try {
        handle = PhoneHelper.createVoiceRecorder(rate)
        val rec = handle?.record
        if (rec == null) {
          wakeLoopActive = false
          return@thread
        }

        val chunk = ShortArray(512) // 32ms frames for crisp Siri-like wake reaction
        val preRoll = ShortArray(7 * 1024) // ~448ms pre-roll before trigger
        var preIdx = 0
        var loudStreak = 0
        var noiseFloor = 160.0
        rec.startRecording()
        wakeMicStreaming = true
        var wasPaused = false

        while (wakeLoopActive) {
          if (micPaused || FridaySpeaker.isSpeakingNow() || NotificationStore.isQuietNow(this)) {
            if (!wasPaused) {
              wasPaused = true
              loudStreak = 0
              wakeMicStreaming = false
              try {
                rec.stop()
              } catch (_: Exception) {
              }
            }
            Thread.sleep(35)
            continue
          }
          if (wasPaused) {
            wasPaused = false
            preRoll.fill(0)
            preIdx = 0
            loudStreak = 0
            noiseFloor = 160.0
            try {
              rec.startRecording()
              wakeMicStreaming = true
            } catch (_: Exception) {
              wakeLoopActive = false
              break
            }
          }

          val n = rec.read(chunk, 0, chunk.size)
          if (n <= 0) continue

          var sumSq = 0.0
          synchronized(preRollLock) {
            for (i in 0 until n) {
              val s = chunk[i]
              val d = s.toDouble()
              sumSq += d * d
              preRoll[preIdx] = s
              preIdx = (preIdx + 1) % preRoll.size
              sharedPreRoll[sharedPreIdx] = s
              sharedPreIdx = (sharedPreIdx + 1) % sharedPreRoll.size
            }
            sharedPreUpdatedAt = System.currentTimeMillis()
          }

          val rms = sqrt(sumSq / n)
          val triggerThreshold = maxOf(220.0, noiseFloor * 2.15)

          if (rms > triggerThreshold) {
            loudStreak++
          } else {
            loudStreak = 0
            noiseFloor = (noiseFloor * 0.92 + rms * 0.08).coerceIn(55.0, 580.0)
          }

          if (loudStreak >= 2) {
            loudStreak = 0
            captureUtterance(rec, preRoll, preIdx, rate, noiseFloor)
          }
        }
      } catch (_: Exception) {
        wakeLoopActive = false
      } finally {
        wakeMicStreaming = false
        handle?.release()
      }
    }
  }

  private fun captureUtterance(
    rec: AudioRecord,
    preRoll: ShortArray,
    preIdx: Int,
    rate: Int,
    noiseFloor: Double,
  ) {
    FridayOverlayIsland.show(this, "listening")
    FridayNotificationsModule.instance?.notifyWakeState("listening")

    val chunk = ShortArray(512) // 32ms chunks
    val maxSamples = (rate * 6.0).toInt()
    val samplesArr = ShortArray(maxSamples)
    var count = 0
    for (k in preRoll.indices) {
      if (count >= maxSamples) break
      samplesArr[count++] = preRoll[(preIdx + k) % preRoll.size]
    }

    var peakRms = maxOf(600.0, noiseFloor * 2.5)
    val baseSilence = maxOf(340.0, noiseFloor * 1.75)
    var silentChunks = 0
    var activeChunks = 0
    var lastActiveCount = count

    while (wakeLoopActive && !micPaused && !FridaySpeaker.isSpeakingNow() && count < maxSamples) {
      val n = rec.read(chunk, 0, chunk.size)
      if (n <= 0) break
      var sumSq = 0.0
      for (i in 0 until n) {
        if (count >= maxSamples) break
        val s = chunk[i]
        samplesArr[count++] = s
        val d = s.toDouble()
        sumSq += d * d
      }
      val rms = sqrt(sumSq / n)
      if (rms > peakRms) peakRms = (peakRms * 0.65 + rms * 0.35)
      val adaptiveCutoff = maxOf(baseSilence, peakRms * 0.15)
      if (rms > adaptiveCutoff) {
        silentChunks = 0
        activeChunks++
        lastActiveCount = count
      } else {
        silentChunks++
      }
      // Snap shut fast (~416ms silence after speech, ~544ms brief mid-intro grace).
      val neededSilent = if (activeChunks >= 10) 13 else 17
      if (silentChunks >= neededSilent) break
    }

    if (activeChunks < 4 || lastActiveCount < (rate * 0.65).toInt()) {
      FridayOverlayIsland.hide()
      FridayNotificationsModule.instance?.notifyWakeState("idle")
      return
    }

    // Keep just 160ms trailing pad so we never upload dead trailing air.
    val trimmedCount = minOf(count, lastActiveCount + (rate * 0.16).toInt())
    val profile = VoicePrintHelper.getProfile(this)
    val matchPct = profile?.let { VoicePrintHelper.similarityScore(it, samplesArr, trimmedCount) } ?: 100
    Log.i("FridayService", "Wake captured samples=$trimmedCount, activeChunks=$activeChunks, voiceMatch=$matchPct")
    if (profile != null && matchPct < 8) {
      FridayOverlayIsland.hide()
      FridayNotificationsModule.instance?.notifyWakeState("idle")
      return
    }

    FridayOverlayIsland.show(this, "thinking")
    FridayNotificationsModule.instance?.notifyWakeState("thinking")
    val wav = PhoneHelper.encodeCompactSpeechWav(samplesArr, trimmedCount, rate)
    val mod = FridayNotificationsModule.instance
    if (mod != null) {
      val b64 = Base64.encodeToString(wav, Base64.NO_WRAP)
      mod.notifyWakeAudio(b64, matchPct)
    } else {
      // MainActivity/UI was swiped closed: spin up headless JS wake runner via temp file.
      try {
        val tmp = File(cacheDir, "friday_headless_${System.currentTimeMillis()}.wav")
        tmp.writeBytes(wav)
        val i = Intent(this, FridayHeadlessWakeService::class.java)
          .putExtra("wavPath", tmp.absolutePath)
          .putExtra("voiceMatchPct", matchPct)
        startService(i)
      } catch (e: Exception) {
        Log.w("FridayService", "Headless wake launch failed", e)
        FridayOverlayIsland.hide()
      }
    }
  }
}
