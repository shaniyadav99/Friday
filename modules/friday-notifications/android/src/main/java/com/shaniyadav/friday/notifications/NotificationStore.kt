package com.shaniyadav.friday.notifications

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/**
 * Persistent store (SharedPreferences) shared across the notification listener,
 * foreground assistant service, call receiver, reminder receiver, and JS bridge.
 */
object NotificationStore {
  private const val PREFS = "friday_notifications"
  private const val KEY_PENDING = "pending"
  private const val KEY_RECENT_MESSAGES = "recent_messages"
  private const val KEY_SEEN = "seen"
  private const val KEY_ALLOWED = "allowed_apps"
  private const val KEY_EXCLUDED = "excluded_apps"
  private const val KEY_EXCLUDE_PAYMENTS = "exclude_payments"
  private const val KEY_ANNOUNCE = "announce"
  private const val KEY_ANNOUNCE_MODE = "announce_mode"
  private const val KEY_ANNOUNCE_CALLS = "announce_calls"
  private const val KEY_ANNOUNCE_EVENTS = "announce_events"
  private const val KEY_READ_PHONE_EVENTS = "read_phone_events"
  private const val KEY_WAKE_ENABLED = "wake_enabled"
  private const val KEY_QUIET_UNTIL = "quiet_until"
  private const val KEY_BOSS_NAME = "boss_name"
  private const val KEY_VOICE_PROFILE = "voice_profile"
  private const val KEY_PENDING_CALLS = "pending_calls"
  private const val KEY_RECENT_CALLS = "recent_calls"
  private const val KEY_PENDING_EVENTS = "pending_events"
  private const val KEY_RECENT_EVENTS = "recent_events"
  private const val KEY_SEEN_EVENTS = "seen_events"
  private const val KEY_PEOPLE_HINTS = "people_hints"
  private const val KEY_LAST_CALL_STATE = "last_call_state"
  private const val KEY_LAST_CALL_NUMBER = "last_call_number"
  private const val KEY_LAST_CALL_NAME = "last_call_name"
  private const val KEY_LAST_CALL_AT = "last_call_at"
  private const val KEY_ACTIVITY_EVENTS = "pending_activity_events"
  private const val KEY_LAST_USAGE_TS = "last_usage_ts"
  private const val KEY_HEALTH_CHANGES_TOKEN = "hc_changes_token"

  private const val MAX_PENDING = 300
  private const val MAX_SEEN = 600
  private const val MAX_EVENTS = 150
  private const val MAX_RECENT = 50

  val DEFAULT_APPS = setOf(
    "com.whatsapp",
    "com.whatsapp.w4b",
    "com.google.android.apps.messaging",
    "com.samsung.android.messaging",
    "org.telegram.messenger",
    "com.instagram.android",
  )

  val DEFAULT_PAYMENT_PACKAGES = setOf(
    "com.google.android.apps.nbu.paisa.user", // Google Pay
    "com.phonepe.app",
    "net.one97.paytm",
    "in.org.npci.upiapp", // BHIM
    "com.dreamplug.androidapp", // CRED
    "com.mobikwik_new",
    "com.freecharge.android",
    "com.amazon.mShop.android.shopping.pay",
    "com.sbi.lotusintouch",
    "com.sbi.SBIFreedomPlus",
    "com.snapwork.hdfc",
    "com.csam.icici.bank.imobile",
    "com.axis.mobile",
    "com.kotak811mobilebankingapp",
    "com.msf.kbank.mobile",
    "com.indusind.mobile",
    "com.boi.app",
    "com.infrasofttech.CentralBank",
    "com.paytmmoney",
    "com.nextbillion.groww",
    "com.zerodha.kite3",
    "com.bajajfinserv.app",
    "com.slice",
    "com.jupiter.money",
    "com.fi.money",
    "com.onecardapp",
    "com.google.android.apps.walletnfcrel",
    "com.google.android.apps.authenticator2",
    "com.authy.authy",
    "com.microsoft.azureauthenticator",
  )

