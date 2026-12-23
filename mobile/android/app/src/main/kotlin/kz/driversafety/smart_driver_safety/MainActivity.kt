package kz.driversafety.smart_driver_safety

import android.view.WindowManager
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.EventChannel
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {
    private var vision: Vision? = null

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        val messenger = flutterEngine.dartExecutor.binaryMessenger
        val v = Vision(this, flutterEngine.renderer).also { vision = it }
        EventChannel(messenger, "sds/frames").setStreamHandler(v)
        MethodChannel(messenger, "sds/vision").setMethodCallHandler(v)
        // keep the screen on while monitoring runs
        MethodChannel(messenger, "sds/screen").setMethodCallHandler { call, result ->
            if (call.method == "keepAwake") {
                if (call.arguments == true) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                result.success(null)
            } else result.notImplemented()
        }
    }

    override fun cleanUpFlutterEngine(flutterEngine: FlutterEngine) {
        vision?.dispose()
        vision = null
        super.cleanUpFlutterEngine(flutterEngine)
    }
}
