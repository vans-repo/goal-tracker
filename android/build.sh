#!/bin/bash
# Builds goals.apk. Needs a JDK, ANDROID_HOME with build-tools 34.0.0 and platform android-34,
# and the signing key: KEY=/path/goals.keystore KEY_PASS=... VERSION=2 android/build.sh
# Every update must use the same key and a higher VERSION, or phones will refuse it.
set -euo pipefail
cd "$(dirname "$0")/.."
T=$ANDROID_HOME/build-tools/34.0.0 LIB=$ANDROID_HOME/platforms/android-34/android.jar OUT=$(mktemp -d)
mkdir -p "$OUT"/{assets,gen,classes,dex}
cp index.html style.css *.js icon-192.png "$OUT/assets/" && rm "$OUT/assets/sw.js"
"$T/aapt2" compile --dir android/app/res -o "$OUT/res.zip"
"$T/aapt2" link -o "$OUT/base.apk" -I "$LIB" --manifest android/app/AndroidManifest.xml --java "$OUT/gen" -A "$OUT/assets" \
  --min-sdk-version 29 --target-sdk-version 34 --version-code "$VERSION" --version-name "$VERSION" "$OUT/res.zip"
# -parameters avoids a crash in d8 when compiling with JDK 21.
javac -parameters -Xlint:-options -source 11 -target 11 -classpath "$LIB" -d "$OUT/classes" $(find android/app/java "$OUT/gen" -name '*.java')
"$T/d8" --release --lib "$LIB" --min-api 29 --output "$OUT/dex" $(find "$OUT/classes" -name '*.class')
(cd "$OUT/dex" && zip -q "$OUT/base.apk" classes.dex)
"$T/zipalign" -f 4 "$OUT/base.apk" "$OUT/aligned.apk"
"$T/apksigner" sign --ks "$KEY" --ks-pass env:KEY_PASS --out goals.apk "$OUT/aligned.apk"
"$T/apksigner" verify goals.apk
rm -rf "$OUT" goals.apk.idsig
ls -l goals.apk