  private val PAYMENT_KEYWORD_REGEX = Regex(
    "\\b(upi|bhim|paytm|phonepe|gpay|google pay|cred|imobile|yono|netbanking|banking|wallet|authenticator|passbook)\\b",
    RegexOption.IGNORE_CASE,
  )

  private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  /* ------------------------------ config ------------------------------ */

  fun getBossName(ctx: Context): String =
    prefs(ctx).getString(KEY_BOSS_NAME, "Boss")?.takeIf { it.isNotBlank() } ?: "Boss"

  fun setBossName(ctx: Context, name: String) {
    prefs(ctx).edit().putString(KEY_BOSS_NAME, name.trim().ifEmpty { "Boss" }).apply()
  }

  fun getAllowedApps(ctx: Context): Set<String> =
    prefs(ctx).getStringSet(KEY_ALLOWED, null)?.toSet() ?: DEFAULT_APPS

  fun setAllowedApps(ctx: Context, apps: List<String>) {
    prefs(ctx).edit().putStringSet(KEY_ALLOWED, apps.toSet()).apply()
  }

  fun isAllowed(ctx: Context, pkg: String) = getAllowedApps(ctx).contains(pkg)

  fun getExcludedApps(ctx: Context): Set<String> =
    prefs(ctx).getStringSet(KEY_EXCLUDED, null)?.toSet() ?: emptySet()

  fun setExcludedApps(ctx: Context, apps: List<String>) {
    prefs(ctx).edit().putStringSet(KEY_EXCLUDED, apps.toSet()).apply()
  }

  fun getExcludePayments(ctx: Context) = prefs(ctx).getBoolean(KEY_EXCLUDE_PAYMENTS, true)

  fun setExcludePayments(ctx: Context, on: Boolean) {
    prefs(ctx).edit().putBoolean(KEY_EXCLUDE_PAYMENTS, on).apply()
  }

  fun isPackageExcluded(ctx: Context, pkg: String, label: String = ""): Boolean {
    if (getExcludedApps(ctx).contains(pkg)) return true
    if (getExcludePayments(ctx)) {
      if (DEFAULT_PAYMENT_PACKAGES.contains(pkg)) return true
      if (PAYMENT_KEYWORD_REGEX.containsMatchIn(pkg) || PAYMENT_KEYWORD_REGEX.containsMatchIn(label)) {
        return true
      }
    }
    return false
  }

  fun getAnnounce(ctx: Context) = prefs(ctx).getBoolean(KEY_ANNOUNCE, true)
  fun setAnnounce(ctx: Context, on: Boolean) {
    prefs(ctx).edit().putBoolean(KEY_ANNOUNCE, on).apply()
  }

  fun getAnnounceMode(ctx: Context): String =
    prefs(ctx).getString(KEY_ANNOUNCE_MODE, "full") ?: "full"

  fun setAnnounceMode(ctx: Context, mode: String) {
    prefs(ctx).edit().putString(KEY_ANNOUNCE_MODE, if (mode == "sender") "sender" else "full").apply()
  }

  fun getAnnounceCalls(ctx: Context) = prefs(ctx).getBoolean(KEY_ANNOUNCE_CALLS, true)
  fun setAnnounceCalls(ctx: Context, on: Boolean) {
    prefs(ctx).edit().putBoolean(KEY_ANNOUNCE_CALLS, on).apply()
  }

  fun getAnnounceEvents(ctx: Context) = prefs(ctx).getBoolean(KEY_ANNOUNCE_EVENTS, true)
  fun setAnnounceEvents(ctx: Context, on: Boolean) {
    prefs(ctx).edit().putBoolean(KEY_ANNOUNCE_EVENTS, on).apply()
  }

  fun getReadPhoneEvents(ctx: Context) = prefs(ctx).getBoolean(KEY_READ_PHONE_EVENTS, true)
  fun setReadPhoneEvents(ctx: Context, on: Boolean) {
    prefs(ctx).edit().putBoolean(KEY_READ_PHONE_EVENTS, on).apply()
  }

