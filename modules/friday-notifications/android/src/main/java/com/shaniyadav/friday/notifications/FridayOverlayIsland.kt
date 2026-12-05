package com.shaniyadav.friday.notifications

import android.animation.ObjectAnimator
import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.animation.AccelerateDecelerateInterpolator
import android.widget.LinearLayout

/**
 * Tiny Siri-style animated Dynamic Island pill tucked neatly into the top cutout/status bar
 * (no text, no icons — pure smooth wave animation).
 */
object FridayOverlayIsland {
  private val main = Handler(Looper.getMainLooper())
  private var windowManager: WindowManager? = null
  private var rootView: LinearLayout? = null
  private val bars = mutableListOf<View>()
  private val anims = mutableListOf<ObjectAnimator>()
  private var hideRunnable: Runnable? = null

  private val WAVE_COLORS = listOf(
    "#38BDF8",
    "#60A5FA",
    "#A78BFA",
    "#F472B6",
    "#2DD4BF",
    "#60A5FA",
    "#38BDF8",
  )

  fun canDraw(ctx: Context): Boolean =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) Settings.canDrawOverlays(ctx) else true

  fun show(
    ctx: Context,
    mode: String,
    @Suppress("UNUSED_PARAMETER") message: String = "",
    autoHideMs: Long = 0L,
  ) {
    if (!canDraw(ctx)) return
    val appCtx = ctx.applicationContext
    main.post {
      hideRunnable?.let { main.removeCallbacks(it) }
      hideRunnable = null
      try {
        if (rootView == null) buildOverlay(appCtx)
        applyAnimation(appCtx, mode)
        if (autoHideMs > 0L) {
          val r = Runnable { hideInternal() }
          hideRunnable = r
          main.postDelayed(r, autoHideMs)
        }
      } catch (_: Exception) {
      }
    }
  }

  fun hide() {
    main.post {
      hideRunnable?.let { main.removeCallbacks(it) }
      hideRunnable = null
      hideInternal()
    }
  }

  private fun hideInternal() {
    anims.forEach { it.cancel() }
    anims.clear()
    rootView?.let { v ->
      try {
        windowManager?.removeView(v)
      } catch (_: Exception) {
      }
    }
    rootView = null
    bars.clear()
  }

  private fun dp(ctx: Context, v: Float): Int =
    TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, ctx.resources.displayMetrics).toInt()

  private fun buildOverlay(ctx: Context) {
    val wm = ctx.getSystemService(Context.WINDOW_SERVICE) as WindowManager
    windowManager = wm

    val container = LinearLayout(ctx).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER
      setPadding(dp(ctx, 10f), dp(ctx, 4f), dp(ctx, 10f), dp(ctx, 4f))
      background = GradientDrawable().apply {
        cornerRadius = dp(ctx, 14f).toFloat()
        setColor(Color.parseColor("#FA020612"))
        setStroke(dp(ctx, 1f), Color.parseColor("#38BDF8"))
      }
      elevation = dp(ctx, 8f).toFloat()
      setOnClickListener { hide() }
    }

    bars.clear()
    val heights = listOf(6f, 10f, 13f, 15f, 13f, 10f, 6f)
    for (i in 0 until 7) {
      val bar = View(ctx).apply {
        val w = dp(ctx, 2.5f)
        val h = dp(ctx, heights[i])
        layoutParams = LinearLayout.LayoutParams(w, h).apply {
          marginStart = if (i == 0) 0 else dp(ctx, 3f)
        }
        background = GradientDrawable().apply {
          cornerRadius = dp(ctx, 2f).toFloat()
          setColor(Color.parseColor(WAVE_COLORS[i]))
        }
      }
      bars.add(bar)
      container.addView(bar)
    }

    val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
    } else {
      @Suppress("DEPRECATION")
      WindowManager.LayoutParams.TYPE_PHONE
    }

    val lp = WindowManager.LayoutParams(
      dp(ctx, 76f),
      dp(ctx, 22f),
      type,
      WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
        WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
        WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
        WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
      PixelFormat.TRANSLUCENT,
    ).apply {
      gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
      y = dp(ctx, 5f)
    }

    wm.addView(container, lp)
    rootView = container
  }

  private fun applyAnimation(ctx: Context, mode: String) {
    val borderHex = when (mode) {
      "listening" -> "#38BDF8"
      "thinking" -> "#A78BFA"
      "speaking" -> "#2DD4BF"
      "alert" -> "#F59E0B"
      else -> "#38BDF8"
    }
    (rootView?.background as? GradientDrawable)?.setStroke(dp(ctx, 1f), Color.parseColor(borderHex))

    anims.forEach { it.cancel() }
    anims.clear()

    val baseDuration = when (mode) {
      "listening" -> 260L
      "speaking" -> 280L
      "thinking" -> 420L
      else -> 460L
    }
    val minScale = 0.25f
    val maxScale = if (mode == "thinking") 0.95f else 1.25f
    val interp = AccelerateDecelerateInterpolator()

    bars.forEachIndexed { i, bar ->
      val anim = ObjectAnimator.ofFloat(bar, View.SCALE_Y, minScale, maxScale).apply {
        duration = baseDuration + (i % 3) * 55L
        startDelay = i * 55L
        interpolator = interp
        repeatCount = ValueAnimator.INFINITE
        repeatMode = ValueAnimator.REVERSE
        start()
      }
      anims.add(anim)
    }
  }
}
