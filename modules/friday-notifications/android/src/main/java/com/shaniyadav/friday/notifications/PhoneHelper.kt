package com.shaniyadav.friday.notifications

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.CallLog
import android.provider.ContactsContract
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import java.util.Locale

/** Shared singleton TTS speaker using Indian female voices for Hindi/Hinglish and English. */
object FridaySpeaker {
  private var tts: TextToSpeech? = null
  private var ready = false
  private val pending = mutableListOf<String>()
  private var hiVoice: Voice? = null
  private var enInVoice: Voice? = null
  @Volatile private var activeUtterances = 0
  @Volatile private var lastDoneAt = 0L
  @Volatile private var suppressUntilMs = 0L

  private val HINDI_HINT = Regex(
    "[\\u0900-\\u097F]|\\b(haan|nahi|nahin|kya|kaise|kaisa|karo|karna|karoon|rahi|raha|hoon|hain|bhai|mummy|papa|batao|bataiye|abhi|baad|kal|aaj|thik|theek|samajh|boliyee|bolo|dekho|koi|kuch|sab|chal|yeh|woh|mera|meri|aap|aapka|sun|kyun|kahan|kab|accha|achha|ji)\\b",
    RegexOption.IGNORE_CASE,
  )

  fun suppressWake(durationMs: Long) {
    val until = System.currentTimeMillis() + durationMs
    if (until > suppressUntilMs) suppressUntilMs = until
  }

  fun warmUp(ctx: Context) {
    Handler(Looper.getMainLooper()).post {
      ensureEngine(ctx)
    }
  }

  fun isSpeakingNow(): Boolean {
    val now = System.currentTimeMillis()
    return activeUtterances > 0 || now < suppressUntilMs || (now - lastDoneAt) < 650L
  }

  fun stop() {
    Handler(Looper.getMainLooper()).post {
      pending.clear()
      activeUtterances = 0
      lastDoneAt = System.currentTimeMillis()
      tts?.stop()
    }
  }

  private fun pickIndianFemaleVoices(engine: TextToSpeech) {
    try {
      val voices = engine.voices ?: return
      val inVoices = voices.filter {
        val loc = it.locale
        (loc.language == "hi" || loc.language == "en") && loc.country.equals("IN", ignoreCase = true)
      }
      Log.i("FridayTTS", "Available IN voices: " + inVoices.joinToString { "${it.name}(net=${it.isNetworkConnectionRequired},q=${it.quality})" })

      fun scoreVoice(v: Voice, femaleIds: List<String>, maleIds: List<String>): Int {
        val n = v.name.lowercase()
        var score = 0
        // Prefer low-latency local neural female voice first so FRIDAY answers instantaneously.
        if (!v.isNetworkConnectionRequired) score += 20 else score += 6
        score += v.quality / 40
        val fIdx = femaleIds.indexOfFirst { n.contains(it) }
        if (fIdx >= 0) score += (80 - fIdx * 10)
        if (maleIds.any { n.contains(it) } || n.contains("male")) {
          score -= 120
        }
        return score
      }

      // Google TTS Hindi: hia & hid are female; hic & hie are male!
      hiVoice = inVoices
        .filter { it.locale.language == "hi" }
        .maxByOrNull { scoreVoice(it, listOf("hia", "hid"), listOf("hie", "hic", "hif")) }
      // Google TTS Indian English: ena, enc, end are female; enb, ene are male!
      enInVoice = inVoices
        .filter { it.locale.language == "en" }
        .maxByOrNull { scoreVoice(it, listOf("ena", "end", "enc"), listOf("enb", "ene")) }
      Log.i("FridayTTS", "Selected hiVoice=${hiVoice?.name}, enInVoice=${enInVoice?.name}")
    } catch (_: Exception) {
    }
  }

  private fun speakItem(engine: TextToSpeech, text: String, id: String) {
    val isHindi = HINDI_HINT.containsMatchIn(text)
    val chosen = if (isHindi) (hiVoice ?: enInVoice) else (enInVoice ?: hiVoice)
    if (chosen != null) {
      engine.voice = chosen
    } else {
      engine.language = if (isHindi) Locale("hi", "IN") else Locale("en", "IN")
    }
    engine.setPitch(1.05f)
    engine.setSpeechRate(1.08f)
    activeUtterances++
    engine.speak(text, TextToSpeech.QUEUE_ADD, null, id)
  }