  fun getWakeEnabled(ctx: Context) = prefs(ctx).getBoolean(KEY_WAKE_ENABLED, false)
  fun setWakeEnabled(ctx: Context, on: Boolean) {
    prefs(ctx).edit().putBoolean(KEY_WAKE_ENABLED, on).apply()
  }

  fun isQuietNow(ctx: Context): Boolean =
    System.currentTimeMillis() < prefs(ctx).getLong(KEY_QUIET_UNTIL, 0L)

  fun setQuietMinutes(ctx: Context, minutes: Int) {
    val until = if (minutes <= 0) 0L else System.currentTimeMillis() + minutes * 60_000L
    prefs(ctx).edit().putLong(KEY_QUIET_UNTIL, until).apply()
  }

  /* ------------------------------ voice profile ------------------------------ */

  fun getVoiceProfileJson(ctx: Context): String? = prefs(ctx).getString(KEY_VOICE_PROFILE, null)

  fun setVoiceProfileJson(ctx: Context, json: String?) {
    if (json == null) prefs(ctx).edit().remove(KEY_VOICE_PROFILE).apply()
    else prefs(ctx).edit().putString(KEY_VOICE_PROFILE, json).apply()
  }

  /* ------------------------------ people hints ------------------------------ */

  data class PersonHint(val name: String, val phone: String, val relationship: String, val priority: String)

  fun setPeopleHints(ctx: Context, jsonStr: String) {
    prefs(ctx).edit().putString(KEY_PEOPLE_HINTS, jsonStr).apply()
  }

  fun findPersonHint(ctx: Context, nameOrNumber: String?): PersonHint? {
    val needle = nameOrNumber?.trim().orEmpty()
    if (needle.isEmpty()) return null
    val digits = needle.filter { it.isDigit() }
    val tail = if (digits.length >= 7) digits.takeLast(10) else ""
    return try {
      val arr = JSONArray(prefs(ctx).getString(KEY_PEOPLE_HINTS, "[]"))
      for (i in 0 until arr.length()) {
        val o = arr.getJSONObject(i)
        val pName = o.optString("name", "")
        val pPhone = o.optString("phone", "")
        val pDigits = pPhone.filter { it.isDigit() }
        val nameMatch = pName.isNotEmpty() && (
          needle.equals(pName, ignoreCase = true) ||
            needle.contains(pName, ignoreCase = true) ||
            pName.contains(needle, ignoreCase = true)
        )
        val phoneMatch = tail.isNotEmpty() && pDigits.isNotEmpty() && pDigits.endsWith(tail)
        if (nameMatch || phoneMatch) {
          return PersonHint(
            name = pName,
            phone = pPhone,
            relationship = o.optString("relationship", ""),
            priority = o.optString("priority", "normal"),
          )
        }
      }
      null
    } catch (_: Exception) {
      null
    }
  }

  /* ------------------------------ messages ------------------------------ */

  @Synchronized
  fun add(ctx: Context, message: JSONObject): Boolean {
    val p = prefs(ctx)
    val id = message.getString("id")
    val seen = JSONArray(p.getString(KEY_SEEN, "[]"))
    for (i in 0 until seen.length()) if (seen.getString(i) == id) return false

    seen.put(id)
    val trimmedSeen = trimArray(seen, MAX_SEEN)
    val pending = JSONArray(p.getString(KEY_PENDING, "[]")).apply { put(message) }
    val recent = JSONArray(p.getString(KEY_RECENT_MESSAGES, "[]")).apply { put(message) }

    p.edit()
      .putString(KEY_SEEN, trimmedSeen.toString())
      .putString(KEY_PENDING, trimObjArray(pending, MAX_PENDING).toString())
      .putString(KEY_RECENT_MESSAGES, trimObjArray(recent, MAX_RECENT).toString())
      .apply()
    return true
  }

  @Synchronized
  fun drain(ctx: Context): List<Map<String, Any>> {
    val p = prefs(ctx)
    val pending = JSONArray(p.getString(KEY_PENDING, "[]"))
    p.edit().putString(KEY_PENDING, "[]").apply()
    return parseMessageArray(pending)
  }

