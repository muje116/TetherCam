# TetherCam ProGuard rules
-keep class org.webrtc.** { *; }
-keep class com.tethercam.tethercam_mobile.** { *; }
-dontwarn org.webrtc.**
-keepattributes Signature,InnerClasses,EnclosingMethod,*Annotation*

# flutter_local_notifications uses reflection for its receivers
-keep class com.dexterous.** { *; }
-keep class io.flutter.plugins.** { *; }
-dontwarn io.flutter.plugins.**
