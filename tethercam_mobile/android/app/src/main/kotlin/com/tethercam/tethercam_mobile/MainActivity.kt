package com.tethercam.tethercam_mobile

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.EventChannel
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {
    private val channelName = "tethercam/foreground"
    private var bluetoothBridge: BluetoothBridge? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, channelName)
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "start" -> {
                        try {
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                                ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) !=
                                PackageManager.PERMISSION_GRANTED
                            ) {
                                ActivityCompat.requestPermissions(
                                    this,
                                    arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                                    4747,
                                )
                            }
                            StreamingForegroundService.start(applicationContext)
                            result.success(true)
                        } catch (error: Exception) {
                            result.error("FOREGROUND_START_FAILED", error.message, null)
                        }
                    }
                    "stop" -> {
                        try {
                            StreamingForegroundService.stop(applicationContext)
                            result.success(true)
                        } catch (error: Exception) {
                            result.error("FOREGROUND_STOP_FAILED", error.message, null)
                        }
                    }
                    else -> result.notImplemented()
                }
            }

        val bridge = BluetoothBridge(this)
        bluetoothBridge = bridge
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, BluetoothBridge.METHOD_CHANNEL)
            .setMethodCallHandler(bridge)
        EventChannel(flutterEngine.dartExecutor.binaryMessenger, BluetoothBridge.EVENT_CHANNEL)
            .setStreamHandler(bridge)
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: android.content.Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        bluetoothBridge?.onActivityResult(requestCode, resultCode)
    }

    override fun onDestroy() {
        bluetoothBridge?.dispose()
        bluetoothBridge = null
        super.onDestroy()
    }
}
