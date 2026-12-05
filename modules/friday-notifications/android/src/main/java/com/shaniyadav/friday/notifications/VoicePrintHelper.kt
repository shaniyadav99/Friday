package com.shaniyadav.friday.notifications

import android.Manifest
import android.content.Context
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import org.json.JSONObject
import java.io.File
import kotlin.concurrent.thread
import kotlin.math.abs
import kotlin.math.sqrt

/**
 * Records a short enrollment sample of the user's voice and builds an offline
 * acoustic signature (estimated pitch + zero-crossing rate + energy).
 */
object VoicePrintHelper {
  private const val SAMPLE_RATE = 16000

  data class VoiceProfile(
    val enrolled: Boolean,
    val pitchHz: Double,
    val zcr: Double,
    val rms: Double,
    val createdAt: Long,
  )

  fun getProfile(ctx: Context): VoiceProfile? {
    val raw = NotificationStore.getVoiceProfileJson(ctx) ?: return null
    return try {
      val o = JSONObject(raw)
      VoiceProfile(
        enrolled = o.optBoolean("enrolled", false),
        pitchHz = o.optDouble("pitchHz", 0.0),
        zcr = o.optDouble("zcr", 0.0),
        rms = o.optDouble("rms", 0.0),
        createdAt = o.optLong("createdAt", 0L),
      )
    } catch (_: Exception) {
      null
    }
  }

  fun enrollSampleAsync(
    ctx: Context,
    durationMs: Int = 3500,
    onDone: (Boolean, String, VoiceProfile?) -> Unit,
  ) {
    if (!PhoneHelper.hasPermission(ctx, Manifest.permission.RECORD_AUDIO)) {
      onDone(false, "Microphone permission is required.", null)
      return
    }
    thread(start = true) {
      FridayForegroundService.setMicPaused(true)
      val minBuf = AudioRecord.getMinBufferSize(
        SAMPLE_RATE,
        AudioFormat.CHANNEL_IN_MONO,
        AudioFormat.ENCODING_PCM_16BIT,
      ).coerceAtLeast(SAMPLE_RATE)

      var recorder: AudioRecord? = null
      try {
        recorder = AudioRecord(
          MediaRecorder.AudioSource.MIC,
          SAMPLE_RATE,
          AudioFormat.CHANNEL_IN_MONO,
          AudioFormat.ENCODING_PCM_16BIT,
          minBuf,
        )
        if (recorder.state != AudioRecord.STATE_INITIALIZED) {
          onDone(false, "Could not initialize microphone.", null)
          return@thread
        }

        val totalSamples = (SAMPLE_RATE * durationMs) / 1000
        val allSamples = ShortArray(totalSamples)
        var offset = 0
        val buf = ShortArray(1024)

        recorder.startRecording()
        while (offset < totalSamples) {
          val read = recorder.read(buf, 0, minOf(buf.size, totalSamples - offset))
          if (read > 0) {
            System.arraycopy(buf, 0, allSamples, offset, read)
            offset += read
          } else {
            break
          }
        }
        recorder.stop()

        val features = analyzeSamples(allSamples, offset)
        if (features == null || features.rms < 120.0) {
          onDone(false, "Voice was too quiet. Please speak clearly near the mic.", null)
          return@thread
        }

        saveSamplePcm(ctx, allSamples, offset)
        val json = JSONObject()
          .put("enrolled", true)
          .put("pitchHz", features.pitchHz)
          .put("zcr", features.zcr)
          .put("rms", features.rms)
          .put("createdAt", features.createdAt)
        NotificationStore.setVoiceProfileJson(ctx, json.toString())
        onDone(true, "Voice profile saved.", features)
      } catch (e: Exception) {
        onDone(false, e.message ?: "Voice recording failed.", null)
      } finally {
        try {
          recorder?.release()
        } catch (_: Exception) {
        }
        FridayForegroundService.setMicPaused(false)
      }
    }
  }

  fun similarityScore(enrolled: VoiceProfile, samples: ShortArray, len: Int): Int {
    val current = analyzeSamples(samples, len) ?: return 50
    val pitchDiff = abs(enrolled.pitchHz - current.pitchHz) / enrolled.pitchHz.coerceAtLeast(80.0)
    val zcrDiff = abs(enrolled.zcr - current.zcr) / enrolled.zcr.coerceAtLeast(0.05)
    val penalty = (pitchDiff * 70.0) + (zcrDiff * 30.0)
    return (100.0 - penalty).toInt().coerceIn(0, 100)
  }

  fun analyzeSamples(samples: ShortArray, len: Int): VoiceProfile? {
    if (len < 1600) return null
    var sumSq = 0.0
    var crossings = 0
    for (i in 0 until len) {
      val s = samples[i].toDouble()
      sumSq += s * s
      if (i > 0 && ((samples[i - 1] >= 0 && samples[i] < 0) || (samples[i - 1] < 0 && samples[i] >= 0))) {
        crossings++
      }
    }
    val rms = sqrt(sumSq / len)
    val zcr = crossings.toDouble() / len

    // Estimate fundamental pitch (70 Hz - 350 Hz) via frame autocorrelation on active speech.
    val frameSize = 1024
    val minLag = SAMPLE_RATE / 350
    val maxLag = SAMPLE_RATE / 70
    val pitchEstimates = mutableListOf<Double>()

    var start = 0
    while (start + frameSize <= len) {
      var frameEnergy = 0.0
      for (i in start until start + frameSize) {
        val v = samples[i].toDouble()
        frameEnergy += v * v
      }
      if (sqrt(frameEnergy / frameSize) > rms * 0.65) {
        var bestLag = -1
        var bestCorr = 0.0
        for (lag in minLag..maxLag) {
          var corr = 0.0
          for (i in 0 until frameSize - lag) {
            corr += samples[start + i].toDouble() * samples[start + i + lag].toDouble()
          }
          if (corr > bestCorr) {
            bestCorr = corr
            bestLag = lag
          }
        }
        if (bestLag > 0 && bestCorr > 0) {
          pitchEstimates.add(SAMPLE_RATE.toDouble() / bestLag)
        }
      }
      start += frameSize / 2
    }

    val pitchHz = if (pitchEstimates.isNotEmpty()) {
      pitchEstimates.sorted()[pitchEstimates.size / 2]
    } else {
      150.0
    }
    return VoiceProfile(
      enrolled = true,
      pitchHz = pitchHz,
      zcr = zcr,
      rms = rms,
      createdAt = System.currentTimeMillis(),
    )
  }

  private fun saveSamplePcm(ctx: Context, samples: ShortArray, len: Int) {
    val file = File(ctx.filesDir, "boss_voice.pcm")
    file.outputStream().use { out ->
      val bytes = ByteArray(len * 2)
      for (i in 0 until len) {
        val v = samples[i].toInt()
        bytes[i * 2] = (v and 0xff).toByte()
        bytes[i * 2 + 1] = ((v shr 8) and 0xff).toByte()
      }
      out.write(bytes)
    }
  }
}
