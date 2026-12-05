package com.shaniyadav.friday.notifications

import android.content.Intent
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig

/**
 * Runs FRIDAY's JS wake pipeline headlessly even when MainActivity was swiped/closed
 * from Recents, so hands-free "Hey FRIDAY" continues answering seamlessly.
 */
class FridayHeadlessWakeService : HeadlessJsTaskService() {
  override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig? {
    val wavPath = intent?.getStringExtra("wavPath")?.takeIf { it.isNotBlank() } ?: return null
    val matchPct = intent.getIntExtra("voiceMatchPct", 100)
    val data = Arguments.createMap().apply {
      putString("wavPath", wavPath)
      putInt("voiceMatchPct", matchPct)
    }
    return HeadlessJsTaskConfig("FridayWakeTask", data, 45_000L, true)
  }
}
