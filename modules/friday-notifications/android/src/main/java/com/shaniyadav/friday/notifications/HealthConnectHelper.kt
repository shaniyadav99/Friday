package com.shaniyadav.friday.notifications

import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Log
import androidx.annotation.RequiresApi
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.PermissionController
import androidx.health.connect.client.changes.UpsertionChange
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.BodyTemperatureRecord
import androidx.health.connect.client.records.HeartRateRecord
import androidx.health.connect.client.records.HeartRateVariabilityRmssdRecord
import androidx.health.connect.client.records.OxygenSaturationRecord
import androidx.health.connect.client.records.Record
import androidx.health.connect.client.records.RespiratoryRateRecord
import androidx.health.connect.client.records.RestingHeartRateRecord
import androidx.health.connect.client.records.SleepSessionRecord
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.WeightRecord
import androidx.health.connect.client.request.ChangesTokenRequest
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.time.TimeRangeFilter
import java.time.Instant
import java.time.temporal.ChronoUnit
import kotlin.reflect.KClass

object HealthConnectHelper {
  private const val TAG = "FridayHealthConnect"
  const val PERM_BACKGROUND = "android.permission.health.READ_HEALTH_DATA_IN_BACKGROUND"

  val RECORD_TYPES: Set<KClass<out Record>> = setOf(
    HeartRateRecord::class,
    RestingHeartRateRecord::class,
    HeartRateVariabilityRmssdRecord::class,
    OxygenSaturationRecord::class,
    StepsRecord::class,
    SleepSessionRecord::class,
    BodyTemperatureRecord::class,
    RespiratoryRateRecord::class,
    WeightRecord::class,
  )

  val DATA_PERMISSIONS: Set<String> = RECORD_TYPES.map { HealthPermission.getReadPermission(it) }.toSet()

  val ALL_PERMISSIONS: Set<String> = if (Build.VERSION.SDK_INT >= 35 || Build.VERSION.SDK_INT >= 34) {
    DATA_PERMISSIONS + PERM_BACKGROUND
  } else {
    DATA_PERMISSIONS
  }

  fun sdkStatus(ctx: Context): String {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return "unavailable"
    return when (HealthConnectClient.getSdkStatus(ctx)) {
      HealthConnectClient.SDK_AVAILABLE -> "available"
      HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED -> "update_required"
      else -> "unavailable"
    }
  }

  fun createPermissionRequestIntent(ctx: Context): Intent {
    val contract = PermissionController.createRequestPermissionResultContract()
    return contract.createIntent(ctx, ALL_PERMISSIONS)
  }

  suspend fun getStatus(ctx: Context): Map<String, Any> {
    val status = sdkStatus(ctx)
    if (status != "available") {
      return mapOf(
        "sdkStatus" to status,
        "granted" to false,
        "backgroundGranted" to false,
        "grantedCount" to 0,
        "totalCount" to DATA_PERMISSIONS.size,
      )
    }
    return try {
      val client = HealthConnectClient.getOrCreate(ctx)
      val granted = client.permissionController.getGrantedPermissions()
      val dataGranted = DATA_PERMISSIONS.count { granted.contains(it) }
      mapOf(
        "sdkStatus" to status,
        "granted" to (dataGranted > 0),
        "allGranted" to granted.containsAll(DATA_PERMISSIONS),
        "backgroundGranted" to granted.contains(PERM_BACKGROUND),
        "grantedCount" to dataGranted,
        "totalCount" to DATA_PERMISSIONS.size,
      )
    } catch (e: Exception) {
      Log.w(TAG, "getStatus failed", e)
      mapOf(
        "sdkStatus" to status,
        "granted" to false,
        "backgroundGranted" to false,
        "grantedCount" to 0,
        "totalCount" to DATA_PERMISSIONS.size,
      )
    }
  }

