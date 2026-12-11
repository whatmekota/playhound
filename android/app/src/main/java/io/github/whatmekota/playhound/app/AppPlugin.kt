package io.github.whatmekota.playhound.app

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.ApplicationInfo
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import android.provider.Settings
import android.util.Base64
import android.view.WindowManager
import android.webkit.MimeTypeMap
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.ActivityResult
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import io.github.whatmekota.playhound.net.LocalServer
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The app itself (src/lib/android/app.ts is the page's side):
 *
 * - info: version, and whether this is a debug build (a release build
 *   cannot update one: they are signed with different keys).
 * - share: Android's share sheet for a file the page made (the share card).
 * - saveAs: Android's own screen for where a new file goes (a backup, a
 *   script, a plugin's files.save); the page then writes it.
 * - setFullscreen: the player's fullscreen. The WebView's own (the page's
 *   requestFullscreen) is turned down by Capacitor, so the page fills itself
 *   and this hides Android's status and navigation bars (a swipe from the
 *   edge shows them for a moment), turns a wide video sideways, and makes
 *   Back leave fullscreen ("fullscreenBack") instead of the app.
 * - setBarColors / setBarsHidden: the status and navigation bars in the
 *   theme's background colour, with icons that show on it, or hidden for
 *   good (Settings → Appearance; a swipe from the edge shows them for a
 *   moment). The player's fullscreen hides them too, and leaving it goes
 *   back to that setting.
 * - insetsLog: the last changes to the window's insets and the page's room
 *   in it, for Settings → Android app → Copy report (keepPageRoom).
 * - downloadUpdate / cancelUpdate / installUpdate / canInstall: the in-app
 *   updater. The APK goes to the app's cache ("updates/"), is checked
 *   against the SHA-256 GitHub lists for it, and is handed to Android's
 *   package installer through the FileProvider; Android itself refuses one
 *   signed with another key than the installed app.
 * - The app lock (src/stores/privacyStore.ts): "away" when the app goes out
 *   of sight and comes back, setSecure (blank in recent apps),
 *   and biometricStatus / authenticate for unlocking with a fingerprint or face.
 */
@CapacitorPlugin(name = "PhApp")
class AppPlugin : Plugin() {
    companion object {
        /**
         * The activity started another one (MainActivity.startActivityForResult)
         * and has not been back in front since: a picker, the share sheet, the
         * forum's sign-in. Going out of sight for one of those is not walking
         * away, and the app lock gives it a minute.
         */
        @Volatile private var ownLaunch = false

        @JvmStatic
        fun markOwnLaunch(on: Boolean) {
            ownLaunch = on
        }

        /** Inset changes kept for the report (noteInsets). */
        private const val INSET_LINES = 60
    }

    private val work = Executors.newCachedThreadPool { r -> Thread(r, "ph-app").apply { isDaemon = true } }
    private val cancel = AtomicBoolean(false)

    override fun handleOnDestroy() {
        cancel.set(true)
        work.shutdownNow()
    }

    private fun background(call: PluginCall, body: () -> Unit) {
        try {
            work.execute {
                try {
                    body()
                }
                catch (e: Throwable) {
                    call.reject(e.message ?: e.javaClass.simpleName)
                }
            }
        }
        catch (_: java.util.concurrent.RejectedExecutionException) {
            call.reject("The app is closing")
        }
    }

    private val authority get() = "${context.packageName}.fileprovider"