  private fun ensureEngine(ctx: Context) {
    if (tts != null) return
    tts = TextToSpeech(ctx.applicationContext) { status ->
      ready = status == TextToSpeech.SUCCESS
      if (ready) {
        tts?.let { pickIndianFemaleVoices(it) }
        tts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
          override fun onStart(utteranceId: String?) {}
          override fun onDone(utteranceId: String?) {
            activeUtterances = maxOf(0, activeUtterances - 1)
            lastDoneAt = System.currentTimeMillis()
            FridayNotificationsModule.instance?.notifyTtsDone()
          }
          @Deprecated("Deprecated in Java")
          override fun onError(utteranceId: String?) {
            activeUtterances = maxOf(0, activeUtterances - 1)
            lastDoneAt = System.currentTimeMillis()
            FridayNotificationsModule.instance?.notifyTtsDone()
          }
        })
        val items = pending.toList()
        pending.clear()
        items.forEachIndexed { idx, msg ->
          tts?.let { speakItem(it, msg, "friday-init-$idx") }
        }
      } else {
        pending.clear()
        activeUtterances = 0
      }
    }
  }

  fun speak(ctx: Context, text: String) {
    val clean = text.trim()
    if (clean.isEmpty()) return
    try {
      val pm = ctx.getSystemService(Context.POWER_SERVICE) as PowerManager
      val wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "friday:tts")
      wl.acquire(10_000L)
    } catch (_: Exception) {
    }
    Handler(Looper.getMainLooper()).post {
      val engine = tts
      if (engine != null && ready) {
        speakItem(engine, clean, "friday-${System.currentTimeMillis()}")
        return@post
      }
      pending.add(clean)
      ensureEngine(ctx)
    }
  }
}

object PhoneHelper {
  const val REMINDER_CHANNEL_ID = "friday_reminders"

  fun hasPermission(ctx: Context, permission: String): Boolean =
    ContextCompat.checkSelfPermission(ctx, permission) == PackageManager.PERMISSION_GRANTED

  fun resolveContactName(ctx: Context, phoneNumber: String?): String? {
    val number = phoneNumber?.trim().orEmpty()
    if (number.isEmpty() || !hasPermission(ctx, Manifest.permission.READ_CONTACTS)) return null
    return try {
      val uri = Uri.withAppendedPath(ContactsContract.PhoneLookup.CONTENT_FILTER_URI, Uri.encode(number))
      ctx.contentResolver.query(uri, arrayOf(ContactsContract.PhoneLookup.DISPLAY_NAME), null, null, null)?.use { c ->
        if (c.moveToFirst()) c.getString(0)?.takeIf { it.isNotBlank() } else null
      }
    } catch (_: Exception) {
      null
    }
  }

  private val DEVA_MAP = mapOf(
    'अ' to "a", 'आ' to "aa", 'इ' to "i", 'ई' to "ee", 'उ' to "u", 'ऊ' to "oo",
    'ऋ' to "ri", 'ए' to "e", 'ऐ' to "ai", 'ओ' to "o", 'औ' to "au",
    'ा' to "a", 'ि' to "i", 'ी' to "ee", 'ु' to "u", 'ू' to "oo",
    'े' to "e", 'ै' to "ai", 'ो' to "o", 'ौ' to "au",
    'ं' to "n", 'ँ' to "n", 'ः' to "h", '्' to "",
    'क' to "k", 'ख' to "kh", 'ग' to "g", 'घ' to "gh", 'ङ' to "n",
    'च' to "ch", 'छ' to "chh", 'ज' to "j", 'झ' to "jh", 'ञ' to "n",
    'ट' to "t", 'ठ' to "th", 'ड' to "d", 'ढ' to "dh", 'ण' to "n",
    'त' to "t", 'थ' to "th", 'द' to "d", 'ध' to "dh", 'न' to "n",
    'प' to "p", 'फ' to "ph", 'ब' to "b", 'भ' to "bh", 'म' to "m",
    'य' to "y", 'र' to "r", 'ल' to "l", 'व' to "v",
    'श' to "sh", 'ष' to "sh", 'स' to "s", 'ह' to "h",
    '\u0958' to "q", '\u0959' to "kh", '\u095A' to "gh", '\u095B' to "z", '\u095C' to "r", '\u095D' to "rh", '\u095E' to "f",
    '\u093C' to "", 'ऑ' to "o", 'ॉ' to "o", 'ऍ' to "e", 'ॅ' to "e",
  )

  private fun transliterateIfDevanagari(input: String): String {
    if (!input.any { it in '\u0900'..'\u097F' }) return input
    val sb = StringBuilder(input.length * 2)
    val chars = input.toCharArray()
    for (i in chars.indices) {
      val ch = chars[i]
      val mapped = DEVA_MAP[ch]
      if (mapped != null) {
        sb.append(mapped)
        // Insert inherent 'a' after Devanagari consonant unless followed by matra/halant/nukta/end.
        val isConsonant = ch in 'क'..'ह' || ch in '\u0958'..'\u095F'
        if (isConsonant) {
          val next = chars.getOrNull(i + 1)
          val hasMatraOrHalant = next != null && (next in 'ा'..'्' || next == '\u093C' || next == 'ॉ' || next == 'ॅ')
          if (!hasMatraOrHalant && next != null && !next.isWhitespace()) {
            sb.append('a')
          }
        }
      } else {
        sb.append(ch)
      }
    }
    return sb.toString()
  }

