package kz.driversafety.smart_driver_safety

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Rect
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.util.Size
import androidx.camera.core.CameraInfo
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleOwner
import com.google.mediapipe.framework.image.BitmapImageBuilder
import com.google.mediapipe.tasks.core.BaseOptions
import com.google.mediapipe.tasks.core.Delegate
import com.google.mediapipe.tasks.vision.core.RunningMode
import com.google.mediapipe.tasks.vision.facelandmarker.FaceLandmarker
import com.google.mediapipe.tasks.vision.handlandmarker.HandLandmarker
import com.google.mediapipe.tasks.vision.objectdetector.ObjectDetector
import io.flutter.embedding.android.FlutterActivity
import io.flutter.plugin.common.EventChannel
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import io.flutter.view.TextureRegistry
import java.util.concurrent.Executors
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/**
 * Camera + MediaPipe. Every camera frame is turned upright, analysed and drawn into a Flutter texture,
 * so the picture on screen is exactly the analysed one. Only numbers are sent to Dart;
 * frames are never stored and never leave this class.
 *
 * All models live on one thread: MediaPipe's GPU delegate must be used on the thread that created it.
 */
class Vision(private val activity: FlutterActivity, private val textures: TextureRegistry) :
    MethodChannel.MethodCallHandler, EventChannel.StreamHandler {

    private val worker = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private var sink: EventChannel.EventSink? = null
    @Volatile private var texture: TextureRegistry.SurfaceProducer? = null
    private var provider: ProcessCameraProvider? = null
    private var cameras: List<CameraInfo> = emptyList()
    private var camera = 0

    @Volatile private var running = false
    @Volatile private var phoneOn = false
    @Volatile private var contrastOn = false
    private var mirror = true

    // ---- used on the worker thread only
    private var face: FaceLandmarker? = null
    private var objects: ObjectDetector? = null
    private var hands: HandLandmarker? = null
    private var delegate = Delegate.CPU
    private var lastTs = 0L
    private var phoneT = 0L
    private var phoneTurn = false
    private var lightT = 0L
    private var light = 120.0
    private var errors = 0
    private val paint = Paint(Paint.FILTER_BITMAP_FLAG)
    private val small = Bitmap.createBitmap(32, 24, Bitmap.Config.ARGB_8888)
    private val eyes = Bitmap.createBitmap(48, 16, Bitmap.Config.ARGB_8888)

    // ---------------------------------------------------------------- calls from Dart
    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        when (call.method) {
            "clock" -> result.success(SystemClock.elapsedRealtimeNanos() / 1e6)
            "start" -> start(result)
            "stop" -> { stop(); result.success(null) }
            "switch" -> {
                if (cameras.size > 1) camera = (camera + 1) % cameras.size
                try { bind(); result.success(info()) } catch (e: Exception) { result.error("camera", e.message, null) }
            }
            "phone" -> {
                phoneOn = call.arguments == true
                if (phoneOn && running) worker.execute { loadPhone() }
                result.success(null)
            }
            "contrast" -> { contrastOn = call.arguments == true; result.success(null) }
            else -> result.notImplemented()
        }
    }

    override fun onListen(arguments: Any?, events: EventChannel.EventSink?) { sink = events }
    override fun onCancel(arguments: Any?) { sink = null }
    private fun send(m: Map<String, Any?>) = main.post { sink?.success(m) }

    private fun info(): Map<String, Any?> = mapOf(
        "texture" to texture!!.id(), "cameras" to cameras.size, "delegate" to delegate.name, "mirror" to mirror,
        "name" to if (mirror) "front camera" else "back camera $camera",
    )

    private fun start(result: MethodChannel.Result) {
        running = true
        worker.execute {
            val err = try { loadFace(); if (phoneOn) loadPhone(); null } catch (e: Throwable) { e }
            main.post {
                if (err != null) { running = false; result.error("model", err.message, null); return@post }
                if (!running) { result.error("cancelled", null, null); return@post }
                val f = ProcessCameraProvider.getInstance(activity)
                f.addListener({
                    try {
                        provider = f.get()
                        // front cameras first
                        cameras = f.get().availableCameraInfos.sortedBy { if (it.lensFacing == CameraSelector.LENS_FACING_FRONT) 0 else 1 }
                        if (cameras.isEmpty()) throw IllegalStateException("no camera")
                        if (camera >= cameras.size) camera = 0
                        if (!running) { result.error("cancelled", null, null); return@addListener }
                        bind()
                        result.success(info())
                    } catch (e: Exception) { stop(); result.error("camera", e.message, null) }
                }, ContextCompat.getMainExecutor(activity))
            }
        }
    }

    private fun bind() {
        val p = provider ?: throw IllegalStateException("camera not started")
        val cam = cameras[camera]
        p.unbindAll()
        mirror = cam.lensFacing == CameraSelector.LENS_FACING_FRONT
        if (texture == null) texture = textures.createSurfaceProducer().apply { setSize(480, 640) }
        val analysis = ImageAnalysis.Builder()
            .setResolutionSelector(ResolutionSelector.Builder().setResolutionStrategy(
                ResolutionStrategy(Size(640, 480), ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER)).build())
            .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
            .setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_RGBA_8888)
            .build()
        analysis.setAnalyzer(worker, ::analyse)
        p.bindToLifecycle(activity as LifecycleOwner, cam.cameraSelector, analysis)
    }

    private fun stop() {
        running = false
        provider?.unbindAll()
        // the texture may still be in use by the frame being drawn: release it after that frame
        worker.execute { main.post { if (!running) { texture?.release(); texture = null } } }
    }

    fun dispose() {
        stop()
        worker.execute { face?.close(); objects?.close(); hands?.close(); face = null; objects = null; hands = null }
        worker.shutdown()
    }

    // ---------------------------------------------------------------- models
    private val emulator = Build.HARDWARE.contains("ranchu") || Build.HARDWARE.contains("goldfish")
    private fun base(file: String, d: Delegate) = BaseOptions.builder().setModelAssetPath("models/$file").setDelegate(d).build()
    private fun makeFace(d: Delegate): FaceLandmarker = FaceLandmarker.createFromOptions(activity.applicationContext,
        FaceLandmarker.FaceLandmarkerOptions.builder().setBaseOptions(base("face_landmarker.task", d)).setRunningMode(RunningMode.VIDEO).setNumFaces(1)
            .setMinFaceDetectionConfidence(0.5f).setMinFacePresenceConfidence(0.5f).setMinTrackingConfidence(0.5f).build())

    private fun loadFace() {
        if (face != null) return
        delegate = if (emulator) Delegate.CPU else Delegate.GPU
        face = try { makeFace(delegate) } catch (e: Exception) {
            Log.w(TAG, "GPU not available: ${e.message}")
            delegate = Delegate.CPU
            makeFace(delegate)
        }
    }

    private fun loadPhone() {
        if (objects != null && hands != null) return
        try {
            // on the CPU: they run only 5 times a second and leave the GPU to the face model
            objects = ObjectDetector.createFromOptions(activity.applicationContext, ObjectDetector.ObjectDetectorOptions.builder()
                .setBaseOptions(base("efficientdet_lite0.tflite", Delegate.CPU)).setRunningMode(RunningMode.VIDEO)
                .setScoreThreshold(0.35f).setMaxResults(6).setCategoryAllowlist(listOf("cell phone", "book", "remote")).build())
            hands = HandLandmarker.createFromOptions(activity.applicationContext, HandLandmarker.HandLandmarkerOptions.builder()
                .setBaseOptions(base("hand_landmarker.task", Delegate.CPU)).setRunningMode(RunningMode.VIDEO).setNumHands(2).build())
        } catch (e: Exception) { phoneFailed(e) }
    }

    private fun phoneFailed(e: Exception) {
        phoneOn = false
        send(mapOf("phoneError" to (e.message ?: "phone")))
    }

    // ---------------------------------------------------------------- one frame (worker thread)
    private fun analyse(image: ImageProxy) {
        try {
            val ts = image.imageInfo.timestamp / 1_000_000
            val t = SystemClock.elapsedRealtimeNanos() / 1e6
            val bmp = upright(image)
            image.close()
            if (!running) return
            frame(bmp, max(lastTs + 1, ts), t)
            errors = 0
        } catch (e: Exception) {
            Log.w(TAG, "frame: ${e.message}")
            if (++errors == 5) recover(e)
        } finally { image.close() }
    }

    private fun recover(e: Exception) {
        errors = 0
        if (delegate == Delegate.GPU) try {
            face?.close(); delegate = Delegate.CPU; face = makeFace(Delegate.CPU); lastTs = 0
            send(mapOf("delegate" to "CPU"))
            return
        } catch (x: Exception) { Log.w(TAG, "CPU: ${x.message}") }
        send(mapOf("error" to (e.message ?: "frame")))
    }

    private fun upright(image: ImageProxy): Bitmap {
        val b = image.toBitmap()
        val r = image.imageInfo.rotationDegrees
        return if (r == 0) b else Bitmap.createBitmap(b, 0, 0, b.width, b.height, Matrix().apply { postRotate(r.toFloat()) }, true)
    }

    private fun frame(bmp: Bitmap, ts: Long, t: Double) {
        lastTs = ts
        val w = bmp.width; val h = bmp.height
        val mp = BitmapImageBuilder(bmp).build()
        val found = face!!.detectForVideo(mp, ts).faceLandmarks()
        val out = HashMap<String, Any?>()
        out["t"] = t; out["w"] = w; out["h"] = h
        val lm = if (found.isEmpty()) null else FloatArray(found[0].size * 2).also { a ->
            found[0].forEachIndexed { i, p -> a[i * 2] = p.x() * w; a[i * 2 + 1] = p.y() * h }
        }
        out["lm"] = lm
        if (t - lightT >= 1000) { lightT = t.toLong(); light = stats(bmp, Rect(0, 0, w, h), small).first }
        out["light"] = light
        if (contrastOn && lm != null) out["contrast"] = eyeRect(lm, w, h)?.let { stats(bmp, it, eyes).second }

        val od = objects; val hd = hands
        if (phoneOn && od != null && hd != null && t - phoneT >= 200) try {
            phoneT = t.toLong()
            phoneTurn = !phoneTurn                    // the two models take turns, so the frame rate stays high
            if (phoneTurn) out["objects"] = od.detectForVideo(mp, ts).detections().map { d ->
                val c = d.categories()[0]; val b = d.boundingBox()
                listOf(c.categoryName(), c.score().toDouble(), b.left.toDouble(), b.top.toDouble(), b.width().toDouble(), b.height().toDouble())
            } else out["hands"] = hd.detectForVideo(mp, ts).landmarks().map { l ->
                FloatArray(l.size * 2).also { a -> l.forEachIndexed { i, p -> a[i * 2] = p.x() * w; a[i * 2 + 1] = p.y() * h } }
            }
        } catch (e: Exception) { phoneFailed(e) }

        draw(bmp)
        send(out)
    }

    private fun draw(bmp: Bitmap) {
        val tx = texture ?: return
        if (tx.width != bmp.width || tx.height != bmp.height) tx.setSize(bmp.width, bmp.height)
        val s = tx.surface
        if (!s.isValid) return
        val c: Canvas = s.lockHardwareCanvas()
        try {
            if (mirror) c.scale(-1f, 1f, c.width / 2f, 0f)
            c.drawBitmap(bmp, null, Rect(0, 0, c.width, c.height), paint)
        } finally { s.unlockCanvasAndPost(c) }
    }

    /** Mean and standard deviation of the brightness inside a part of the picture. */
    private fun stats(src: Bitmap, r: Rect, tmp: Bitmap): Pair<Double, Double> {
        Canvas(tmp).drawBitmap(src, r, Rect(0, 0, tmp.width, tmp.height), paint)
        val px = IntArray(tmp.width * tmp.height)
        tmp.getPixels(px, 0, tmp.width, 0, 0, tmp.width, tmp.height)
        var s = 0.0; var q = 0.0
        for (p in px) { val v = 0.299 * (p shr 16 and 255) + 0.587 * (p shr 8 and 255) + 0.114 * (p and 255); s += v; q += v * v }
        val m = s / px.size
        return m to sqrt(max(0.0, q / px.size - m * m))
    }

    private fun eyeRect(lm: FloatArray, w: Int, h: Int): Rect? {
        var x0 = 1e9f; var y0 = 1e9f; var x1 = -1e9f; var y1 = -1e9f
        for (i in EYES) { x0 = min(x0, lm[i * 2]); x1 = max(x1, lm[i * 2]); y0 = min(y0, lm[i * 2 + 1]); y1 = max(y1, lm[i * 2 + 1]) }
        val d = hypot(x1 - x0, 0f)
        val r = Rect((x0 - d * .05f).toInt(), (y0 - d * .08f).toInt(), (x1 + d * .05f).toInt(), (y1 + d * .08f).toInt())
        return if (r.intersect(0, 0, w, h) && r.width() > 1 && r.height() > 1) r else null
    }

    private companion object {
        const val TAG = "Vision"
        val EYES = intArrayOf(33, 160, 158, 133, 153, 144, 362, 385, 387, 263, 373, 380)
    }
}
