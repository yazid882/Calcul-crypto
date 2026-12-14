plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.yazid882.calculcrypto"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.yazid882.calculcrypto"
        minSdk = 26
        targetSdk = 36
        versionCode = 3
        versionName = "1.1.0"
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

// No library dependencies at all: the WebView shell serves bundled assets
// itself (see MainActivity.serveAsset). v1.0.0 used androidx.webkit's
// WebViewAssetLoader and crashed on launch when a transitive AndroidX class
// was missing from the manually built APK; keeping the shell dependency-free
// removes that failure class.
