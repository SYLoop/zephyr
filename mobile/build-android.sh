#!/usr/bin/env bash
# The release APK, signed with the owner's key (README.md "Build in CI"); .github/workflows/android.yml
# runs it on the GPU server's runner, and it runs the same by hand from mobile/.
#   ANDROID_KEYSTORE_FILE  the keystore (PKCS12 or JKS)      ANDROID_KEY_ALIAS     its key's alias
#   ANDROID_KEYSTORE_PASSWORD                                 ANDROID_KEY_PASSWORD  (default: the store's)
# Prints the APK's path last. Needs Node 22, JDK 17 and $ANDROID_HOME (mise.toml installs them).
set -euo pipefail
die() { echo "build-android: $*" >&2; exit 1; }
cd "$(dirname "$0")"

for v in ANDROID_KEYSTORE_FILE ANDROID_KEYSTORE_PASSWORD ANDROID_KEY_ALIAS; do
  [ -n "${!v:-}" ] || die "$v is not set (README.md \"Build in CI\" makes the key)"
done
[ -f "$ANDROID_KEYSTORE_FILE" ] || die "no keystore at $ANDROID_KEYSTORE_FILE"
if command -v mise >/dev/null; then
  mise trust mise.toml >&2
  mise install --yes >&2
  eval "$(mise env -s bash)"
fi
[ -n "${ANDROID_HOME:-}" ] || die "ANDROID_HOME is not set"
java -version 2>&1 | grep -q '"17\.' || die "JDK 17 is needed"
sdk=$(command -v sdkmanager || echo "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager")
"$sdk" --sdk_root="$ANDROID_HOME" "platforms;android-35" "build-tools;35.0.0" "platform-tools" < <(yes) >/dev/null

npm ci --no-audit --no-fund >&2
npx expo prebuild -p android --clean >&2
echo "sdk.dir=$ANDROID_HOME" > android/local.properties
# The signing properties Android Studio passes: from a 0600 file, so no password is in argv.
esc() { local s=${1//\\/\\\\}; printf '%s' "${s//$'\n'/}"; }
trap "sed -i '/^android\\.injected\\.signing\\./d' android/gradle.properties" EXIT
chmod 600 android/gradle.properties
# Prebuild leaves the file without a last newline: start on a line of our own, or the first
# property joins prebuild's last line (and outlives the trap, which deletes whole lines).
{
  echo
  printf 'android.injected.signing.store.file=%s\n' "$(esc "$(realpath "$ANDROID_KEYSTORE_FILE")")"
  printf 'android.injected.signing.store.password=%s\n' "$(esc "$ANDROID_KEYSTORE_PASSWORD")"
  printf 'android.injected.signing.key.alias=%s\n' "$(esc "$ANDROID_KEY_ALIAS")"
  printf 'android.injected.signing.key.password=%s\n' "$(esc "${ANDROID_KEY_PASSWORD:-$ANDROID_KEYSTORE_PASSWORD}")"
} >> android/gradle.properties
(cd android && ./gradlew assembleRelease --no-daemon --max-workers=2 -Dorg.gradle.jvmargs=-Xmx3g \
  -PreactNativeArchitectures=arm64-v8a >&2)

apk=android/app/build/outputs/apk/release/app-release.apk
certs=$("$ANDROID_HOME/build-tools/35.0.0/apksigner" verify --print-certs "$apk")
# Prebuild's own signing is the Expo debug key: an APK still signed with it was not signed here.
if grep -q 'CN=Android Debug' <<<"$certs"; then die "the APK is signed with the debug key"; fi
grep 'certificate SHA-256 digest' <<<"$certs" >&2
realpath "$apk"