  private fun phoneticSkeleton(raw: String): String {
    val latin = transliterateIfDevanagari(raw).lowercase()
      .replace(Regex("[^a-z0-9\\s]"), " ")
      .replace(Regex("\\s+"), " ")
      .trim()
    if (latin.isEmpty()) return ""
    var s = latin
      .replace("ph", "f")
      .replace("bh", "b")
      .replace("kh", "k")
      .replace("gh", "g")
      .replace("dh", "d")
      .replace("th", "t")
      .replace("chh", "ch")
      .replace("jh", "j")
      .replace("sh", "s")
      .replace("ee", "i")
      .replace("ea", "i")
      .replace("oo", "u")
      .replace("uu", "u")
      .replace("au", "o")
      .replace("ou", "o")
      .replace("aa", "a")
      .replace('w', 'v')
      .replace('z', 'j')
    s = s.replace(Regex("(.)\\1+"), "$1")
    // Harmonize common Indian name endings (e.g. Mause/Mausi/Mausee -> mos, Mummy/Mami -> mami)
    return s.split(" ").filter { it.isNotEmpty() }.joinToString(" ") { w ->
      when {
        w.length >= 4 && (w.endsWith("e") || w.endsWith("y") || w.endsWith("i")) -> w.dropLast(1) + "i"
        else -> w
      }
    }
  }

  private fun editDistance(a: String, b: String): Int {
    if (a == b) return 0
    if (a.isEmpty()) return b.length
    if (b.isEmpty()) return a.length
    val prev = IntArray(b.length + 1) { it }
    val curr = IntArray(b.length + 1)
    for (i in 1..a.length) {
      curr[0] = i
      for (j in 1..b.length) {
        val cost = if (a[i - 1] == b[j - 1]) 0 else 1
        curr[j] = minOf(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost)
      }
      System.arraycopy(curr, 0, prev, 0, prev.size)
    }
    return prev[b.length]
  }

  private fun scoreContactMatch(query: String, name: String, phone: String): Int {
    val qRaw = transliterateIfDevanagari(query).trim().lowercase()
    val nRaw = name.trim().lowercase()
    val qDigits = query.filter { it.isDigit() }
    val pDigits = phone.filter { it.isDigit() }
    if (qDigits.length >= 4 && pDigits.endsWith(qDigits)) return 100
    if (qDigits.length >= 4 && pDigits.contains(qDigits)) return 90
    if (nRaw == qRaw) return 100
    if (nRaw.startsWith(qRaw)) return 92
    if (nRaw.contains(qRaw)) return 85

    val qSkel = phoneticSkeleton(query)
    val nSkel = phoneticSkeleton(name)
    if (qSkel.isEmpty() || nSkel.isEmpty()) return 0
    if (nSkel == qSkel) return 96
    if (nSkel.contains(qSkel) || qSkel.contains(nSkel)) return 86

    val qTokens = qSkel.split(" ").filter { it.isNotEmpty() }
    val nTokens = nSkel.split(" ").filter { it.isNotEmpty() }
    var bestTokenScore = 0
    if (qTokens.isNotEmpty() && nTokens.isNotEmpty()) {
      var sum = 0
      for (qt in qTokens) {
        var best = 0
        for (nt in nTokens) {
          val s = when {
            qt == nt -> 100
            nt.startsWith(qt) || qt.startsWith(nt) -> 85
            else -> {
              val dist = editDistance(qt, nt)
              val maxL = maxOf(qt.length, nt.length)
              if (maxL <= 2) 0 else ((1.0 - dist.toDouble() / maxL) * 100).toInt()
            }
          }
          if (s > best) best = s
        }
        sum += best
      }
      bestTokenScore = sum / qTokens.size
    }

    val fullDist = editDistance(qSkel.replace(" ", ""), nSkel.replace(" ", ""))
    val fullMax = maxOf(qSkel.length, nSkel.length).coerceAtLeast(1)
    val fullSim = ((1.0 - fullDist.toDouble() / fullMax) * 100).toInt()
    return maxOf(bestTokenScore, fullSim)
  }