    @PluginMethod
    fun info(call: PluginCall) {
        val pm = context.packageManager
        val pkg = pm.getPackageInfo(context.packageName, 0)
        @Suppress("DEPRECATION")
        val code = if (Build.VERSION.SDK_INT >= 28) pkg.longVersionCode else pkg.versionCode.toLong()
        call.resolve(
            JSObject()
                .put("version", pkg.versionName)
                .put("code", code)
                .put("debug", (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0)
                .put("sdk", Build.VERSION.SDK_INT),
        )
    }

    // ── Fullscreen ───────────────────────────────────────────────────────────

    private var fullscreenBack: OnBackPressedCallback? = null

    /**
     * { on, landscape? }: hide the system bars (on), or put them back as the
     * user has them (setBarsHidden); landscape turns the phone sideways while on.
     */
    @PluginMethod
    fun setFullscreen(call: PluginCall) {
        val on = call.getBoolean("on", false) ?: false
        val landscape = call.getBoolean("landscape", false) ?: false
        val act = activity ?: return call.reject("No activity")
        act.runOnUiThread {
            fullscreen = on
            applyBars(act)
            if (on) {
                act.requestedOrientation =
                    if (landscape) ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE else ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
                if (fullscreenBack == null) {
                    val cb = object : OnBackPressedCallback(true) {
                        override fun handleOnBackPressed() {
                            notifyListeners("fullscreenBack", JSObject())
                        }
                    }
                    act.onBackPressedDispatcher.addCallback(act, cb)
                    fullscreenBack = cb
                }
            }
            else {
                act.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
                fullscreenBack?.remove()
                fullscreenBack = null
            }
            call.resolve()
        }
    }

    // ── System bars ──────────────────────────────────────────────────────────

    /** The theme's background, behind the bars. Until the page sends it, the splash's (res/values/styles.xml). */
    private var barColor = Color.rgb(8, 8, 10)

    /** A light background: dark icons on it. */
    private var barsLight = false

    /** The user's "Hide the status and navigation bars" (src/composables/useSystemBars.ts). */
    private var barsHidden = false

    /** The player's fullscreen (setFullscreen): the bars are hidden whatever the setting. */
    private var fullscreen = false

    /** { color: "#rrggbb", light }: the bars in this colour; `light` for a light one, which gets dark icons. */
    @PluginMethod
    fun setBarColors(call: PluginCall) {
        val color = try {
            Color.parseColor(call.getString("color") ?: "")
        }
        catch (_: IllegalArgumentException) {
            return call.reject("Not a colour")
        }
        val light = call.getBoolean("light", false) ?: false
        val act = activity ?: return call.reject("No activity")
        act.runOnUiThread {
            barColor = color or 0xFF000000.toInt()
            barsLight = light
            applyBars(act)
            call.resolve()
        }
    }

    /** { hidden }: the bars hidden for good (a swipe from the edge shows them for a moment), or back. */
    @PluginMethod
    fun setBarsHidden(call: PluginCall) {
        val hidden = call.getBoolean("hidden", false) ?: false
        val act = activity ?: return call.reject("No activity")
        act.runOnUiThread {
            barsHidden = hidden
            applyBars(act)
            call.resolve()
        }
    }

    /**
     * The bars as they should be now. Main thread.
     *
     * The page is kept clear of the bars with padding on the window's decor
     * view (keepPageRoom), so what shows behind them is that view's
     * background (every app draws edge to edge on Android 15 and newer);
     * older Androids paint the bars in their own colour over it. Both get
     * the same. In the player's fullscreen it is black, for the edges a
     * camera cutout keeps clear beside the video. Android 7 can't make the
     * navigation buttons dark, so a light theme gets black bars there.
     */
    private fun applyBars(act: Activity) {
        val window = act.window
        val decor = window.decorView
        val light = barsLight && !fullscreen && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
        val color = if (fullscreen || (barsLight && !light)) Color.BLACK else barColor
        decor.setBackgroundColor(color)
        @Suppress("DEPRECATION")
        run {
            window.statusBarColor = color
            window.navigationBarColor = color
        }
        // No grey veil over the navigation buttons.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) window.isNavigationBarContrastEnforced = false
        // Into the camera cutout's band always. In the default mode (Android
        // 9 to 14) a window with the status bar hidden stays out of that band,
        // and a swipe showing the bars for a moment let it in: the window grew
        // by the notch, the page moved down with it and jumped back once the
        // bars hid again (a tester, bars hidden). Its edge stays clear all the
        // same: keepPageRoom pads by the cutout. Android 15 and newer do this
        // for every app drawing edge to edge.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P &&
            window.attributes.layoutInDisplayCutoutMode != WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES) {
            window.attributes = window.attributes.also {
                it.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            }
        }
        val bars = WindowCompat.getInsetsController(window, decor)
        bars.isAppearanceLightStatusBars = light
        bars.isAppearanceLightNavigationBars = light
        if (fullscreen || barsHidden) {
            bars.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            bars.hide(WindowInsetsCompat.Type.systemBars())
        }
        else bars.show(WindowInsetsCompat.Type.systemBars())
        // The page's room depends on whether they are hidden (keepPageRoom).
        decor.requestApplyInsets()
    }