  @RequiresApi(Build.VERSION_CODES.O)
  private fun mapRecord(record: Record, out: MutableList<Map<String, Any>>) {
    val source = record.metadata.dataOrigin.packageName
    when (record) {
      is HeartRateRecord -> {
        for (s in record.samples) {
          out.add(
            mapOf(
              "metric" to "heart_rate",
              "ts" to s.time.toEpochMilli().toDouble(),
              "value" to s.beatsPerMinute.toDouble(),
              "unit" to "bpm",
              "source" to source,
            ),
          )
        }
      }
      is RestingHeartRateRecord -> {
        out.add(
          mapOf(
            "metric" to "resting_heart_rate",
            "ts" to record.time.toEpochMilli().toDouble(),
            "value" to record.beatsPerMinute.toDouble(),
            "unit" to "bpm",
            "source" to source,
          ),
        )
      }
      is HeartRateVariabilityRmssdRecord -> {
        out.add(
          mapOf(
            "metric" to "hrv",
            "ts" to record.time.toEpochMilli().toDouble(),
            "value" to record.heartRateVariabilityMillis,
            "unit" to "ms",
            "source" to source,
          ),
        )
      }
      is OxygenSaturationRecord -> {
        out.add(
          mapOf(
            "metric" to "spo2",
            "ts" to record.time.toEpochMilli().toDouble(),
            "value" to record.percentage.value,
            "unit" to "%",
            "source" to source,
          ),
        )
      }
      is StepsRecord -> {
        out.add(
          mapOf(
            "metric" to "steps",
            "ts" to record.endTime.toEpochMilli().toDouble(),
            "value" to record.count.toDouble(),
            "unit" to "count",
            "source" to source,
          ),
        )
      }
      is SleepSessionRecord -> {
        val mins = (record.endTime.toEpochMilli() - record.startTime.toEpochMilli()) / 60_000.0
        if (mins > 0) {
          out.add(
            mapOf(
              "metric" to "sleep_session",
              "ts" to record.endTime.toEpochMilli().toDouble(),
              "value" to mins,
              "unit" to "min",
              "source" to source,
            ),
          )
        }
      }
      is BodyTemperatureRecord -> {
        out.add(
          mapOf(
            "metric" to "body_temperature",
            "ts" to record.time.toEpochMilli().toDouble(),
            "value" to record.temperature.inCelsius,
            "unit" to "C",
            "source" to source,
          ),
        )
      }
      is RespiratoryRateRecord -> {
        out.add(
          mapOf(
            "metric" to "respiratory_rate",
            "ts" to record.time.toEpochMilli().toDouble(),
            "value" to record.rate,
            "unit" to "rpm",
            "source" to source,
          ),
        )
      }
      is WeightRecord -> {
        out.add(
          mapOf(
            "metric" to "weight",
            "ts" to record.time.toEpochMilli().toDouble(),
            "value" to record.weight.inKilograms,
            "unit" to "kg",
            "source" to source,
          ),
        )
      }
    }
  }

  @RequiresApi(Build.VERSION_CODES.O)
  private suspend fun <T : Record> readTypeSince(
    client: HealthConnectClient,
    type: KClass<T>,
    start: Instant,
    end: Instant,
    out: MutableList<Map<String, Any>>,
  ) {
    try {
      var pageToken: String? = null
      do {
        val res = client.readRecords(
          ReadRecordsRequest(
            recordType = type,
            timeRangeFilter = TimeRangeFilter.between(start, end),
            pageToken = pageToken,
          ),
        )
        for (rec in res.records) mapRecord(rec, out)
        pageToken = res.pageToken
      } while (pageToken != null)
    } catch (_: SecurityException) {
      // Permission for this specific metric not granted yet.
    } catch (e: Exception) {
      Log.w(TAG, "readRecords failed for ${type.simpleName}", e)
    }
  }

  /**
   * Incremental sync via Health Connect ChangesToken.
   * On first run (or expired token), backfills the last 7 days for granted types and obtains a fresh token.
   */
  suspend fun syncChanges(ctx: Context): List<Map<String, Any>> {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || sdkStatus(ctx) != "available") return emptyList()
    val client = HealthConnectClient.getOrCreate(ctx)
    val granted = client.permissionController.getGrantedPermissions()
    val grantedTypes = RECORD_TYPES.filter { granted.contains(HealthPermission.getReadPermission(it)) }.toSet()
    if (grantedTypes.isEmpty()) return emptyList()

    val samples = mutableListOf<Map<String, Any>>()
    val token = NotificationStore.getHealthChangesToken(ctx)

    if (!token.isNullOrBlank()) {
      var expired = false
      var currentToken: String = token
      try {
        while (true) {
          val res = client.getChanges(currentToken)
          if (res.changesTokenExpired) {
            expired = true
            break
          }
          for (ch in res.changes) {
            if (ch is UpsertionChange) {
              mapRecord(ch.record, samples)
            }
          }
          currentToken = res.nextChangesToken
          if (!res.hasMore) break
        }
        if (!expired) {
          NotificationStore.setHealthChangesToken(ctx, currentToken)
          return samples
        }
      } catch (e: Exception) {
        Log.w(TAG, "getChanges failed, resetting token", e)
        expired = true
      }
      if (!expired) return samples
    }

    // Initial backfill (last 7 days) + acquire fresh ChangesToken.
    val now = Instant.now()
    val start = now.minus(7, ChronoUnit.DAYS)
    for (type in grantedTypes) {
      readTypeSince(client, type, start, now, samples)
    }
    try {
      val fresh = client.getChangesToken(ChangesTokenRequest(recordTypes = grantedTypes))
      NotificationStore.setHealthChangesToken(ctx, fresh)
    } catch (e: Exception) {
      Log.w(TAG, "getChangesToken failed", e)
    }
    return samples
  }
}
