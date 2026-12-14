#!/usr/bin/env python3
"""Manual APK build for Calcul-crypto (no Gradle daemon required).

Normal builds should use Android Studio / Gradle (see android/README.md).
This pipeline exists for environments where Gradle cannot run: it compiles
resources with aapt2, Kotlin with the embeddable compiler, dexes with d8,
then zipaligns and debug-signs the APK.

Toolchain locations (override with env vars):
  JAVA_HOME / JDK_DIR      JDK 17
  ANDROID_SDK_ROOT         SDK with platforms/android-36 + build-tools/36.0.0
  DEPS_CACHE               Maven artifact cache (default ~/.toolchains style
                           layout under ~/workspace/.toolchains if present)

Output: android/build/outputs/Calcul-crypto-1.1.0.apk (debug-signed).
A debug keystore is generated under android/build/ if none is provided via
DEBUG_KEYSTORE; it is never part of the source tree (build/ is gitignored).
"""
import os
import shutil
import subprocess
import sys
import urllib.request
import zipfile
from pathlib import Path

HOME = Path.home()
ANDROID_DIR = Path(__file__).resolve().parent.parent
ROOT_DIR = ANDROID_DIR.parent
APP_DIR = ANDROID_DIR / "app"
BUILD = ANDROID_DIR / "build" / "manual"
OUT_APK = ANDROID_DIR / "build" / "outputs" / "Calcul-crypto-1.1.0.apk"

TC = HOME / "workspace/.toolchains"
JDK = Path(os.environ.get("JDK_DIR") or os.environ.get("JAVA_HOME") or TC / "jdk")
SDK = Path(os.environ.get("ANDROID_SDK_ROOT") or os.environ.get("ANDROID_HOME")
           or TC / "android-sdk")
CACHE = Path(os.environ.get("DEPS_CACHE") or TC / "deps-cache")
ANDROID_JAR = SDK / "platforms/android-36/android.jar"
BUILD_TOOLS = SDK / "build-tools/36.0.0"
AAPT2 = BUILD_TOOLS / "aapt2"
D8 = BUILD_TOOLS / "d8"
ZIPALIGN = BUILD_TOOLS / "zipalign"
APKSIGNER = BUILD_TOOLS / "apksigner"

REPOS = [
    "https://dl.google.com/dl/android/maven2/",
    "https://repo.maven.apache.org/maven2/",
]

# (group, artifact, version, ext) — mirrors app/build.gradle.kts + Kotlin.
ARTIFACTS = {
    "stdlib": ("org.jetbrains.kotlin", "kotlin-stdlib", "2.1.20", "jar"),
    "compiler": ("org.jetbrains.kotlin", "kotlin-compiler-embeddable", "2.1.20", "jar"),
    "annotations": ("org.jetbrains", "annotations", "13.0", "jar"),
    "coroutines": ("org.jetbrains.kotlinx", "kotlinx-coroutines-core-jvm", "1.8.1", "jar"),
    "trove": ("org.jetbrains.intellij.deps", "trove4j", "1.0.20200330", "jar"),
}


def log(*args):
    print("[build-manual]", *args, flush=True)


def run(cmd, **kw):
    log("$", " ".join(str(c) for c in cmd)[:300])
    env = dict(os.environ)
    env["JAVA_HOME"] = str(JDK)
    env["PATH"] = f"{JDK}/bin:" + env.get("PATH", "")
    result = subprocess.run([str(c) for c in cmd], env=env, **kw)
    if result.returncode != 0:
        raise SystemExit(f"command failed ({result.returncode}): {cmd[0]}")
    return result


def fetch_artifact(group, artifact, version, ext):
    dest = CACHE / group / artifact / version / f"{artifact}-{version}.{ext}"
    if dest.exists() and dest.stat().st_size > 0:
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    path = f"{group.replace('.', '/')}/{artifact}/{version}/{artifact}-{version}.{ext}"
    for repo in REPOS:
        try:
            req = urllib.request.Request(repo + path,
                                         headers={"User-Agent": "build-manual"})
            with urllib.request.urlopen(req, timeout=120) as resp, \
                    open(dest, "wb") as f:
                shutil.copyfileobj(resp, f)
            if dest.stat().st_size > 0:
                return dest
        except Exception as e:
            log("fetch failed", repo + path, e)
            if dest.exists():
                dest.unlink()
    raise SystemExit(f"could not fetch {group}:{artifact}:{version}")