    /**
     * The page's room in the window, as padding on the decor view: clear of
     * the status and navigation bars and of a camera cutout, and of the
     * keyboard while it is up. Capacitor's SystemBars does this too (its
     * "css" insets handling, the default: the page has no viewport-fit=cover,
     * so it never hands the insets to the page instead), and this takes its
     * place for one difference. While the bars are hidden (the setting, the
     * player's fullscreen) they leave the page alone: a swipe in from the
     * edge shows them for a moment, a phone that reported them as there for
     * that moment got the page squeezed by their height and let go again with
     * every swipe, and the whole app jumped up and down (a tester, swiping on
     * the bottom bar with the bars hidden). Now they only draw over the page
     * for that moment, which is how Android means them. A cutout still keeps
     * its edge clear, as before.
     *
     * Main thread. SystemBars sets its listener once, in its own load(),
     * which runs before this plugin's: this one replaces it.
     */
    private fun keepPageRoom(act: Activity) {
        val decor = act.window.decorView
        val barsAndCutout = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
        val ime = WindowInsetsCompat.Type.ime()
        ViewCompat.setOnApplyWindowInsetsListener(decor) { v, insets ->
            val hidden = fullscreen || barsHidden
            // Hidden bars shown for a moment by a swipe: the room stays as it
            // was. Some phones report more than the bars then (a tester on
            // Android 17 still had the page moving down by the camera notch
            // until a touch hid the bars again).
            val held = lastRoom
            val passing = hidden && held != null &&
                (insets.isVisible(WindowInsetsCompat.Type.statusBars()) || insets.isVisible(WindowInsetsCompat.Type.navigationBars()))
            val room = if (passing && held != null) held else insets.getInsets(if (hidden) WindowInsetsCompat.Type.displayCutout() else barsAndCutout)
            lastRoom = room
            val bottom = if (insets.isVisible(ime)) insets.getInsets(ime).bottom else room.bottom
            v.setPadding(room.left, room.top, room.right, bottom)
            noteInsets(insets, passing, Insets.of(room.left, room.top, room.right, bottom))
            // What the padding took is gone for the views inside. Zero rather
            // than CONSUMED, as in SystemBars: CONSUMED keeps the WebView from
            // working out its safe area again (crbug.com/461332423).
            WindowInsetsCompat.Builder(insets).setInsets(barsAndCutout, Insets.NONE).build()
        }
        decor.requestApplyInsets()
    }

    /** The room the page last got (keepPageRoom). */
    private var lastRoom: Insets? = null

    private val insetLines = ArrayDeque<String>()
    private var lastInsetLine = ""

    private fun Insets.short() = "$left,$top,$right,$bottom"

    /**
     * One line per change of what the window reports and the room the page
     * got, the last INSET_LINES of them: what moved, when a tester's page
     * shifts on a phone we don't have. Main thread.
     */
    private fun noteInsets(insets: WindowInsetsCompat, held: Boolean, pad: Insets) {
        val status = WindowInsetsCompat.Type.statusBars()
        val nav = WindowInsetsCompat.Type.navigationBars()
        val ime = WindowInsetsCompat.Type.ime()
        val cut = insets.displayCutout
        val line = buildString {
            append(if (fullscreen) "fullscreen" else if (barsHidden) "bars hidden" else "bars shown")
            if (held) append(" (held)")
            append(" | pad ").append(pad.short())
            append(" | status ").append(insets.getInsets(status).short()).append(if (insets.isVisible(status)) " on" else " off")
            append(" | nav ").append(insets.getInsets(nav).short()).append(if (insets.isVisible(nav)) " on" else " off")
            append(" | cutout ").append(insets.getInsets(WindowInsetsCompat.Type.displayCutout()).short())
            if (cut != null) append(" (safe ${cut.safeInsetLeft},${cut.safeInsetTop},${cut.safeInsetRight},${cut.safeInsetBottom})")
            append(" | tappable ").append(insets.getInsets(WindowInsetsCompat.Type.tappableElement()).short())
            if (insets.isVisible(ime)) append(" | keyboard ").append(insets.getInsets(ime).bottom)
        }
        if (line == lastInsetLine) return
        lastInsetLine = line
        val time = SimpleDateFormat("HH:mm:ss.SSS", Locale.US).format(Date())
        synchronized(insetLines) {
            insetLines.addLast("$time $line")
            while (insetLines.size > INSET_LINES) insetLines.removeFirst()
        }
    }

