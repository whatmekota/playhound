package io.github.whatmekota.playhound.app

import android.graphics.Bitmap
import com.getcapacitor.Bridge
import com.getcapacitor.BridgeWebChromeClient

/**
 * Capacitor's own chrome client (file chooser, camera and microphone
 * prompts, the console, alert and confirm) with one change: no default
 * video poster.
 *
 * A <video> without a poster of its own shows the WebView's default one
 * until its first frame is in: a grey screen with a big black play button,
 * over the whole element. The slideshow and the media wall load one video
 * after another, so it flashed up for a second or more each time. One
 * transparent pixel instead leaves whatever is under the video in view.
 *
 * MainActivity sets it on the bridge's WebView, in place of the one
 * Capacitor made.
 */
class PhChromeClient(bridge: Bridge) : BridgeWebChromeClient(bridge) {
    override fun getDefaultVideoPoster(): Bitmap = blank

    private companion object {
        val blank: Bitmap by lazy { Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888) }
    }
}
