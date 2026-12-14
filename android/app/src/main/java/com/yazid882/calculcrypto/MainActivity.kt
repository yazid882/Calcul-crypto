package com.yazid882.calculcrypto

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.app.DownloadManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.view.ViewGroup
import android.view.WindowInsets
import android.webkit.DownloadListener
import android.webkit.JavascriptInterface
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileOutputStream
import java.io.PrintWriter
import java.io.StringWriter
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Calcul-crypto Android shell.
 *
 * A single Activity hosting a WebView that loads the bundled web app from
 * assets, served by our own shouldInterceptRequest handler over the secure
 * https://appassets.androidplatform.net origin, so the tested calculators,
 * Arabic RTL / French UI and IndexedDB storage work fully offline and
 * identically to the PWA. Internet is used only for optional live CoinGecko
 * prices.
 *
 * Deliberately NO AndroidX dependencies: v1.0.0 used androidx.webkit's
 * WebViewAssetLoader, whose Builder references androidx.core.util.Pair,
 * which was missing from the manually-built APK and crashed the app on
 * launch (NoClassDefFoundError). Serving assets ourselves is ~40 lines and
 * removes that whole failure class.
 *
 * A crash safety net records any uncaught exception to filesDir/crash.log;
 * the next launch shows it with copy/dismiss instead of a silent exit, and
 * a startup failure shows a native error screen rather than crashing.
 */
class MainActivity : Activity() {