    /** { log }: the window's last inset changes, oldest first (noteInsets). */
    @PluginMethod
    fun insetsLog(call: PluginCall) {
        val log = synchronized(insetLines) { insetLines.joinToString("\n") }
        call.resolve(JSObject().put("log", log))
    }

    override fun load() {
        // SystemBars is loaded before this plugin and also starts by setting
        // the bars (to follow the phone's dark mode) and its insets listener:
        // after it, on the main thread.
        bridge.executeOnMainThread {
            activity?.let {
                keepPageRoom(it)
                applyBars(it)
            }
        }
    }

    override fun handleOnConfigurationChanged(newConfig: Configuration) {
        super.handleOnConfigurationChanged(newConfig)
        // SystemBars puts its own background and icons back when the phone
        // turns or its dark mode changes; these again once it has.
        val act = activity ?: return
        act.window.decorView.post { applyBars(act) }
    }

    // ── Back ─────────────────────────────────────────────────────────────────

    private var pageBack: OnBackPressedCallback? = null

    /**
     * { on }: while on, the system Back button belongs to the page (a "back"
     * event: a post open over the list closes) instead of leaving the app.
     */
    @PluginMethod
    fun setBackHandler(call: PluginCall) {
        val on = call.getBoolean("on", false) ?: false
        val act = activity ?: return call.reject("No activity")
        act.runOnUiThread {
            if (on && pageBack == null) {
                val cb = object : OnBackPressedCallback(true) {
                    override fun handleOnBackPressed() {
                        notifyListeners("back", JSObject())
                    }
                }
                act.onBackPressedDispatcher.addCallback(act, cb)
                pageBack = cb
            }
            else if (!on) {
                pageBack?.remove()
                pageBack = null
            }
            call.resolve()
        }
    }

    // ── App lock ─────────────────────────────────────────────────────────────

    // The page's own visibilitychange can't be used for this: while a session
    // runs, PhWebView keeps telling the page it is visible (so the devices
    // keep going with the screen off). The activity knows.
    override fun handleOnStart() {
        notifyListeners("away", JSObject().put("away", false).put("own", false))
    }

    override fun handleOnResume() {
        ownLaunch = false
        // Older Androids can bring hidden bars back while another screen was in front.
        if (fullscreen || barsHidden) activity?.let { applyBars(it) }
    }

    override fun handleOnStop() {
        notifyListeners("away", JSObject().put("away", true).put("own", ownLaunch))
    }

