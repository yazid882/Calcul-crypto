#!/usr/bin/env python3
"""Build a Google Play .aab for Calcul-crypto without Gradle.

Run build-manual.py first (real-ads build; it resolves the AdMob
dependency graph, merges manifests/resources and produces the dex), then:

    python3 android/scripts/build-aab.py

By default the bundle is signed with the debug keystore (validation
only — Play rejects debug-signed uploads). For the real Play upload,
sign with Farok's own upload key via environment variables (never
commit the keystore or passwords):

    UPLOAD_KEYSTORE=/path/to/upload-keystore.jks \
    UPLOAD_KEY_ALIAS=upload \
    UPLOAD_STORE_PASS='...' UPLOAD_KEY_PASS='...' \
    python3 android/scripts/build-aab.py

Requires bundletool: set BUNDLETOOL_JAR or place it at
~/workspace/.toolchains/bundletool/.
Output: android/build/outputs/Calcul-crypto-1.2.0.aab
"""
import os
import shutil
import subprocess
import zipfile
from pathlib import Path

HOME = Path.home()
ANDROID_DIR = Path(__file__).resolve().parent.parent
BUILD = ANDROID_DIR / "build" / "aab"
MANUAL = ANDROID_DIR / "build" / "manual"
OUT_AAB = ANDROID_DIR / "build" / "outputs" / "Calcul-crypto-1.2.0.aab"
VERSION_CODE, VERSION_NAME = "4", "1.2.0"
MIN_SDK, TARGET_SDK = "26", "36"

TC = HOME / "workspace/.toolchains"
JDK = Path(os.environ.get("JDK_DIR") or os.environ.get("JAVA_HOME") or TC / "jdk")
SDK = Path(os.environ.get("ANDROID_SDK_ROOT") or TC / "android-sdk")
ANDROID_JAR = SDK / f"platforms/android-{TARGET_SDK}/android.jar"
AAPT2 = SDK / f"build-tools/{TARGET_SDK}.0.0/aapt2"


def find_bundletool():
    env = os.environ.get("BUNDLETOOL_JAR")
    if env and Path(env).exists():
        return Path(env)
    jars = sorted((TC / "bundletool").glob("bundletool-all-*.jar"))
    if jars:
        return jars[-1]
    raise SystemExit("bundletool jar not found: set BUNDLETOOL_JAR")


def run(cmd):
    print("[build-aab] $", " ".join(str(c) for c in cmd)[:320], flush=True)
    env = dict(os.environ, JAVA_HOME=str(JDK))
    env["PATH"] = f"{JDK}/bin:" + env.get("PATH", "")
    r = subprocess.run([str(c) for c in cmd], env=env)
    if r.returncode != 0:
        raise SystemExit(f"command failed ({r.returncode}): {cmd[0]}")


def main():
    dex_files = sorted((MANUAL / "dex").glob("classes*.dex"))
    merged_manifest = MANUAL / "merged-AndroidManifest.xml"
    flats_file = MANUAL / "res-flats.txt"
    merged_assets = MANUAL / "assets-merged"
    if not dex_files or not merged_manifest.exists() or not flats_file.exists():
        raise SystemExit("manual build outputs missing: run "
                         "scripts/build-manual.py (real ads) first")
    if os.environ.get("ADS_TEST") == "1":
        raise SystemExit("refusing to bundle the TEST-ads build")
    bundletool = find_bundletool()
    if BUILD.exists():
        shutil.rmtree(BUILD)
    BUILD.mkdir(parents=True)
    flats = [Path(l) for l in flats_file.read_text().splitlines() if l.strip()]

    # Link resources/merged manifest/assets in protobuf format (AAB).
    proto_apk = BUILD / "proto.apk"
    run([AAPT2, "link", "-o", proto_apk, "-I", ANDROID_JAR,
         "--manifest", merged_manifest, "-A", merged_assets,
         "--min-sdk-version", MIN_SDK, "--target-sdk-version", TARGET_SDK,
         "--version-code", VERSION_CODE, "--version-name", VERSION_NAME,
         "--auto-add-overlay", "--proto-format"] + flats)

    # Assemble base module zip in bundletool layout.
    base_zip = BUILD / "base.zip"
    with zipfile.ZipFile(proto_apk) as src, \
            zipfile.ZipFile(base_zip, "w", zipfile.ZIP_DEFLATED) as dst:
        for name in src.namelist():
            data = src.read(name)
            if name == "AndroidManifest.xml":
                dst.writestr("manifest/AndroidManifest.xml", data)
            elif name == "resources.pb" or name.startswith(("res/", "assets/")):
                dst.writestr(name, data)
        for dex in dex_files:
            dst.write(dex, f"dex/{dex.name}")
        native_root = MANUAL / "native"
        if native_root.exists():
            for so in sorted(native_root.rglob("*.so")):
                dst.write(so, "lib/" + str(so.relative_to(native_root)))

    # Build + sign the bundle.
    ks = os.environ.get("UPLOAD_KEYSTORE")
    if ks:
        signing = [f"--ks={ks}",
                   "--ks-pass=pass:" + os.environ["UPLOAD_STORE_PASS"],
                   "--ks-key-alias=" + os.environ.get("UPLOAD_KEY_ALIAS", "upload"),
                   "--key-pass=pass:" + os.environ["UPLOAD_KEY_PASS"]]
        print("[build-aab] signing with UPLOAD keystore")
    else:
        signing = [f"--ks={TC / 'debug.keystore'}", "--ks-pass=pass:android",
                   "--ks-key-alias=androiddebugkey",
                   "--key-pass=pass:android"]
        print("[build-aab] WARNING: debug-signed bundle (validation only, "
              "Play will reject it; use UPLOAD_KEYSTORE for the real upload)")
    OUT_AAB.parent.mkdir(parents=True, exist_ok=True)
    if OUT_AAB.exists():
        OUT_AAB.unlink()
    run([JDK / "bin/java", "-jar", bundletool, "build-bundle",
         f"--modules={base_zip}", f"--output={OUT_AAB}"])
    ks_path = ks or str(TC / "debug.keystore")
    store_pass = os.environ.get("UPLOAD_STORE_PASS", "android") if ks else "android"
    key_pass = os.environ.get("UPLOAD_KEY_PASS", "android") if ks else "android"
    alias = os.environ.get("UPLOAD_KEY_ALIAS", "upload") if ks else "androiddebugkey"
    run([JDK / "bin/jarsigner", "-keystore", ks_path,
         "-storepass", store_pass, "-keypass", key_pass,
         "-sigalg", "SHA256withRSA", "-digestalg", "SHA-256",
         OUT_AAB, alias])

    # Validate by generating device APKs from the bundle.
    apks = BUILD / "device.apks"
    run([JDK / "bin/java", "-jar", bundletool, "build-apks",
         f"--bundle={OUT_AAB}", f"--output={apks}", "--mode=universal"] + signing)
    print(f"[build-aab] AAB built + validated: {OUT_AAB} "
          f"({OUT_AAB.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
