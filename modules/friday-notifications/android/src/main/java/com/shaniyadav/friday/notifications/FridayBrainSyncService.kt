package com.shaniyadav.friday.notifications

import android.content.Intent
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig

/**
 * Periodic background sync task (~15 min via WorkManager) that uploads batched phone events +
 * Health Connect samples to FRIDAY Brain and drains /outbox notifications.
 */
class FridayBrainSyncService : HeadlessJsTaskService() {
  override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig {
    return HeadlessJsTaskConfig("FridayBrainSyncTask", Arguments.createMap(), 45_000L, true)
  }
}
