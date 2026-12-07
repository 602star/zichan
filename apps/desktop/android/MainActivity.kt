package com.zichan.ledger

import android.content.res.Configuration
import android.graphics.Color
import android.os.Bundle
import android.view.View
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  private fun currentPaperColor(): Int {
    val nightMode = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
    return Color.parseColor(if (nightMode) "#1b1a18" else "#ebe7dc")
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)

    val nightMode = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
    val paperColor = currentPaperColor()
    window.decorView.setBackgroundColor(paperColor)
    WindowCompat.getInsetsController(window, window.decorView).apply {
      isAppearanceLightStatusBars = !nightMode
      isAppearanceLightNavigationBars = !nightMode
    }

    // The WebView must fit between the system bars on Android 15+ (and cutouts
    // in landscape). Use `inset(bars)` rather than zeroing only systemBars so
    // the remaining IME bottom inset does not double-count the navigation bar.
    val content = findViewById<View>(android.R.id.content)
    content.setBackgroundColor(paperColor)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, windowInsets ->
      val types = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
      val bars = windowInsets.getInsets(types)
      view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      windowInsets.inset(bars.left, bars.top, bars.right, bars.bottom)
    }
    ViewCompat.requestApplyInsets(content)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    webView.setBackgroundColor(currentPaperColor())
  }
}
