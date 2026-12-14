# Calcul-crypto — Android

نسخة Android حقيقية قابلة للتثبيت (APK)، وليست اختصاراً لموقع.

## كيف تعمل؟

- تطبيق Kotlin أصلي بنشاط واحد (`MainActivity`) يستضيف WebView.
- واجهة الويب المختبرة نفسها (عربي RTL + فرنسية، كل الحاسبات، المحفظة
  والسجل في IndexedDB) مضمّنة داخل التطبيق في `app/src/main/assets/`
  وتُقدَّم عبر معالج أصول داخلي بسيط (`shouldInterceptRequest` في
  `MainActivity.kt`، بدون أي مكتبة AndroidX) على أصل آمن
  `https://appassets.androidplatform.net`، فتشتغل كلياً دون اتصال.
  (الإصدار 1.0.0 استعمل `WebViewAssetLoader` من androidx.webkit وانهار
  عند الإقلاع لغياب صنف `androidx.core.util.Pair` من APK المبني يدوياً؛
  أُزيلت المكتبة نهائياً في 1.0.1.)
- شبكة أمان ضد الانهيار: أي خطأ غير متوقع يُسجَّل في `crash.log` داخل
  التطبيق ويُعرض عند الإقلاع الموالي مع زر نسخ، وفشل بدء التشغيل يعرض
  شاشة خطأ أصلية بدل الخروج الصامت.
- الإنترنت يُستعمل لجلب الأسعار المباشرة الاختيارية من CoinGecko ولإعلانات
  AdMob (انظر قسم الإعلانات أسفل). الحاسبات والمحفظة والسجل تعمل دون اتصال.
- استيراد JSON يعمل عبر منتقي ملفات Android، والتصدير يحفظ الملف في
  مجلد **Downloads**، والنسخ يستعمل حافظة النظام — عبر جسر
  `AndroidBridge` الصغير في `MainActivity.kt`.
- الحزمة: `com.yazid882.calculcrypto`، الإصدار 1.2.0 (versionCode 4)،
  minSdk 26 (Android 8+)، target/compile SDK 36.

## البناء

### Android Studio / Gradle (الطريقة العادية)

1. افتح مجلد `android/` في Android Studio.
2. بعد أي تعديل على ملفات الويب في جذر المشروع، زامن الأصول أولاً:
   `bash android/scripts/sync-assets.sh`
3. ابنِ: `Build > Build APK(s)` أو `./gradlew assembleDebug`
   (يلزم Gradle 8.14+ وJDK 17 وAndroid SDK 36).

### بناء يدوي بدون Gradle

لبيئات لا يعمل فيها Gradle daemon:

```bash
python3 android/scripts/build-manual.py
# الناتج: android/build/outputs/Calcul-crypto-1.2.0.apk (إعلانات حقيقية)
ADS_TEST=1 python3 android/scripts/build-manual.py
# الناتج: android/build/outputs/Calcul-crypto-1.2.0-TEST-ads.apk (إعلانات تجريبية)
```

يحلّ رسم تبعيات Google Mobile Ads من Google Maven/Maven Central، ويدمج
manifests المكتبات بأداة manifest-merger من Google، ثم aapt2 + مترجم
Kotlin 2.3.21 + d8 (multidex) + zipalign + apksigner من SDK المحلي.
(Gradle daemon لا يعمل في بيئة البناء الحالية — فشل تواصل client/daemon —
لذلك هذا المسار اليدوي هو المستعمل فعلياً؛ بناء Gradle في Android Studio
يبقى الطريقة العادية.)

## التوقيع

الـ APK الموزّع حالياً موقّع بمفتاح **debug**، صالح للتثبيت المباشر على
الهاتف (مع تفعيل التثبيت من مصادر غير معروفة)، لكنه غير صالح للنشر
على Google Play. للنشر يلزم إنشاء keystore خاص بالإصدار والاحتفاظ به
خارج المستودع — لا يُرفع أي keystore إلى Git أبداً.

## بنية المجلد

```
android/
├── settings.gradle.kts / build.gradle.kts / gradle.properties
├── app/
│   ├── build.gradle.kts
│   └── src/main/
│       ├── AndroidManifest.xml
│       ├── java/com/yazid882/calculcrypto/MainActivity.kt
│       ├── res/                  # الاسم، المظهر، أيقونة adaptive
│       └── assets/               # نسخة الويب المضمّنة (sync-assets.sh)
└── scripts/
    ├── sync-assets.sh            # نسخ الويب إلى assets
    └── build-manual.py           # بناء APK بدون Gradle
```


## التحضير للنشر على Google Play (1.1.0)

- targetSdk 36 (متطلب Google للتطبيقات الجديدة منذ 31 غشت 2026)، مع
  معالجة edge-to-edge (حشوة WebView حسب system-bar insets) لأندرويد 15+.
- بناء AAB بدون Gradle: شغّل `scripts/build-manual.py` أولاً ثم
  `scripts/build-aab.py` (يلزم bundletool). افتراضياً يوقّع بالمفتاح
  التجريبي للتحقق فقط؛ للرفع الحقيقي مرّر مفتاح الرفع الخاص عبر
  متغيرات البيئة `UPLOAD_KEYSTORE` و`UPLOAD_KEY_ALIAS` و
  `UPLOAD_STORE_PASS` و`UPLOAD_KEY_PASS` — لا ترفع المفتاح ولا كلمات
  السر إلى المستودع أبداً.
- نصوص المتجر وسياسة الخصوصية وأجوبة التصريحات وقائمة الخطوات
  مجهزة في حزمة الإطلاق (play-store) لدى صاحب المشروع.

## الإعلانات (AdMob) — منذ 1.2.0

- بانر تكيّفي (adaptive anchored banner) مثبت أسفل الشاشة تحت WebView،
  فوق شريط التنقل. الحاوية مخفية حتى يتحمّل إعلان فعلياً، فلا فراغ أبيض
  عند غياب الاتصال أو عدم توفر إعلان، مع إعادة محاولة بتراجع تدريجي.
  فشل الإعلانات لا يعطّل الحاسبات أبداً (try/catch حول التهيئة).
- SDK: `com.google.android.gms:play-services-ads:25.5.0`.
- App ID: `ca-app-pub-6835721467710498~8009382648`
- وحدة البانر: `ca-app-pub-6835721467710498/6236301828`
- المعرفات الافتراضية في المصدر هي الحقيقية. نسخة الاختبار بمعرفات Google
  التجريبية (App ID `ca-app-pub-3940256099942544~3347511713`، بانر
  `ca-app-pub-3940256099942544/6300978111`):
  - يدوياً: `ADS_TEST=1 python3 android/scripts/build-manual.py`
  - Gradle: `./gradlew assembleDebug -PadsTest=true`
- ⚠️ **لا تنقر أبداً على إعلانات النسخة الحقيقية** ولا تطلب من الآخرين ذلك:
  النقرات غير الصالحة قد تؤدي لتعليق حساب AdMob. للتحقق من ظهور البانر
  استعمل نسخة TEST فقط.
- الإعلانات الحقيقية قد تحتاج ساعة أو أكثر لبدء الظهور بعد إنشاء الوحدة،
  وقد تتطلب موافقة AdMob على التطبيق/ربطه بمتجر Play.
- لا توجد وحدة Interstitial (لم تُنشأ)؛ البانر فقط.
