package com.tethercam.tethercam_mobile

import android.app.Activity
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import io.flutter.plugin.common.EventChannel
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel

/**
 * Minimal Bluetooth adapter bridge used by the pairing aid.
 *
 * TetherCam never carries video over Bluetooth — it only uses Bluetooth to
 * list bonded/nearby devices so the phone can identify the paired PC and then
 * connect over Wi-Fi (mDNS) or USB. Implementing this directly avoids the
 * abandoned `flutter_bluetooth_serial` plugin (Gradle 4.x / jcenter, which
 * cannot build against AGP 8).
 */
class BluetoothBridge(private val activity: Activity) :
    MethodChannel.MethodCallHandler, EventChannel.StreamHandler {

    companion object {
        const val METHOD_CHANNEL = "tethercam/bluetooth"
        const val EVENT_CHANNEL = "tethercam/bluetooth_discovery"
        const val REQUEST_ENABLE_BT = 4749
    }

    private val adapter: BluetoothAdapter?
        get() = (activity.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager)?.adapter

    private var eventSink: EventChannel.EventSink? = null
    private var receiverRegistered = false
    private var pendingEnableResult: MethodChannel.Result? = null

    private val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            when (intent.action) {
                BluetoothDevice.ACTION_FOUND -> {
                    val device: BluetoothDevice? =
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                            intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE, BluetoothDevice::class.java)
                        } else {
                            @Suppress("DEPRECATION")
                            intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE)
                        }
                    if (device == null) return
                    val name = try {
                        device.name
                    } catch (_: SecurityException) {
                        null
                    }
                    val address = try {
                        device.address
                    } catch (_: SecurityException) {
                        null
                    }
                    if (!name.isNullOrBlank() && !address.isNullOrBlank()) {
                        eventSink?.success(mapOf("name" to name, "address" to address))
                    }
                }
                BluetoothAdapter.ACTION_DISCOVERY_FINISHED -> {
                    eventSink?.success(mapOf("done" to true))
                }
            }
        }
    }

    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        val bt = adapter
        when (call.method) {
            "isAvailable" -> result.success(bt != null)
            "isEnabled" -> result.success(bt?.isEnabled == true)
            "getLocalName" -> {
                val name = try {
                    bt?.name
                } catch (_: SecurityException) {
                    null
                }
                result.success(name)
            }
            "getLocalAddress" -> {
                val address = try {
                    @Suppress("DEPRECATION")
                    bt?.address
                } catch (_: SecurityException) {
                    null
                }
                result.success(address)
            }
            "getBondedDevices" -> {
                val devices = try {
                    bt?.bondedDevices?.mapNotNull { device ->
                        val name = try {
                            device.name
                        } catch (_: SecurityException) {
                            null
                        }
                        val address = try {
                            device.address
                        } catch (_: SecurityException) {
                            null
                        }
                        if (name.isNullOrBlank() || address.isNullOrBlank()) {
                            null
                        } else {
                            mapOf("name" to name, "address" to address)
                        }
                    } ?: emptyList()
                } catch (_: SecurityException) {
                    emptyList()
                }
                result.success(devices)
            }
            "startDiscovery" -> {
                val started = try {
                    if (bt == null || !bt.isEnabled) {
                        false
                    } else {
                        registerReceiver()
                        if (bt.isDiscovering) bt.cancelDiscovery()
                        bt.startDiscovery()
                    }
                } catch (_: SecurityException) {
                    false
                }
                result.success(started)
            }
            "stopDiscovery" -> {
                try {
                    adapter?.takeIf { it.isDiscovering }?.cancelDiscovery()
                } catch (_: SecurityException) {
                    // ignore
                }
                result.success(true)
            }
            "requestEnable" -> {
                if (bt == null) {
                    result.success(false)
                    return
                }
                if (bt.isEnabled) {
                    result.success(true)
                    return
                }
                pendingEnableResult?.success(false)
                pendingEnableResult = result
                try {
                    activity.startActivityForResult(
                        Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE),
                        REQUEST_ENABLE_BT,
                    )
                } catch (error: Exception) {
                    pendingEnableResult = null
                    result.error("BT_ENABLE_FAILED", error.message, null)
                }
            }
            else -> result.notImplemented()
        }
    }

    /** Forwarded from MainActivity.onActivityResult. */
    fun onActivityResult(requestCode: Int, resultCode: Int) {
        if (requestCode != REQUEST_ENABLE_BT) return
        val pending = pendingEnableResult ?: return
        pendingEnableResult = null
        pending.success(resultCode == Activity.RESULT_OK)
    }

    private fun registerReceiver() {
        if (receiverRegistered) return
        val filter = IntentFilter().apply {
            addAction(BluetoothDevice.ACTION_FOUND)
            addAction(BluetoothAdapter.ACTION_DISCOVERY_FINISHED)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            activity.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("UnspecifiedRegisterReceiverFlag")
            activity.registerReceiver(receiver, filter)
        }
        receiverRegistered = true
    }

    private fun unregisterReceiverSafely() {
        if (!receiverRegistered) return
        try {
            activity.unregisterReceiver(receiver)
        } catch (_: IllegalArgumentException) {
            // already unregistered
        }
        receiverRegistered = false
    }

    override fun onListen(arguments: Any?, events: EventChannel.EventSink?) {
        eventSink = events
        registerReceiver()
    }

    override fun onCancel(arguments: Any?) {
        eventSink = null
        try {
            adapter?.takeIf { it.isDiscovering }?.cancelDiscovery()
        } catch (_: SecurityException) {
            // ignore
        }
        unregisterReceiverSafely()
    }

    fun dispose() {
        pendingEnableResult?.success(false)
        pendingEnableResult = null
        eventSink = null
        unregisterReceiverSafely()
    }
}
