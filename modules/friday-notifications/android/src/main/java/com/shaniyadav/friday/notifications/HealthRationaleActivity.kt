package com.shaniyadav.friday.notifications

import android.app.Activity
import android.os.Bundle

/** Required entry point for Health Connect permissions rationale / privacy usage. */
class HealthRationaleActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    packageManager.getLaunchIntentForPackage(packageName)?.let { startActivity(it) }
    finish()
  }
}
