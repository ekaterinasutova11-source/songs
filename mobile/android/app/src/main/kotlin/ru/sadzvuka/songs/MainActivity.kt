package ru.sadzvuka.songs

import com.ryanheise.audioservice.AudioServiceActivity
import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import io.flutter.plugin.common.EventChannel

class MainActivity : AudioServiceActivity() {
    private var links: MethodChannel? = null
    private var pendingLink: String? = null
    private fun trustedLink(intent: Intent?): String? {
        if (intent?.action != Intent.ACTION_VIEW) return null
        val uri = intent.data ?: return null
        if (uri.scheme != "https" || uri.host !in setOf("sadzvuka.ru", "www.sadzvuka.ru") || uri.path !in setOf("", "/", "/auth/app") || uri.userInfo != null || uri.port !in setOf(-1,443)) return null
        return uri.toString()
    }
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val link = trustedLink(intent) ?: return
        pendingLink = link
        links?.invokeMethod("link", link)
    }
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        val messenger = flutterEngine.dartExecutor.binaryMessenger
        pendingLink = pendingLink ?: trustedLink(intent)
        links = MethodChannel(messenger, "songs/links").apply {
            setMethodCallHandler { call, result ->
                when (call.method) {
                    "initialLink" -> { val link = pendingLink; pendingLink = null; result.success(link) }
                    "secureScreen" -> {
                        if(call.arguments == true) window.addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE)
                        else window.clearFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE)
                        result.success(null)
                    }
                    "openBrowser" -> {
                        val uri = (call.arguments as? String)?.let { android.net.Uri.parse(it) }
                        if (uri?.scheme != "https" || uri.host != "sadzvuka.ru" || uri.path != "/auth/yandex/start" || uri.userInfo != null || uri.port !in setOf(-1,443)) result.error("invalid_url", "Адрес входа недоступен", null)
                        else try { startActivity(Intent(Intent.ACTION_VIEW, uri)); result.success(null) }
                        catch (_: Exception) { result.error("browser_unavailable", "Не удалось открыть браузер", null) }
                    }
                    "share" -> {
                        val args = call.arguments as? Map<*, *>
                        val link = args?.get("link") as? String
                        val title = args?.get("title") as? String ?: "Сад звука"
                        val uri = link?.let { android.net.Uri.parse(it) }
                        if (uri?.scheme != "https" || uri.host != "sadzvuka.ru" || uri.userInfo != null || uri.port !in setOf(-1,443) || uri.query != null || !(uri.fragment.orEmpty().startsWith("/s/") || uri.fragment.orEmpty().startsWith("/space/"))) result.error("invalid_link", "Ссылка недоступна", null)
                        else {
                            startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).apply { type = "text/plain"; putExtra(Intent.EXTRA_TEXT, link); putExtra(Intent.EXTRA_SUBJECT, title) }, "Поделиться пространством"))
                            result.success(null)
                        }
                    }
                    else -> result.notImplemented()
                }
            }
        }
        MethodChannel(messenger, "songs/metronome").setMethodCallHandler { call, result ->
            try {
                when (call.method) {
                    "start" -> {
                        val settings = MetronomeBridge.parse(call.arguments)
                        if (Build.VERSION.SDK_INT >= 33 &&
                            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 7341)
                        }
                        MetronomeBridge.start(this, settings)
                        result.success(MetronomeBridge.snapshot())
                    }
                    "update" -> {
                        MetronomeBridge.update(MetronomeBridge.parse(call.arguments))
                        result.success(MetronomeBridge.snapshot())
                    }
                    "stop" -> { MetronomeBridge.stop(this); result.success(MetronomeBridge.snapshot()) }
                    "state" -> result.success(MetronomeBridge.snapshot())
                    else -> result.notImplemented()
                }
            } catch (_: IllegalArgumentException) {
                result.error("invalid_settings", "Проверьте настройки метронома.", null)
            } catch (_: Exception) {
                result.error("metronome_unavailable", "Не удалось включить метроном.", null)
            }
        }
        EventChannel(messenger, "songs/metronome/events").setStreamHandler(object: EventChannel.StreamHandler {
            override fun onListen(arguments: Any?, events: EventChannel.EventSink) {
                MetronomeBridge.sink = events
                events.success(MetronomeBridge.snapshot())
            }
            override fun onCancel(arguments: Any?) { MetronomeBridge.sink = null }
        })
    }
}