def main():
    for tool in (JDK / "bin/java", ANDROID_JAR, AAPT2, D8, ZIPALIGN, APKSIGNER):
        if not Path(tool).exists():
            raise SystemExit(f"missing toolchain piece: {tool}")

    # 1. Sync web assets into the Android project.
    run(["bash", ANDROID_DIR / "scripts/sync-assets.sh"])

    if BUILD.exists():
        shutil.rmtree(BUILD)
    BUILD.mkdir(parents=True)

    deps = {name: fetch_artifact(*spec) for name, spec in ARTIFACTS.items()}
    # No AndroidX artifacts: since v1.0.1 the shell serves bundled assets
    # itself, so the dex contains only the app + kotlin-stdlib. (v1.0.0
    # trimmed androidx.core to Preconditions, but androidx.webkit's
    # WebViewAssetLoader.Builder also references androidx.core.util.Pair,
    # which crashed the app on launch with NoClassDefFoundError.)

    # 2. Compile + link resources, manifest and assets.
    flat = BUILD / "res.zip"
    run([AAPT2, "compile", "--dir", APP_DIR / "src/main/res", "-o", flat])
    gen_dir = BUILD / "gen"
    gen_dir.mkdir()
    # aapt2 needs a package attribute; Gradle injects it from the namespace,
    # so the source manifest omits it and we add it to a build copy here.
    manifest_copy = BUILD / "AndroidManifest.xml"
    manifest_text = (APP_DIR / "src/main/AndroidManifest.xml").read_text()
    manifest_text = manifest_text.replace(
        "<manifest ",
        '<manifest package="com.yazid882.calculcrypto" ', 1)
    manifest_copy.write_text(manifest_text)
    unsigned = BUILD / "unsigned.apk"
    run([
        AAPT2, "link",
        "-o", unsigned,
        "-I", ANDROID_JAR,
        "--manifest", manifest_copy,
        "-A", APP_DIR / "src/main/assets",
        "--java", gen_dir,
        "--min-sdk-version", "26",
        "--target-sdk-version", "36",
        "--version-code", "3",
        "--version-name", "1.1.0",
        "--auto-add-overlay",
        flat,
    ])

    # 3. Compile generated R.java.
    r_classes = BUILD / "r-classes"
    r_classes.mkdir()
    r_sources = [str(p) for p in gen_dir.rglob("R.java")]
    if r_sources:
        run([JDK / "bin/javac", "-cp", ANDROID_JAR, "-d", r_classes] + r_sources)

    # 4. Compile Kotlin sources.
    kotlin_out = BUILD / "kotlin-classes"
    kotlin_out.mkdir()
    sources = [str(p) for p in (APP_DIR / "src/main/java").rglob("*.kt")]
    compiler_cp = ":".join(str(deps[k]) for k in
                           ("compiler", "stdlib", "annotations",
                            "coroutines", "trove"))
    classpath = ":".join([str(ANDROID_JAR), str(r_classes),
                          str(deps["stdlib"])])
    run([
        JDK / "bin/java", "-Xmx1536m",
        "-cp", compiler_cp,
        "org.jetbrains.kotlin.cli.jvm.K2JVMCompiler",
        "-classpath", classpath,
        "-d", kotlin_out,
        "-jvm-target", "17", "-no-stdlib", "-no-reflect",
        "-module-name", "calcul-crypto",
    ] + sources)

    # 5. Dex app + kotlin-stdlib only (no AndroidX).
    app_jar = BUILD / "app-classes.jar"
    with zipfile.ZipFile(app_jar, "w", zipfile.ZIP_DEFLATED) as jar:
        for base in (kotlin_out, r_classes):
            for f in base.rglob("*"):
                if f.is_file():
                    jar.write(f, str(f.relative_to(base)))
    dex_dir = BUILD / "dex"
    dex_dir.mkdir()
    env = dict(os.environ)
    env["JAVA_HOME"] = str(JDK)
    env["PATH"] = f"{JDK}/bin:" + env.get("PATH", "")
    env["_JAVA_OPTIONS"] = "-Xmx1536m"
    log("$ d8 ...")
    result = subprocess.run(
        [str(D8), "--min-api", "26", "--lib", str(ANDROID_JAR),
         "--output", str(dex_dir),
         str(app_jar), str(deps["stdlib"])],
        env=env)
    if result.returncode != 0:
        raise SystemExit("d8 failed")
    dex_files = sorted(dex_dir.glob("classes*.dex"))
    log("dex files:", [d.name for d in dex_files])

    # 6. Package dex into the APK, zipalign, debug-sign.
    packaged = BUILD / "packaged.apk"
    shutil.copy(unsigned, packaged)
    with zipfile.ZipFile(packaged, "a", zipfile.ZIP_DEFLATED) as apk:
        existing = set(apk.namelist())
        for dex in dex_files:
            if dex.name not in existing:
                apk.write(dex, dex.name)

    aligned = BUILD / "aligned.apk"
    run([ZIPALIGN, "-f", "4", packaged, aligned])

    keystore = Path(os.environ.get("DEBUG_KEYSTORE") or TC / "debug.keystore")
    if not keystore.exists():
        keystore = BUILD / "debug.keystore"
        run([
            JDK / "bin/keytool", "-genkeypair", "-v",
            "-keystore", keystore,
            "-storepass", "android", "-keypass", "android",
            "-alias", "androiddebugkey",
            "-keyalg", "RSA", "-keysize", "2048", "-validity", "10000",
            "-dname", "CN=Android Debug,O=Android,C=US",
        ])
    OUT_APK.parent.mkdir(parents=True, exist_ok=True)
    run([
        APKSIGNER, "sign",
        "--ks", keystore,
        "--ks-pass", "pass:android",
        "--key-pass", "pass:android",
        "--out", OUT_APK,
        aligned,
    ])
    run([APKSIGNER, "verify", "--verbose", OUT_APK])
    run([AAPT2, "dump", "badging", OUT_APK])
    log(f"APK built: {OUT_APK} ({OUT_APK.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