    /**
     * { on }: blank in recent apps. Android 13 and newer take no picture of
     * the app for Recents and leave screenshots alone; older ones only have
     * FLAG_SECURE, which also blocks screenshots and screen recordings.
     */
    @PluginMethod
    fun setSecure(call: PluginCall) {
        val on = call.getBoolean("on", false) ?: false
        val act = activity ?: return call.reject("No activity")
        act.runOnUiThread {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                act.setRecentsScreenshotEnabled(!on)
                act.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
            }
            else if (on) act.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
            else act.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
            call.resolve()
        }
    }

    // Class 2 ("weak") takes the face unlock most phones have, not only
    // fingerprints. Enough for what the lock is: privacy from people nearby.
    private val unlockWith = BiometricManager.Authenticators.BIOMETRIC_WEAK

    /** { available, hardware }: a fingerprint or face is set up; the phone has a sensor for one at all. */
    @PluginMethod
    fun biometricStatus(call: PluginCall) {
        val r = BiometricManager.from(context).canAuthenticate(unlockWith)
        val available = r == BiometricManager.BIOMETRIC_SUCCESS || r == BiometricManager.BIOMETRIC_STATUS_UNKNOWN
        val hardware = available ||
            r == BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED ||
            r == BiometricManager.BIOMETRIC_ERROR_HW_UNAVAILABLE
        call.resolve(JSObject().put("available", available).put("hardware", hardware))
    }

    /**
     * { title, cancel }: Android's fingerprint / face prompt, with `cancel` as
     * its button back to the PIN. Resolves { ok: true } once recognised, or
     * { ok: false, code } when it closes without (that button, Back, too many tries).
     */
    @PluginMethod
    fun authenticate(call: PluginCall) {
        val title = call.getString("title") ?: "Unlock"
        val cancel = call.getString("cancel") ?: "Use PIN"
        val act = activity ?: return call.reject("No activity")
        act.runOnUiThread {
            val done = AtomicBoolean(false)
            val callback = object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    if (done.compareAndSet(false, true)) call.resolve(JSObject().put("ok", true))
                }

                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                    if (done.compareAndSet(false, true)) call.resolve(JSObject().put("ok", false).put("code", errorCode))
                }
                // onAuthenticationFailed (a finger or face it didn't know): the
                // prompt stays up and says so itself.
            }
            try {
                val info = BiometricPrompt.PromptInfo.Builder()
                    .setTitle(title)
                    .setNegativeButtonText(cancel)
                    .setAllowedAuthenticators(unlockWith)
                    .setConfirmationRequired(false)
                    .build()
                BiometricPrompt(act, ContextCompat.getMainExecutor(act), callback).authenticate(info)
            }
            catch (e: Exception) {
                if (done.compareAndSet(false, true)) call.reject(e.message ?: "The fingerprint prompt did not open")
            }
        }
    }

    // ── Share ────────────────────────────────────────────────────────────────

    /** Share { name, mime, data (base64) } through the share sheet; resolves once the sheet is up. */
    @PluginMethod
    fun share(call: PluginCall) {
        val name = call.getString("name")?.replace(Regex("[\\\\/:*?\"<>|]"), "_")?.takeIf { it.isNotBlank() } ?: "playhound.png"
        val mime = call.getString("mime") ?: "image/png"
        val data = call.getString("data") ?: return call.reject("Nothing to share")
        val title = call.getString("title") ?: "Share"
        background(call) {
            val dir = File(context.cacheDir, "share").apply { mkdirs() }
            // Only the latest is kept: an app that was shared to has read it by the next one.
            dir.listFiles()?.forEach { it.delete() }
            val file = File(dir, name)
            file.writeBytes(Base64.decode(data, Base64.DEFAULT))
            val uri = FileProvider.getUriForFile(context, authority, file)
            val send = Intent(Intent.ACTION_SEND).apply {
                type = mime
                putExtra(Intent.EXTRA_STREAM, uri)
                clipData = ClipData.newRawUri(name, uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            val chooser = Intent.createChooser(send, title).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            activity.runOnUiThread {
                try {
                    activity.startActivity(chooser)
                    call.resolve()
                }
                catch (e: Exception) {
                    call.reject("Nothing on this phone takes it: ${e.message}")
                }
            }
        }
    }

    // ── Save as ──────────────────────────────────────────────────────────────

    /**
     * Save as { name, mime }: Android's own screen for where a new file goes
     * (ACTION_CREATE_DOCUMENT: Downloads, Drive, a folder on the phone). The
     * user picks the place, so no storage permission is needed, and the app
     * may write that one file. Resolves { cancelled: true } when they back
     * out, else { uri, name } with the name the place gave it. The page then
     * writes the bytes through the media server (FoldersPlugin beginWrite,
     * WriteSessions), not the bridge, so a backup of many MB goes as easily
     * as a script. Rejects with code UNAVAILABLE when nothing on the phone
     * offers that screen (the page falls back to the share sheet).
     */
    @PluginMethod
    fun saveAs(call: PluginCall) {
        val name = call.getString("name")?.replace(Regex("[\\\\/:*?\"<>|]"), "_")?.trim()?.takeIf { it.isNotBlank() } ?: "playhound"
        val mime = call.getString("mime")?.takeIf { it.contains('/') } ?: "application/octet-stream"
        val pick = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = createType(name, mime)
            putExtra(Intent.EXTRA_TITLE, name)
        }
        try {
            startActivityForResult(call, pick, "savedAs")
        }
        catch (e: ActivityNotFoundException) {
            bridge.releaseCall(call)
            call.reject("This phone has no screen for saving files", "UNAVAILABLE")
        }
    }

    /**
     * What the new file is made as. Places add an extension of their own when
     * the name's does not fit the type ("clip.funscript" as JSON would become
     * "clip.funscript.json"), so the type is given only when Android files
     * the name's extension under it; otherwise plain bytes, which keeps the
     * name as it is.
     */
    private fun createType(name: String, mime: String): String {
        val ext = name.substringAfterLast('.', "").lowercase()
        if (ext.isEmpty()) return mime
        val known = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext)
        return if (known != null && known.equals(mime, ignoreCase = true)) mime else "application/octet-stream"
    }

    @ActivityCallback
    private fun savedAs(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        val uri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || uri == null) {
            call.resolve(JSObject().put("cancelled", true))
            return
        }
        val asked = call.getString("name") ?: "file"
        background(call) {
            // The name it was made under: the place may have changed it ("backup (1).json").
            val made = try {
                context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                    if (c.moveToFirst()) c.getString(0) else null
                }
            }
            catch (_: Exception) {
                null
            }
            call.resolve(JSObject().put("uri", uri.toString()).put("name", made ?: asked))
        }
    }

    // ── Updates ──────────────────────────────────────────────────────────────

    private fun updatesDir() = File(context.cacheDir, "updates").apply { mkdirs() }

    /**
     * Download { url, name, sha256? } into the cache with "updateProgress"
     * events ({ received, total }). Resolves { path, size }.
     */
    @PluginMethod
    fun downloadUpdate(call: PluginCall) {
        val url = call.getString("url")?.takeIf { it.startsWith("https://") } ?: return call.reject("Not an https link")
        val name = call.getString("name")?.takeIf { Regex("^[\\w.-]+\\.apk$").matches(it) } ?: return call.reject("Not an APK name")
        val sha = call.getString("sha256")?.lowercase()?.removePrefix("sha256:")
        cancel.set(false)
        background(call) {
            val dir = updatesDir()
            // Earlier downloads: one APK at a time is enough.
            dir.listFiles()?.forEach { if (it.name != name) it.delete() }
            val out = File(dir, "$name.part")
            val digest = MessageDigest.getInstance("SHA-256")
            LocalServer.fetcher.open(url, headers = mapOf("Accept" to "application/octet-stream")).use { up ->
                if (up.status !in 200..299) throw IOException("GitHub answered ${up.status}")
                val total = up.length
                var received = 0L
                var lastTell = 0L
                out.outputStream().use { file ->
                    val buf = ByteArray(256 * 1024)
                    while (true) {
                        if (cancel.get()) throw IOException("Cancelled")
                        val n = up.body.read(buf)
                        if (n < 0) break
                        file.write(buf, 0, n)
                        digest.update(buf, 0, n)
                        received += n
                        val now = System.nanoTime()
                        if (now - lastTell > 250_000_000L) {
                            lastTell = now
                            notifyListeners("updateProgress", JSObject().put("received", received).put("total", total))
                        }
                    }
                }
                if (total >= 0 && received != total) throw IOException("The download stopped early")
                notifyListeners("updateProgress", JSObject().put("received", received).put("total", total))
            }
            val got = digest.digest().joinToString("") { "%02x".format(it) }
            if (sha != null && sha.isNotEmpty() && sha != got) {
                out.delete()
                throw IOException("The download is damaged (its SHA-256 does not match the release's)")
            }
            val apk = File(dir, name)
            apk.delete()
            if (!out.renameTo(apk)) throw IOException("Could not keep the download")
            call.resolve(JSObject().put("path", apk.absolutePath).put("size", apk.length()))
        }
    }

    @PluginMethod
    fun cancelUpdate(call: PluginCall) {
        cancel.set(true)
        call.resolve()
    }

    /** Whether Android lets this app install packages (Settings → Install unknown apps). */
    @PluginMethod
    fun canInstall(call: PluginCall) {
        call.resolve(JSObject().put("allowed", allowed()))
    }

    private fun allowed(): Boolean = Build.VERSION.SDK_INT < 26 || context.packageManager.canRequestPackageInstalls()

    /**
     * Hand { path } to the package installer. Without the permission to
     * install, opens the setting for it instead and resolves { needsPermission: true }.
     */
    @PluginMethod
    fun installUpdate(call: PluginCall) {
        val path = call.getString("path") ?: return call.reject("No path")
        val file = File(path)
        if (file.parentFile?.canonicalPath != updatesDir().canonicalPath || !file.isFile) return call.reject("No such download")
        if (!allowed()) {
            val ask = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}"))
            activity.startActivity(ask)
            call.resolve(JSObject().put("needsPermission", true))
            return
        }
        val uri = FileProvider.getUriForFile(context, authority, file)
        val install = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        try {
            activity.startActivity(install)
            call.resolve(JSObject().put("started", true))
        }
        catch (e: Exception) {
            call.reject("Android's installer did not open: ${e.message}")
        }
    }
}