    private lateinit var webView: WebView
    private var fileChooserCallback: ValueCallback<Array<Uri>>? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        installCrashHandler()
        try {
            setupWebView(savedInstanceState)
            showPreviousCrashIfAny()
        } catch (t: Throwable) {
            writeCrashLog(t)
            showErrorScreen(t)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupWebView(savedInstanceState: Bundle?) {
        window.statusBarColor = Color.parseColor("#0b3d2e")
        window.navigationBarColor = Color.parseColor("#0b3d2e")

        webView = WebView(this)
        webView.layoutParams = ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        )
        webView.setBackgroundColor(Color.parseColor("#0b3d2e"))

        with(webView.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            @Suppress("DEPRECATION")
            databaseEnabled = true // IndexedDB (portfolio / history / settings)
            allowContentAccess = true // file import via content:// URIs
            allowFileAccess = false // assets are served over the appassets origin
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            loadsImagesAutomatically = true
            useWideViewPort = true
            loadWithOverviewMode = true
            builtInZoomControls = false
            displayZoomControls = false
            setSupportZoom(false)
            mediaPlaybackRequiresUserGesture = true
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                safeBrowsingEnabled = true
            }
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
            ): WebResourceResponse? {
                val url = request.url
                // Only our bundled-app origin is intercepted. Everything
                // else (e.g. CoinGecko price fetch) passes through to the
                // network untouched by returning null.
                if (url.host != APP_ASSETS_DOMAIN) return null
                return serveAsset(url.path)
            }

            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest
            ): Boolean {
                val url = request.url
                // Keep the bundled app inside the WebView; open anything else
                // (external links) in the user's browser.
                if (url.host == APP_ASSETS_DOMAIN) return false
                if (url.scheme == "http" || url.scheme == "https") {
                    return try {
                        startActivity(Intent(Intent.ACTION_VIEW, url))
                        true
                    } catch (e: Exception) {
                        true
                    }
                }
                return true
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            // History JSON import (<input type="file">).
            override fun onShowFileChooser(
                view: WebView,
                callback: ValueCallback<Array<Uri>>,
                params: FileChooserParams
            ): Boolean {
                fileChooserCallback?.onReceiveValue(null)
                fileChooserCallback = callback
                val acceptTypes = params.acceptTypes
                    ?.filter { it.isNotBlank() }
                    ?.toTypedArray()
                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                    if (!acceptTypes.isNullOrEmpty()) {
                        putExtra(Intent.EXTRA_MIME_TYPES, acceptTypes)
                    }
                }
                return try {
                    @Suppress("DEPRECATION")
                    startActivityForResult(intent, REQUEST_FILE_CHOOSER)
                    true
                } catch (e: Exception) {
                    fileChooserCallback = null
                    callback.onReceiveValue(null)
                    false
                }
            }
        }

        // Non-blob downloads (the app's own JSON export goes through the
        // AndroidBridge below, because blob: downloads do not work in WebView).
        webView.setDownloadListener(DownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
            if (url.startsWith("blob:") || url.startsWith("data:")) return@DownloadListener
            try {
                val request = DownloadManager.Request(Uri.parse(url)).apply {
                    setMimeType(mimeType)
                    addRequestHeader("User-Agent", userAgent)
                    setTitle(URLUtil.guessFileName(url, contentDisposition, mimeType))
                    setNotificationVisibility(
                        DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED
                    )
                    setDestinationInExternalPublicDir(
                        Environment.DIRECTORY_DOWNLOADS,
                        URLUtil.guessFileName(url, contentDisposition, mimeType)
                    )
                }
                (getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager).enqueue(request)
                toast("Download started")
            } catch (e: Exception) {
                toast("Download failed")
            }
        })

        webView.addJavascriptInterface(AndroidBridge(), "AndroidBridge")

        // Edge-to-edge is enforced for targetSdk 35+ (Android 15+): the
        // WebView would otherwise draw under the status/navigation bars
        // and statusBarColor is ignored. Pad the WebView by the system-bar
        // insets (dependency-free) so web content stays fully visible;
        // the brand-green background shows behind the bars.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            window.setDecorFitsSystemWindows(false)
        }
        webView.setOnApplyWindowInsetsListener { view, insets ->
            val bars = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                insets.getInsets(WindowInsets.Type.systemBars())
            } else {
                @Suppress("DEPRECATION")
                android.graphics.Insets.of(
                    insets.systemWindowInsetLeft, insets.systemWindowInsetTop,
                    insets.systemWindowInsetRight, insets.systemWindowInsetBottom
                )
            }
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }

        setContentView(webView)
        webView.requestApplyInsets()

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState)
        } else {
            webView.loadUrl("https://$APP_ASSETS_DOMAIN/assets/index.html")
        }
    }

    /**
     * Serve a bundled asset for https://appassets.androidplatform.net/assets/<path>.
     * Runs on a WebView background thread. Returns a 404 response (never null,
     * so the request cannot leak to the real network) for anything invalid.
     */
    private fun serveAsset(rawPath: String?): WebResourceResponse {
        val path = rawPath ?: return notFound()
        if (!path.startsWith("/assets/")) return notFound()
        var rel = path.removePrefix("/assets/")
        if (rel.isEmpty() || rel.endsWith("/")) rel += "index.html"

        // Path traversal protection: every segment must be a plain name.
        val segments = rel.split("/")
        if (segments.any { it.isEmpty() || it == "." || it == ".." || it.contains('\\') }) {
            return notFound()
        }
        val assetPath = segments.joinToString("/")

        val mime = mimeTypeFor(assetPath)
        val encoding = if (mime.startsWith("text/") ||
            mime == "application/javascript" ||
            mime == "application/json" ||
            mime == "application/manifest+json" ||
            mime == "image/svg+xml"
        ) "UTF-8" else null

        return try {
            val stream = assets.open(assetPath)
            WebResourceResponse(
                mime, encoding, 200, "OK",
                mapOf(
                    "Cache-Control" to "no-store",
                    "Access-Control-Allow-Origin" to "*"
                ),
                stream
            )
        } catch (e: Exception) {
            notFound()
        }
    }

    private fun notFound(): WebResourceResponse = WebResourceResponse(
        "text/plain", "UTF-8", 404, "Not Found",
        mapOf("Cache-Control" to "no-store"),
        ByteArrayInputStream("Not found".toByteArray(Charsets.UTF_8))
    )

    private fun mimeTypeFor(path: String): String =
        when (path.substringAfterLast('.', "").lowercase(Locale.US)) {
            "html", "htm" -> "text/html"
            "css" -> "text/css"
            "js", "mjs" -> "application/javascript"
            "json" -> "application/json"
            "webmanifest" -> "application/manifest+json"
            "svg" -> "image/svg+xml"
            "png" -> "image/png"
            "jpg", "jpeg" -> "image/jpeg"
            "gif" -> "image/gif"
            "webp" -> "image/webp"
            "ico" -> "image/x-icon"
            "woff" -> "font/woff"
            "woff2" -> "font/woff2"
            "ttf" -> "font/ttf"
            "txt" -> "text/plain"
            else -> "application/octet-stream"
        }

    // ---- Crash safety net -------------------------------------------------

    private fun crashLogFile(): File = File(filesDir, "crash.log")

    private fun installCrashHandler() {
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, throwable ->
            try {
                writeCrashLog(throwable)
            } catch (ignored: Exception) {
                // Never mask the original crash.
            }
            if (previous != null) {
                previous.uncaughtException(thread, throwable)
            } else {
                android.os.Process.killProcess(android.os.Process.myPid())
            }
        }
    }

    private fun writeCrashLog(t: Throwable) {
        val sw = StringWriter()
        t.printStackTrace(PrintWriter(sw))
        val stamp = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date())
        crashLogFile().writeText(
            "Calcul-crypto 1.0.1 crash at $stamp\n" +
                "Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT}), " +
                "${Build.MANUFACTURER} ${Build.MODEL}\n\n$sw",
            Charsets.UTF_8
        )
    }

    private fun showPreviousCrashIfAny() {
        val file = crashLogFile()
        if (!file.exists()) return
        val text = try {
            file.readText(Charsets.UTF_8)
        } catch (e: Exception) {
            file.delete()
            return
        }
        if (text.isBlank()) {
            file.delete()
            return
        }
        val message = TextView(this).apply {
            this.text = text
            setTextIsSelectable(true)
            setPadding(48, 32, 48, 32)
            textSize = 12f
        }
        val scroll = ScrollView(this).apply { addView(message) }
        AlertDialog.Builder(this)
            .setTitle("Calcul-crypto — previous crash / خطأ سابق")
            .setView(scroll)
            .setPositiveButton("Copy / نسخ") { _, _ ->
                copyToClipboard(text)
                file.delete()
                toast("Copied")
            }
            .setNegativeButton("Dismiss / إغلاق") { _, _ -> file.delete() }
            .setOnCancelListener { file.delete() }
            .show()
    }

    /** Plain native error screen: the app must never just exit silently. */
    private fun showErrorScreen(t: Throwable) {
        try {
            val sw = StringWriter()
            t.printStackTrace(PrintWriter(sw))
            val details = sw.toString()

            val title = TextView(this).apply {
                text = "Calcul-crypto could not start / تعذّر تشغيل التطبيق"
                textSize = 18f
                setTextColor(Color.WHITE)
                setPadding(48, 64, 48, 16)
            }
            val body = TextView(this).apply {
                text = details
                textSize = 12f
                setTextColor(Color.parseColor("#E8F5E9"))
                setTextIsSelectable(true)
                setPadding(48, 16, 48, 16)
            }
            val copyButton = Button(this).apply {
                text = "Copy error / نسخ الخطأ"
                setOnClickListener {
                    copyToClipboard(details)
                    toast("Copied")
                }
            }
            val closeButton = Button(this).apply {
                text = "Close / إغلاق"
                setOnClickListener { finish() }
            }
            val column = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setBackgroundColor(Color.parseColor("#0b3d2e"))
                addView(title)
                addView(copyButton)
                addView(closeButton)
                addView(body)
            }
            setContentView(ScrollView(this).apply { addView(column) })
        } catch (ignored: Exception) {
            // Last resort: nothing safe left to show.
            finish()
        }
    }

    private fun copyToClipboard(text: String) {
        try {
            val clipboard = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            clipboard.setPrimaryClip(ClipData.newPlainText("Calcul-crypto", text))
        } catch (ignored: Exception) {
        }
    }

    // ---- Lifecycle --------------------------------------------------------

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        @Suppress("DEPRECATION")
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == REQUEST_FILE_CHOOSER) {
            val result = if (resultCode == RESULT_OK) {
                WebChromeClient.FileChooserParams.parseResult(resultCode, data)
            } else {
                null
            }
            fileChooserCallback?.onReceiveValue(result)
            fileChooserCallback = null
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (::webView.isInitialized && webView.canGoBack()) {
            webView.goBack()
        } else {
            @Suppress("DEPRECATION")
            super.onBackPressed()
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        if (::webView.isInitialized) webView.saveState(outState)
    }

    override fun onDestroy() {
        if (::webView.isInitialized) {
            webView.removeJavascriptInterface("AndroidBridge")
            webView.destroy()
        }
        super.onDestroy()
    }

    private fun toast(message: String) {
        runOnUiThread { Toast.makeText(this, message, Toast.LENGTH_LONG).show() }
    }

    /**
     * Bridge used by the web app only when running inside this Android shell
     * (window.AndroidBridge). External pages are opened in the browser, so
     * this interface is only reachable from the bundled app origin.
     */
    inner class AndroidBridge {

        /** Copy text to the system clipboard. Returns true on success. */
        @JavascriptInterface
        fun copyText(text: String): Boolean {
            return try {
                copyToClipboard(text)
                true
            } catch (e: Exception) {
                false
            }
        }

        /**
         * Save a text file (history JSON export) to the public Downloads
         * folder and confirm with a toast. Returns true on success.
         */
        @JavascriptInterface
        fun saveTextFile(fileName: String, mimeType: String, content: String): Boolean {
            val safeName = fileName.replace(Regex("[^A-Za-z0-9._-]"), "_")
                .ifBlank { "calcul-crypto-history.json" }
            return try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    val values = ContentValues().apply {
                        put(MediaStore.Downloads.DISPLAY_NAME, safeName)
                        put(MediaStore.Downloads.MIME_TYPE, mimeType)
                        put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                    }
                    val uri = contentResolver.insert(
                        MediaStore.Downloads.EXTERNAL_CONTENT_URI, values
                    ) ?: return false
                    contentResolver.openOutputStream(uri)?.use { out ->
                        out.write(content.toByteArray(Charsets.UTF_8))
                    } ?: return false
                } else {
                    val dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)
                        ?: filesDir
                    FileOutputStream(File(dir, safeName)).use { out ->
                        out.write(content.toByteArray(Charsets.UTF_8))
                    }
                }
                toast("Saved to Downloads: $safeName")
                true
            } catch (e: Exception) {
                toast("Save failed")
                false
            }
        }
    }

    companion object {
        private const val APP_ASSETS_DOMAIN = "appassets.androidplatform.net"
        private const val REQUEST_FILE_CHOOSER = 1001
    }
}
