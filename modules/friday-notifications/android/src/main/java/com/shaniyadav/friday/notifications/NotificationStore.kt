package com.shaniyadav.friday.notifications

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/**
 * Small persistent store (SharedPreferences) shared by the listener service and the JS module.
 * The service keeps capturing messages while the app UI is closed; JS drains them when it opens.
 */
object NotificationStore {
  private const val PREFS = "friday_notifications"
  private const val KEY_PENDING = "pending"
  private const val KEY_SEEN = "seen"
  private const val KEY_ALLOWED = "allowed_apps"
  private const val KEY_ANNOUNCE = "announce"
  private const val MAX_PENDING = 300
  private const val MAX_SEEN = 600

  val DEFAULT_APPS = setOf(
    "com.whatsapp",
    "com.whatsapp.w4b",
    "com.google.android.apps.messaging",
  )

  private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  /* ------------------------------ config ------------------------------ */

  fun getAllowedApps(ctx: Context): Set<String> =
    prefs(ctx).getStringSet(KEY_ALLOWED, null)?.toSet() ?: DEFAULT_APPS

  fun setAllowedApps(ctx: Context, apps: List<String>) {
    prefs(ctx).edit().putStringSet(KEY_ALLOWED, apps.toSet()).apply()
  }

  fun isAllowed(ctx: Context, pkg: String) = getAllowedApps(ctx).contains(pkg)

  fun getAnnounce(ctx: Context) = prefs(ctx).getBoolean(KEY_ANNOUNCE, false)

  fun setAnnounce(ctx: Context, on: Boolean) {
    prefs(ctx).edit().putBoolean(KEY_ANNOUNCE, on).apply()
  }

  /* ------------------------------ messages ------------------------------ */

  /** Returns false if this message id was already seen (WhatsApp re-posts old messages). */
  @Synchronized
  fun add(ctx: Context, message: JSONObject): Boolean {
    val p = prefs(ctx)
    val id = message.getString("id")
    val seen = JSONArray(p.getString(KEY_SEEN, "[]"))
    for (i in 0 until seen.length()) if (seen.getString(i) == id) return false

    seen.put(id)
    val trimmedSeen = JSONArray()
    val startSeen = maxOf(0, seen.length() - MAX_SEEN)
    for (i in startSeen until seen.length()) trimmedSeen.put(seen.getString(i))

    val pending = JSONArray(p.getString(KEY_PENDING, "[]"))
    pending.put(message)
    val trimmedPending = JSONArray()
    val startPending = maxOf(0, pending.length() - MAX_PENDING)
    for (i in startPending until pending.length()) trimmedPending.put(pending.getJSONObject(i))

    p.edit()
      .putString(KEY_SEEN, trimmedSeen.toString())
      .putString(KEY_PENDING, trimmedPending.toString())
      .apply()
    return true
  }

  /** Returns all captured messages and clears the queue. */
  @Synchronized
  fun drain(ctx: Context): List<Map<String, Any>> {
    val p = prefs(ctx)
    val pending = JSONArray(p.getString(KEY_PENDING, "[]"))
    p.edit().putString(KEY_PENDING, "[]").apply()
    return (0 until pending.length()).map { i ->
      val o = pending.getJSONObject(i)
      mapOf(
        "id" to o.getString("id"),
        "key" to o.getString("key"),
        "app" to o.getString("app"),
        "conversation" to o.optString("conversation", ""),
        "sender" to o.optString("sender", ""),
        "text" to o.optString("text", ""),
        "isGroup" to o.optBoolean("isGroup", false),
        "timestamp" to o.optLong("timestamp", 0L).toDouble(),
        "canReply" to o.optBoolean("canReply", false),
      )
    }
  }
}