  fun searchContacts(ctx: Context, query: String, limit: Int = 10): List<Map<String, String>> {
    val q = query.trim()
    if (q.isEmpty() || !hasPermission(ctx, Manifest.permission.READ_CONTACTS)) return emptyList()
    val scored = mutableListOf<Triple<Int, String, String>>()
    val seenPhones = mutableSetOf<String>()
    try {
      val projection = arrayOf(
        ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME,
        ContactsContract.CommonDataKinds.Phone.NUMBER,
      )
      ctx.contentResolver.query(
        ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
        projection,
        null,
        null,
        "${ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME} ASC",
      )?.use { c ->
        while (c.moveToNext()) {
          val name = c.getString(0).orEmpty().trim()
          val phone = c.getString(1).orEmpty().trim()
          if (name.isEmpty() || phone.isEmpty()) continue
          val normDigits = phone.filter { it.isDigit() }.let { if (it.length > 10) it.takeLast(10) else it }
          val dedupKey = "${name.lowercase()}|$normDigits"
          if (!seenPhones.add(dedupKey)) continue
          val score = scoreContactMatch(q, name, phone)
          if (score >= 65) {
            scored.add(Triple(score, name, phone))
          }
        }
      }
    } catch (_: Exception) {
    }
    return scored
      .sortedWith(compareByDescending<Triple<Int, String, String>> { it.first }.thenBy { it.second.length })
      .take(limit)
      .map { mapOf("name" to it.second, "phone" to it.third, "score" to it.first.toString()) }
  }

  fun readRecentCallLog(ctx: Context, limit: Int = 20): List<Map<String, Any>> {
    if (!hasPermission(ctx, Manifest.permission.READ_CALL_LOG)) return emptyList()
    val rows = mutableListOf<Map<String, Any>>()
    try {
      val projection = arrayOf(
        CallLog.Calls._ID,
        CallLog.Calls.NUMBER,
        CallLog.Calls.CACHED_NAME,
        CallLog.Calls.TYPE,
        CallLog.Calls.DATE,
        CallLog.Calls.DURATION,
      )
      ctx.contentResolver.query(
        CallLog.Calls.CONTENT_URI,
        projection,
        null,
        null,
        "${CallLog.Calls.DATE} DESC",
      )?.use { c ->
        while (c.moveToNext() && rows.size < limit) {
          val rowId = c.getString(0).orEmpty()
          val number = c.getString(1).orEmpty()
          val cachedName = c.getString(2)?.takeIf { it.isNotBlank() }
          val resolvedName = cachedName ?: resolveContactName(ctx, number) ?: ""
          val typeCode = c.getInt(3)
          val date = c.getLong(4)
          val duration = c.getLong(5)
          val callType = when (typeCode) {
            CallLog.Calls.INCOMING_TYPE -> "incoming"
            CallLog.Calls.OUTGOING_TYPE -> "outgoing"
            CallLog.Calls.MISSED_TYPE -> "missed"
            CallLog.Calls.REJECTED_TYPE -> "rejected"
            CallLog.Calls.BLOCKED_TYPE -> "blocked"
            else -> "other"
          }
          rows.add(
            mapOf(
              "id" to "calllog|$rowId|$date",
              "number" to number,
              "name" to resolvedName,
              "callType" to callType,
              "timestamp" to date.toDouble(),
              "durationSec" to duration.toDouble(),
            ),
          )
        }
      }
    } catch (_: Exception) {
    }
    return rows
  }

  fun postReminderNotification(ctx: Context, notifId: Int, title: String, body: String) {
    val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val channel = NotificationChannel(
        REMINDER_CHANNEL_ID,
        "FRIDAY Reminders",
        NotificationManager.IMPORTANCE_HIGH,
      ).apply {
        description = "Reminders and proactive alerts from FRIDAY"
      }
      nm.createNotificationChannel(channel)
    }

