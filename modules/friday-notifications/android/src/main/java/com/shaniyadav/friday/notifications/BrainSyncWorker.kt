package com.shaniyadav.friday.notifications

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ForegroundInfo
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

class BrainSyncWorker(
  appContext: Context,
  params: WorkerParameters,
) : CoroutineWorker(appContext, params) {

  companion object {
    private const val WORK_NAME = "friday_brain_sync"
    private const val CHANNEL_ID = "friday_sync"
    private const val NOTIF_ID = 7099

    fun schedule(ctx: Context) {
      val req = PeriodicWorkRequestBuilder<BrainSyncWorker>(15, TimeUnit.MINUTES)
        .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
        .build()
      WorkManager.getInstance(ctx).enqueueUniquePeriodicWork(
        WORK_NAME,
        ExistingPeriodicWorkPolicy.KEEP,
        req,
      )
    }

    fun cancel(ctx: Context) {
      WorkManager.getInstance(ctx).cancelUniqueWork(WORK_NAME)
    }
  }

  override suspend fun doWork(): Result {
    return try {
      if (!FridayForegroundService.isRunning) {
        try {
          setForeground(createForegroundInfo())
        } catch (e: Exception) {
          Log.w("FridayBrainSync", "setForeground skipped", e)
        }
      }
      applicationContext.startService(Intent(applicationContext, FridayBrainSyncService::class.java))
      Result.success()
    } catch (e: Exception) {
      Log.w("FridayBrainSync", "Failed to start sync task", e)
      Result.retry()
    }
  }

  private fun createForegroundInfo(): ForegroundInfo {
    val nm = applicationContext.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      nm.createNotificationChannel(
        NotificationChannel(CHANNEL_ID, "FRIDAY Sync", NotificationManager.IMPORTANCE_MIN),
      )
    }
    val notif = NotificationCompat.Builder(applicationContext, CHANNEL_ID)
      .setSmallIcon(applicationContext.applicationInfo.icon)
      .setContentTitle("FRIDAY syncing")
      .setPriority(NotificationCompat.PRIORITY_MIN)
      .setOngoing(true)
      .build()
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      ForegroundInfo(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
    } else {
      ForegroundInfo(NOTIF_ID, notif)
    }
  }
}
