package com.shaniyadav.friday.notifications

import android.Manifest
import android.content.Context
import android.util.Base64
import kotlin.concurrent.thread
import kotlin.math.sqrt

/**
 * Records voice via calibrated VOICE_RECOGNITION AudioRecord with fast end-of-speech
 * detection, trimmed silence, and compact 8kHz speech WAV encoding.
 */
class SpeechHelper(
  private val ctx: Context,
  private val onAudio: (String, Int, Int) -> Unit,
  private val onErr: (String) -> Unit,
) {
  @Volatile private var recording = false

  fun start(): Boolean {
    if (!PhoneHelper.hasPermission(ctx, Manifest.permission.RECORD_AUDIO)) {
      onErr("Microphone permission is required.")
      return false
    }
    if (recording) return true
    recording = true

    thread(start = true) {
      val sampleRate = 16000
      FridayForegroundService.pauseMicAndAwait(350L)
      val preRoll = FridayForegroundService.consumeRecentPreRoll()

      var handle: PhoneHelper.VoiceRecorderHandle? = null
      try {
        handle = PhoneHelper.createVoiceRecorder(sampleRate)
        val rec = handle?.record
        if (rec == null) {
          onErr("Could not open microphone.")
          return@thread
        }

        val sampleBuf = ShortArray(512) // 32ms chunks
        val maxSamples = (sampleRate * 6.5).toInt()
        val samplesArr = ShortArray(maxSamples)
        var count = 0
        for (i in preRoll.indices) {
          if (count >= maxSamples) break
          samplesArr[count++] = preRoll[i]
        }
        var heardSpeech = false
        var silentChunksAfterSpeech = 0
        var lastActiveCount = count
        var noiseFloor = 160.0
        var peakRms = 550.0
        val startMs = System.currentTimeMillis()

        rec.startRecording()
        while (recording && count < maxSamples) {
          val read = rec.read(sampleBuf, 0, sampleBuf.size)
          if (read <= 0) continue

          var sumSq = 0.0
          for (i in 0 until read) {
            if (count >= maxSamples) break
            val s = sampleBuf[i]
            samplesArr[count++] = s
            val d = s.toDouble()
            sumSq += d * d
          }
          val rms = sqrt(sumSq / read)
          val activeThresh = maxOf(340.0, noiseFloor * 1.8)
          if (rms > peakRms) peakRms = (peakRms * 0.65 + rms * 0.35)
          val stopThresh = if (heardSpeech) maxOf(activeThresh, peakRms * 0.14) else activeThresh
          if (rms > stopThresh) {
            heardSpeech = true
            silentChunksAfterSpeech = 0
            lastActiveCount = count
          } else if (heardSpeech) {
            silentChunksAfterSpeech++
            if (silentChunksAfterSpeech >= 15) break // ~480ms trailing pause
          } else {
            noiseFloor = (noiseFloor * 0.9 + rms * 0.1).coerceIn(70.0, 580.0)
            // Wait up to 4.0s if user hasn't started speaking yet.
            if (count >= preRoll.size + sampleRate * 4) break
          }
        }
        rec.stop()

        val durationMs = (System.currentTimeMillis() - startMs).toInt()
        if (!heardSpeech || lastActiveCount < 3200) {
          onErr("Didn't hear anything — tap the mic and speak clearly.")
          return@thread
        }

        val trimmedCount = minOf(count, lastActiveCount + (sampleRate * 0.16).toInt())
        val enrolled = VoicePrintHelper.getProfile(ctx)
        val matchPct = enrolled?.let { VoicePrintHelper.similarityScore(it, samplesArr, trimmedCount) } ?: 100
        val wavBytes = PhoneHelper.encodeCompactSpeechWav(samplesArr, trimmedCount, sampleRate)
        val base64Wav = Base64.encodeToString(wavBytes, Base64.NO_WRAP)
        onAudio(base64Wav, matchPct, durationMs)
      } catch (e: Exception) {
        onErr(e.message ?: "Voice recording failed.")
      } finally {
        recording = false
        handle?.release()
        FridayForegroundService.setMicPaused(false)
      }
    }
    return true
  }

  fun stop() {
    recording = false
  }
}