    val launchIntent = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)
    val contentIntent = launchIntent?.let {
      android.app.PendingIntent.getActivity(
        ctx,
        notifId,
        it,
        android.app.PendingIntent.FLAG_UPDATE_CURRENT or android.app.PendingIntent.FLAG_IMMUTABLE,
      )
    }

    val notification = NotificationCompat.Builder(ctx, REMINDER_CHANNEL_ID)
      .setSmallIcon(ctx.applicationInfo.icon)
      .setContentTitle(title)
      .setContentText(body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(body))
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setAutoCancel(true)
      .apply { if (contentIntent != null) setContentIntent(contentIntent) }
      .build()

    nm.notify(notifId, notification)
  }

  fun postBrainOutboxNotification(ctx: Context, notifId: Int, title: String, body: String, urgent: Boolean = false) {
    val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    val channelId = if (urgent) "friday_brain_urgent" else REMINDER_CHANNEL_ID
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val channel = NotificationChannel(
        channelId,
        if (urgent) "FRIDAY Urgent Alerts" else "FRIDAY Reminders",
        NotificationManager.IMPORTANCE_HIGH,
      ).apply {
        description = "Proactive messages and health alerts from FRIDAY Brain"
      }
      nm.createNotificationChannel(channel)
    }
    val launchIntent = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)
    val contentIntent = launchIntent?.let {
      android.app.PendingIntent.getActivity(
        ctx,
        notifId,
        it,
        android.app.PendingIntent.FLAG_UPDATE_CURRENT or android.app.PendingIntent.FLAG_IMMUTABLE,
      )
    }
    val notification = NotificationCompat.Builder(ctx, channelId)
      .setSmallIcon(ctx.applicationInfo.icon)
      .setContentTitle(title)
      .setContentText(body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(body))
      .setPriority(if (urgent) NotificationCompat.PRIORITY_MAX else NotificationCompat.PRIORITY_HIGH)
      .setAutoCancel(true)
      .apply { if (contentIntent != null) setContentIntent(contentIntent) }
      .build()
    nm.notify(notifId, notification)
  }

  fun hasUsageStatsPermission(ctx: Context): Boolean {
    return try {
      val appOps = ctx.getSystemService(Context.APP_OPS_SERVICE) as android.app.AppOpsManager
      val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        appOps.unsafeCheckOpNoThrow(
          android.app.AppOpsManager.OPSTR_GET_USAGE_STATS,
          android.os.Process.myUid(),
          ctx.packageName,
        )
      } else {
        @Suppress("DEPRECATION")
        appOps.checkOpNoThrow(
          android.app.AppOpsManager.OPSTR_GET_USAGE_STATS,
          android.os.Process.myUid(),
          ctx.packageName,
        )
      }
      mode == android.app.AppOpsManager.MODE_ALLOWED
    } catch (_: Exception) {
      false
    }
  }

  fun getNewAppOpenEvents(ctx: Context): List<Map<String, Any>> {
    if (!hasUsageStatsPermission(ctx)) return emptyList()
    val now = System.currentTimeMillis()
    val saved = NotificationStore.getLastUsageTs(ctx)
    val since = if (saved > 0L && now - saved < 24 * 3_600_000L) saved else now - 6 * 3_600_000L
    if (now - since < 2_000L) return emptyList()

    val usm = ctx.getSystemService(Context.USAGE_STATS_SERVICE) as? android.app.usage.UsageStatsManager
      ?: return emptyList()
    val out = mutableListOf<Map<String, Any>>()
    var maxTs = since
    try {
      val events = usm.queryEvents(since + 1, now)
      val ev = android.app.usage.UsageEvents.Event()
      val pm = ctx.packageManager
      var lastPkg = ""
      var lastTs = 0L
      while (events.hasNextEvent()) {
        events.getNextEvent(ev)
        val isResume = ev.eventType == android.app.usage.UsageEvents.Event.ACTIVITY_RESUMED ||
          (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q && ev.eventType == 1)
        if (!isResume) continue
        val pkg = ev.packageName ?: continue
        if (pkg == ctx.packageName || pkg == "android" || pkg == "com.android.systemui") continue
        if (ev.timeStamp > maxTs) maxTs = ev.timeStamp
        // De-duplicate rapid multi-activity transitions inside the same app within 3s.
        if (pkg == lastPkg && ev.timeStamp - lastTs < 3_000L) continue
        lastPkg = pkg
        lastTs = ev.timeStamp
        val label = try {
          pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString()
        } catch (_: Exception) {
          pkg
        }
        if (NotificationStore.isPackageExcluded(ctx, pkg, label)) continue
        out.add(
          mapOf(
            "type" to "app_open",
            "ts" to ev.timeStamp.toDouble(),
            "data" to mapOf("app" to label, "pkg" to pkg),
          ),
        )
        if (out.size >= 250) break
      }
      NotificationStore.setLastUsageTs(ctx, maxOf(maxTs, now))
    } catch (_: Exception) {
    }
    return out
  }

  fun listUserApps(ctx: Context): List<Map<String, Any>> {
    val pm = ctx.packageManager
    val out = mutableListOf<Map<String, Any>>()
    try {
      val apps = pm.getInstalledApplications(PackageManager.GET_META_DATA)
      for (info in apps) {
        if (info.packageName == ctx.packageName) continue
        val isSystem = (info.flags and ApplicationInfo.FLAG_SYSTEM) != 0 &&
          (info.flags and ApplicationInfo.FLAG_UPDATED_SYSTEM_APP) == 0
        if (isSystem) continue
        val label = pm.getApplicationLabel(info).toString()
        out.add(
          mapOf(
            "pkg" to info.packageName,
            "name" to label,
            "isPayment" to NotificationStore.DEFAULT_PAYMENT_PACKAGES.contains(info.packageName),
            "excluded" to NotificationStore.isPackageExcluded(ctx, info.packageName, label),
          ),
        )
      }
    } catch (_: Exception) {
    }
    return out.sortedBy { (it["name"] as String).lowercase() }
  }

  fun launchAppByName(ctx: Context, query: String): Map<String, Any> {
    val q = query.trim().lowercase()
    if (q.isEmpty()) return mapOf("opened" to false, "error" to "App name required.")
    val pm = ctx.packageManager
    val apps = pm.getInstalledApplications(PackageManager.GET_META_DATA)
    var bestPkg: String? = null
    var bestLabel = ""
    for (info in apps) {
      val label = pm.getApplicationLabel(info).toString()
      val lLower = label.lowercase()
      val pLower = info.packageName.lowercase()
      if (pm.getLaunchIntentForPackage(info.packageName) == null) continue
      if (lLower == q || pLower == q) {
        bestPkg = info.packageName
        bestLabel = label
        break
      }
      if (lLower.contains(q) || pLower.contains(q)) {
        if (bestPkg == null) {
          bestPkg = info.packageName
          bestLabel = label
        }
      }
    }
    if (bestPkg == null) return mapOf("opened" to false, "error" to "Could not find app \"$query\".")
    if (NotificationStore.isPackageExcluded(ctx, bestPkg, bestLabel)) {
      return mapOf("opened" to false, "error" to "$bestLabel is excluded as a payment/sensitive app.")
    }
    val intent = pm.getLaunchIntentForPackage(bestPkg)?.apply {
      addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
    } ?: return mapOf("opened" to false, "error" to "Cannot launch $bestLabel.")
    ctx.startActivity(intent)
    return mapOf("opened" to true, "app" to bestLabel, "package" to bestPkg)
  }

  fun normalizeWhatsAppPhone(raw: String): String {
    val digits = raw.filter { it.isDigit() }
    return when {
      digits.length == 10 -> "91$digits"
      digits.length == 11 && digits.startsWith("0") -> "91${digits.substring(1)}"
      else -> digits
    }
  }

  fun sendWhatsAppMessage(ctx: Context, phoneOrName: String, message: String): Map<String, Any> {
    val q = phoneOrName.trim()
    val msg = message.trim()
    if (q.isEmpty() || msg.isEmpty()) {
      return mapOf("ok" to false, "error" to "Contact and message are required.")
    }

    var contactName = q
    var rawNumber = if (q.count { it.isDigit() } >= 7) q else ""
    if (rawNumber.isEmpty()) {
      val hits = searchContacts(ctx, q, 5)
      if (hits.isEmpty()) {
        return mapOf("ok" to false, "error" to "Could not find \"$q\" in Contacts.")
      }
      contactName = hits[0]["name"] ?: q
      rawNumber = hits[0]["phone"] ?: ""
    }

    val waPhone = normalizeWhatsAppPhone(rawNumber)
    if (waPhone.length < 7) {
      return mapOf("ok" to false, "error" to "Invalid phone number for $contactName.")
    }

    val a11y = FridayAccessibilityService.instance
    a11y?.armWhatsAppAutoSend()

    val uri = Uri.parse("https://api.whatsapp.com/send?phone=$waPhone&text=${Uri.encode(msg)}")
    val intent = android.content.Intent(android.content.Intent.ACTION_VIEW, uri).apply {
      addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
      if (ctx.packageManager.getLaunchIntentForPackage("com.whatsapp") != null) {
        setPackage("com.whatsapp")
      }
    }
    return try {
      ctx.startActivity(intent)
      mapOf(
        "ok" to true,
        "name" to contactName,
        "phone" to waPhone,
        "message" to msg,
        "autoSent" to (a11y != null),
        "accessibilityEnabled" to (a11y != null),
      )
    } catch (e: Exception) {
      mapOf("ok" to false, "error" to (e.message ?: "Failed to open WhatsApp chat."))
    }
  }

  fun placeWhatsAppCall(ctx: Context, phoneOrName: String, video: Boolean = false): Map<String, Any> {
    val q = phoneOrName.trim()
    if (q.isEmpty()) return mapOf("called" to false, "error" to "Contact name or number is required.")
    if (ctx.packageManager.getLaunchIntentForPackage("com.whatsapp") == null) {
      return mapOf("called" to false, "error" to "WhatsApp is not installed.")
    }

    var contactName = q
    var rawNumber = if (q.count { it.isDigit() } >= 7) q else ""
    if (rawNumber.isEmpty()) {
      val hits = searchContacts(ctx, q, 5)
      if (hits.isNotEmpty()) {
        contactName = hits[0]["name"] ?: q
        rawNumber = hits[0]["phone"] ?: ""
      }
    }
    val waPhone = if (rawNumber.isNotEmpty()) normalizeWhatsAppPhone(rawNumber) else ""
    val tailDigits = waPhone.takeLast(10)

    // First choice: direct native WhatsApp VoIP/video Data URI from ContactsProvider (starts call immediately).
    val mimeType = if (video) {
      "vnd.android.cursor.item/vnd.com.whatsapp.video.call"
    } else {
      "vnd.android.cursor.item/vnd.com.whatsapp.voip.call"
    }
    if (hasPermission(ctx, Manifest.permission.READ_CONTACTS)) {
      try {
        val projection = arrayOf(
          ContactsContract.Data._ID,
          ContactsContract.Data.DISPLAY_NAME,
          ContactsContract.Data.DATA1,
        )
        ctx.contentResolver.query(
          ContactsContract.Data.CONTENT_URI,
          projection,
          "${ContactsContract.Data.MIMETYPE} = ?",
          arrayOf(mimeType),
          null,
        )?.use { c ->
          var bestRowId: String? = null
          var bestName = contactName
          var bestScore = 0
          while (c.moveToNext()) {
            val rowId = c.getString(0) ?: continue
            val disp = c.getString(1).orEmpty().trim()
            val jidDigits = c.getString(2).orEmpty().substringBefore('@').filter { it.isDigit() }
            if (tailDigits.length >= 7 && jidDigits.endsWith(tailDigits)) {
              bestRowId = rowId
              if (disp.isNotEmpty()) bestName = disp
              bestScore = 100
              break
            }
            val s = scoreContactMatch(q, disp, jidDigits)
            if (s > bestScore && s >= 68) {
              bestScore = s
              bestRowId = rowId
              if (disp.isNotEmpty()) bestName = disp
            }
          }
          if (bestRowId != null) {
            val dataUri = Uri.parse("content://com.android.contacts/data/$bestRowId")
            val intent = android.content.Intent(android.content.Intent.ACTION_VIEW).apply {
              setDataAndType(dataUri, mimeType)
              setPackage("com.whatsapp")
              addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            ctx.startActivity(intent)
            return mapOf(
              "called" to true,
              "mode" to if (video) "whatsapp_video" else "whatsapp_voice",
              "name" to bestName,
              "phone" to (rawNumber.ifEmpty { tailDigits }),
              "directCall" to true,
            )
          }
        }
      } catch (_: Exception) {
      }
    }

    // Fallback: open WhatsApp chat via phone number and let Accessibility auto-tap Voice/Video call.
    if (waPhone.length < 7) {
      return mapOf("called" to false, "error" to "Could not find \"$q\" in Contacts or WhatsApp.")
    }
    val a11y = FridayAccessibilityService.instance
    a11y?.armWhatsAppAutoCall(video)
    val uri = Uri.parse("https://api.whatsapp.com/send?phone=$waPhone")
    val intent = android.content.Intent(android.content.Intent.ACTION_VIEW, uri).apply {
      setPackage("com.whatsapp")
      addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    return try {
      ctx.startActivity(intent)
      mapOf(
        "called" to true,
        "mode" to if (video) "whatsapp_video" else "whatsapp_voice",
        "name" to contactName,
        "phone" to waPhone,
        "directCall" to (a11y != null),
      )
    } catch (e: Exception) {
      mapOf("called" to false, "error" to (e.message ?: "Failed to open WhatsApp call."))
    }
  }

  fun encodeWav(pcm: ByteArray, sampleRate: Int = 16000): ByteArray {
    val totalDataLen = pcm.size + 36
    val byteRate = sampleRate * 2
    val h = ByteArray(44)
    h[0] = 'R'.code.toByte(); h[1] = 'I'.code.toByte(); h[2] = 'F'.code.toByte(); h[3] = 'F'.code.toByte()
    h[4] = (totalDataLen and 0xff).toByte(); h[5] = ((totalDataLen shr 8) and 0xff).toByte()
    h[6] = ((totalDataLen shr 16) and 0xff).toByte(); h[7] = ((totalDataLen shr 24) and 0xff).toByte()
    h[8] = 'W'.code.toByte(); h[9] = 'A'.code.toByte(); h[10] = 'V'.code.toByte(); h[11] = 'E'.code.toByte()
    h[12] = 'f'.code.toByte(); h[13] = 'm'.code.toByte(); h[14] = 't'.code.toByte(); h[15] = ' '.code.toByte()
    h[16] = 16; h[20] = 1; h[22] = 1
    h[24] = (sampleRate and 0xff).toByte(); h[25] = ((sampleRate shr 8) and 0xff).toByte()
    h[26] = ((sampleRate shr 16) and 0xff).toByte(); h[27] = ((sampleRate shr 24) and 0xff).toByte()
    h[28] = (byteRate and 0xff).toByte(); h[29] = ((byteRate shr 8) and 0xff).toByte()
    h[30] = ((byteRate shr 16) and 0xff).toByte(); h[31] = ((byteRate shr 24) and 0xff).toByte()
    h[32] = 2; h[34] = 16
    h[36] = 'd'.code.toByte(); h[37] = 'a'.code.toByte(); h[38] = 't'.code.toByte(); h[39] = 'a'.code.toByte()
    h[40] = (pcm.size and 0xff).toByte(); h[41] = ((pcm.size shr 8) and 0xff).toByte()
    h[42] = ((pcm.size shr 16) and 0xff).toByte(); h[43] = ((pcm.size shr 24) and 0xff).toByte()
    return h + pcm
  }

  class VoiceRecorderHandle(
    val record: AudioRecord,
    private val effects: List<android.media.audiofx.AudioEffect>,
  ) {
    fun release() {
      for (fx in effects) {
        try {
          fx.enabled = false
          fx.release()
        } catch (_: Exception) {
        }
      }
      try {
        record.stop()
      } catch (_: Exception) {
      }
      try {
        record.release()
      } catch (_: Exception) {
      }
    }
  }

  /** Creates a 16kHz mono AudioRecord using VOICE_RECOGNITION + NoiseSuppressor/AEC (no AGC pumping). */
  fun createVoiceRecorder(sampleRate: Int = 16000): VoiceRecorderHandle? {
    val minBuf = AudioRecord.getMinBufferSize(
      sampleRate,
      AudioFormat.CHANNEL_IN_MONO,
      AudioFormat.ENCODING_PCM_16BIT,
    ).coerceAtLeast(4096)
    val sources = intArrayOf(MediaRecorder.AudioSource.VOICE_RECOGNITION, MediaRecorder.AudioSource.MIC)
    var rec: AudioRecord? = null
    for (src in sources) {
      try {
        val candidate = AudioRecord(
          src,
          sampleRate,
          AudioFormat.CHANNEL_IN_MONO,
          AudioFormat.ENCODING_PCM_16BIT,
          minBuf,
        )
        if (candidate.state == AudioRecord.STATE_INITIALIZED) {
          rec = candidate
          break
        }
        candidate.release()
      } catch (_: Exception) {
      }
    }
    val active = rec ?: return null
    val effects = mutableListOf<android.media.audiofx.AudioEffect>()
    val sid = active.audioSessionId
    try {
      if (NoiseSuppressor.isAvailable()) {
        NoiseSuppressor.create(sid)?.let {
          it.enabled = true
          effects.add(it)
        }
      }
    } catch (_: Exception) {
    }
    try {
      if (AcousticEchoCanceler.isAvailable()) {
        AcousticEchoCanceler.create(sid)?.let {
          it.enabled = true
          effects.add(it)
        }
      }
    } catch (_: Exception) {
    }
    return VoiceRecorderHandle(active, effects)
  }

  /** Returns top contact display names to bias Whisper speech recognition toward real contacts. */
  fun getContactHints(ctx: Context, limit: Int = 35): List<String> {
    if (!hasPermission(ctx, Manifest.permission.READ_CONTACTS)) return emptyList()
    val names = linkedSetOf<String>()
    try {
      ctx.contentResolver.query(
        ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
        arrayOf(ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME),
        null,
        null,
        "${ContactsContract.CommonDataKinds.Phone.TIMES_CONTACTED} DESC, ${ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME} ASC",
      )?.use { c ->
        while (c.moveToNext() && names.size < limit) {
          val n = c.getString(0).orEmpty().trim()
          if (n.length in 2..32 && !n.all { it.isDigit() }) {
            names.add(n)
          }
        }
      }
    } catch (_: Exception) {
    }
    return names.toList()
  }

  /**
   * Trims dead air and encodes native 16kHz PCM WAV (preserves crisp Hindi/English consonants
   * like Mayank/Pinki for Whisper v3 Turbo while keeping upload compact via silence trimming).
   */
  fun encodeCompactSpeechWav(samples: ShortArray, count: Int, sourceRate: Int = 16000): ByteArray {
    if (count <= 0) return ByteArray(0)
    val pcm = ByteArray(count * 2)
    for (i in 0 until count) {
      val s = samples[i].toInt()
      pcm[i * 2] = (s and 0xff).toByte()
      pcm[i * 2 + 1] = ((s shr 8) and 0xff).toByte()
    }
    return encodeWav(pcm, sourceRate)
  }
}
