plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// AdMob identifiers. Defaults are Farok's REAL IDs. Build the test-ads
// variant (Google sample IDs, safe to click / verify the banner renders)
// with:  gradle assembleDebug -PadsTest=true
// NEVER click ads in the real build: invalid clicks can get the AdMob
// account suspended.
val adsTest = (project.findProperty("adsTest") as String?)?.toBoolean() ?: false
val admobAppId = if (adsTest) {
    "ca-app-pub-3940256099942544~3347511713" // Google sample App ID
} else {
    "ca-app-pub-6835721467710498~8009382648" // Calcul-crypto (real)
}
val admobBannerId = if (adsTest) {
    "ca-app-pub-3940256099942544/6300978111" // Google sample banner unit
} else {
    "ca-app-pub-6835721467710498/6236301828" // Calcul-crypto banner (real)
}

// Optional: sign debug builds with an existing debug keystore (keeps the
// same signature across manual/Gradle builds so updates install over the
// previous version). Set DEBUG_KEYSTORE=/path/to/debug.keystore.
val debugKeystorePath = System.getenv("DEBUG_KEYSTORE")

android {
    namespace = "com.yazid882.calculcrypto"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.yazid882.calculcrypto"
        minSdk = 26
        targetSdk = 36
        versionCode = 4
        versionName = "1.2.0"

        manifestPlaceholders["admobAppId"] = admobAppId
        buildConfigField("String", "ADMOB_BANNER_ID", "\"$admobBannerId\"")
        buildConfigField("boolean", "ADS_TEST", adsTest.toString())
    }

    signingConfigs {
        if (!debugKeystorePath.isNullOrBlank()) {
            getByName("debug") {
                storeFile = file(debugKeystorePath)
                storePassword = "android"
                keyAlias = "androiddebugkey"
                keyPassword = "android"
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }
    buildFeatures {
        buildConfig = true
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
}

dependencies {
    // Google Mobile Ads SDK (AdMob banner). This is the shell's only
    // library dependency; the WebView still serves bundled assets itself
    // (no AndroidX WebViewAssetLoader — see MainActivity).
    implementation("com.google.android.gms:play-services-ads:25.5.0")
}
