# Calcul-crypto: release builds are not minified by default.
# The JavaScript bridge must keep its name if minification is enabled later:
-keepclassmembers class com.yazid882.calculcrypto.MainActivity$AndroidBridge {
    public *;
}