  @Synchronized
  fun getRecentMessages(ctx: Context): List<Map<String, Any>> {
    val arr = JSONArray(prefs(ctx).getString(KEY_RECENT_MESSAGES, "[]"))
    return parseMessageArray(arr)
  }

  private fun parseMessageArray(arr: JSONArray): List<Map<String, Any>> =
    (0 until arr.length()).map { i ->
      val o = arr.getJSONObject(i)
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

  /* ------------------------------ calls ------------------------------ */

  data class CallTracker(val state: String, val number: String, val name: String, val at: Long)

  fun getLastCallTracker(ctx: Context): CallTracker {
    val p = prefs(ctx)
    return CallTracker(
      state = p.getString(KEY_LAST_CALL_STATE, "IDLE") ?: "IDLE",
      number = p.getString(KEY_LAST_CALL_NUMBER, "") ?: "",
      name = p.getString(KEY_LAST_CALL_NAME, "") ?: "",
      at = p.getLong(KEY_LAST_CALL_AT, 0L),
    )
  }

  fun setLastCallTracker(ctx: Context, state: String, number: String, name: String, at: Long) {
    prefs(ctx).edit()
      .putString(KEY_LAST_CALL_STATE, state)
      .putString(KEY_LAST_CALL_NUMBER, number)
      .putString(KEY_LAST_CALL_NAME, name)
      .putLong(KEY_LAST_CALL_AT, at)
      .apply()
  }

  @Synchronized
  fun addCall(ctx: Context, call: JSONObject) {
    val p = prefs(ctx)
    val pending = JSONArray(p.getString(KEY_PENDING_CALLS, "[]")).apply { put(call) }
    val recent = JSONArray(p.getString(KEY_RECENT_CALLS, "[]")).apply { put(call) }
    p.edit()
      .putString(KEY_PENDING_CALLS, trimObjArray(pending, MAX_EVENTS).toString())
      .putString(KEY_RECENT_CALLS, trimObjArray(recent, MAX_RECENT).toString())
      .apply()
  }

  @Synchronized
  fun drainCalls(ctx: Context): List<Map<String, Any>> {
    val p = prefs(ctx)
    val arr = JSONArray(p.getString(KEY_PENDING_CALLS, "[]"))
    p.edit().putString(KEY_PENDING_CALLS, "[]").apply()
    return parseCallArray(arr)
  }

  @Synchronized
  fun getRecentCallsCache(ctx: Context): List<Map<String, Any>> =
    parseCallArray(JSONArray(prefs(ctx).getString(KEY_RECENT_CALLS, "[]")))

  private fun parseCallArray(arr: JSONArray): List<Map<String, Any>> =
    (0 until arr.length()).map { i ->
      val o = arr.getJSONObject(i)
      mapOf(
        "id" to o.getString("id"),
        "number" to o.optString("number", ""),
        "name" to o.optString("name", ""),
        "callType" to o.optString("callType", "incoming"),
        "timestamp" to o.optLong("timestamp", 0L).toDouble(),
      )
    }

  /* ------------------------------ phone events ------------------------------ */

  @Synchronized
  fun addEvent(ctx: Context, event: JSONObject): Boolean {
    val p = prefs(ctx)
    val id = event.getString("id")
    val seen = JSONArray(p.getString(KEY_SEEN_EVENTS, "[]"))
    for (i in 0 until seen.length()) if (seen.getString(i) == id) return false

    seen.put(id)
    val pending = JSONArray(p.getString(KEY_PENDING_EVENTS, "[]")).apply { put(event) }
    val recent = JSONArray(p.getString(KEY_RECENT_EVENTS, "[]")).apply { put(event) }

    p.edit()
      .putString(KEY_SEEN_EVENTS, trimArray(seen, MAX_SEEN).toString())
      .putString(KEY_PENDING_EVENTS, trimObjArray(pending, MAX_EVENTS).toString())
      .putString(KEY_RECENT_EVENTS, trimObjArray(recent, MAX_RECENT).toString())
      .apply()
    return true
  }

  @Synchronized
  fun drainEvents(ctx: Context): List<Map<String, Any>> {
    val p = prefs(ctx)
    val arr = JSONArray(p.getString(KEY_PENDING_EVENTS, "[]"))
    p.edit().putString(KEY_PENDING_EVENTS, "[]").apply()
    return parseEventArray(arr)
  }

  @Synchronized
  fun getRecentEventsCache(ctx: Context): List<Map<String, Any>> =
    parseEventArray(JSONArray(prefs(ctx).getString(KEY_RECENT_EVENTS, "[]")))

  private fun parseEventArray(arr: JSONArray): List<Map<String, Any>> =
    (0 until arr.length()).map { i ->
      val o = arr.getJSONObject(i)
      mapOf(
        "id" to o.getString("id"),
        "app" to o.optString("app", ""),
        "title" to o.optString("title", ""),
        "text" to o.optString("text", ""),
        "category" to o.optString("category", ""),
        "timestamp" to o.optLong("timestamp", 0L).toDouble(),
      )
    }

  private fun trimArray(arr: JSONArray, max: Int): JSONArray {
    val out = JSONArray()
    val start = maxOf(0, arr.length() - max)
    for (i in start until arr.length()) out.put(arr.getString(i))
    return out
  }

  private fun trimObjArray(arr: JSONArray, max: Int): JSONArray {
    val out = JSONArray()
    val start = maxOf(0, arr.length() - max)
    for (i in start until arr.length()) out.put(arr.getJSONObject(i))
    return out
  }

  /* ------------------------------ brain activity & sync state ------------------------------ */

  @Synchronized
  fun addActivityEvent(ctx: Context, type: String, ts: Long, data: JSONObject? = null) {
    val p = prefs(ctx)
    val item = JSONObject().put("type", type).put("ts", ts)
    if (data != null) item.put("data", data)
    val arr = JSONArray(p.getString(KEY_ACTIVITY_EVENTS, "[]")).apply { put(item) }
    p.edit().putString(KEY_ACTIVITY_EVENTS, trimObjArray(arr, MAX_PENDING).toString()).apply()
  }

  @Synchronized
  fun drainActivityEvents(ctx: Context): List<Map<String, Any>> {
    val p = prefs(ctx)
    val arr = JSONArray(p.getString(KEY_ACTIVITY_EVENTS, "[]"))
    p.edit().putString(KEY_ACTIVITY_EVENTS, "[]").apply()
    val out = mutableListOf<Map<String, Any>>()
    for (i in 0 until arr.length()) {
      val o = arr.getJSONObject(i)
      val m = mutableMapOf<String, Any>(
        "type" to o.optString("type", ""),
        "ts" to o.optLong("ts", 0L).toDouble(),
      )
      val dataObj = o.optJSONObject("data")
      if (dataObj != null) {
        val dm = mutableMapOf<String, Any>()
        val keys = dataObj.keys()
        while (keys.hasNext()) {
          val k = keys.next()
          dm[k] = dataObj.get(k)
        }
        m["data"] = dm
      }
      out.add(m)
    }
    return out
  }

  fun getLastUsageTs(ctx: Context): Long = prefs(ctx).getLong(KEY_LAST_USAGE_TS, 0L)

  fun setLastUsageTs(ctx: Context, ts: Long) {
    prefs(ctx).edit().putLong(KEY_LAST_USAGE_TS, ts).apply()
  }

  fun getHealthChangesToken(ctx: Context): String? = prefs(ctx).getString(KEY_HEALTH_CHANGES_TOKEN, null)

  fun setHealthChangesToken(ctx: Context, token: String?) {
    if (token == null) prefs(ctx).edit().remove(KEY_HEALTH_CHANGES_TOKEN).apply()
    else prefs(ctx).edit().putString(KEY_HEALTH_CHANGES_TOKEN, token).apply()
  }
}
