# zephyr for Android and iOS

The phone app for your zephyr: chat with the agent, approve or refuse what it asks with your
fingerprint or face, and get a notification when something waits for you.

**What you need first:** zephyr's web app set up (`zephyr web setup`, see
[docs/web-app.md](../docs/web-app.md)), and the Tailscale app on the phone, signed in to the same
tailnet. **There is no store release:** you build the app yourself (below) and install it. The
browser web app does the same without building anything; this app adds a hardware key and native
notifications.

Under the hood it is React Native / Expo (TypeScript) and speaks exactly what the web app
(`crates/zephyr/assets/web/app.js`) speaks; DESIGN §4.3.3 has the protocol.

## Why the app is its own passkey

The daemon lives on a tailnet-only host (`https://<name>.ts.net`). Platform passkeys need the
host to serve `/.well-known/assetlinks.json` (Android) or `apple-app-site-association` (iOS) to
Google's or Apple's servers, which a tailnet-only host can't. So the app is the WebAuthn
authenticator:

- `modules/zephyr-keystore` (Kotlin, `expo-modules-core`) makes an EC P-256 key in AndroidKeyStore
  (StrongBox if present, else the TEE). It is non-exportable and needs the user for every
  signature: `setUserAuthenticationRequired(true)`, per-use authorization (timeout 0) with
  `BIOMETRIC_STRONG | DEVICE_CREDENTIAL` (API 30+; biometric-only below), bound to a
  `BiometricPrompt` `CryptoObject`. The key cannot sign without a fingerprint, face or screen
  lock, which is what makes the UV flag in the authenticator data honest. The device credential is
  allowed so the key stays usable when no biometric is enrolled or one is locked out, and
  `setInvalidatedByBiometricEnrollment(false)` so adding a finger does not destroy the passkey
  (anyone holding the PIN could add a finger anyway).
- On iOS the same module (`ios/ZephyrKeystoreModule.swift`) makes the P-256 key in the Secure
  Enclave with `.privateKeyUsage | .userPresence` and `WhenPasscodeSetThisDeviceOnly`: every
  signature asks for Face ID, Touch ID or the passcode, the key never leaves the chip, and it is
  not backed up. `.userPresence` rather than `.biometryCurrentSet` for the same reason as
  Android's enrolment setting. The simulator has no Secure Enclave; there the key is a plain
  keychain key under the same access control.
- `src/webauthn.ts` + `src/cbor.ts` build what a browser would: `clientDataJSON`, the
  attestation object (`fmt: none`) and `authenticatorData` (flags `UP|UV|AT` = 0x45 at
  registration, `UP|UV` = 0x05 and a persisted, strictly increasing counter for assertions).
  The daemon's check is `crates/zephyr/src/web/passkey.rs`; `test/vectors/webauthn.json` holds a
  registration and an assertion made from a fixed software key for a Rust test to feed it.
- Approvals follow app.js: `zephyr.web_challenge` (over the card's SHA-256) → BiometricPrompt →
  `zephyr.decide` with the assertion. Deny and cancel are unsigned.

## Build (Android)

Needs Node 22, JDK 17 and the Android SDK (platform 35, build-tools 35.0.0); `mise install` here
installs the first two and the SDK's cmdline-tools (`mise.toml`).

```sh
cd mobile
npm ci
npx expo prebuild -p android --clean          # writes android/ (git-ignored)
echo "sdk.dir=$ANDROID_HOME" > android/local.properties
cd android
./gradlew assembleRelease --max-workers=2 -Dorg.gradle.jvmargs=-Xmx3g \
  -PreactNativeArchitectures=arm64-v8a        # drop the flag to build all four ABIs
```

The APK is `android/app/build/outputs/apk/release/app-release.apk`. Prebuild signs release
builds with the Expo debug keystore; replace the `signingConfig` in `android/app/build.gradle`
(or build with EAS) before distributing it, or let CI sign it with your key (below).

## Build in CI

`.github/workflows/android.yml` builds the release APK with `build-android.sh` (the steps above,
signed with your key, for arm64) on the owner's `zephyr-local` runners (`deploy/runner`; repo
variable `ZEPHYR_ANDROID_RUNNER` names another label). The job installs `mise`, which installs Node,
JDK 17 and the SDK's cmdline-tools from `mise.toml`; on a runner with no `mise`, the build needs
JDK 17 and `ANDROID_HOME`. A `v*` tag puts the APK on
that tag's GitHub release; `gh workflow run android.yml` puts it on the prerelease `android-latest`.
It never runs for a pull request, so no PR's code sees the key.

The signing key is yours to make: Android has no authority that issues one, and an app outside
the Play Store is identified by the key alone. Make it once, with the JDK's `keytool`, and keep the
file and its password somewhere safe besides GitHub: every later APK must be signed with the same
key, or the phone refuses it as an update.

```sh
keytool -genkeypair -keystore zephyr-release.p12 -storetype PKCS12 -alias zephyr \
  -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=zephyr"
base64 -w0 zephyr-release.p12 | gh secret set ANDROID_KEYSTORE_BASE64
gh secret set ANDROID_KEYSTORE_PASSWORD     # the password keytool asked for
gh secret set ANDROID_KEY_ALIAS --body zephyr
gh secret set GOOGLE_SERVICES_JSON < google-services.json   # optional: push (below)
```

A PKCS12 key's password is the store's, so `ANDROID_KEY_PASSWORD` is only for a JKS store with a
key password of its own. The build fails if the APK is still signed with the Expo debug key, and
prints its certificate's SHA-256 digest. An app installed from a debug-signed build cannot be
updated by one signed with your key: uninstall it first, then enrol the phone again (`/web rm`
the old passkey).

## Build (iOS)

Needs a Mac with Xcode 16 and CocoaPods, and a paid Apple Developer account: the build carries the
push entitlement, which a free account cannot sign.

```sh
cd mobile
npm ci
npx expo prebuild -p ios --clean               # writes ios/ (git-ignored)
cd ios && pod install && open zephyr.xcworkspace
```

In Xcode, pick your team under Signing & Capabilities (the bundle id is
`io.github.yansigit.zephyr`; change it in `app.config.ts` if it is taken, and use the same one in
the daemon's `apns` service), plug in the iPhone and Run. Or build in the cloud with
`npx eas-cli build -p ios` (an Expo account; no Mac needed) and install through TestFlight.

## Install (Android)

```sh
adb install -r android/app/build/outputs/apk/release/app-release.apk
```

or copy the APK to the phone and open it (allow "install unknown apps"). The phone needs the
Tailscale app, connected to your tailnet, and a screen lock (the passkey requires one).

## Enrol

1. In `zephyr chat`: `/web enrol phone`. It prints a one-time code.
2. Open the app, enter the daemon's address (`zephyr.<tailnet>.ts.net`), the code, and
   optionally a name, and tap "Add this phone". Or open
   `zephyr://enrol?host=<name>.ts.net&code=<code>` (for example from a QR code) to fill the form.
3. The app makes the key and registers it. `/web` lists it; `/web rm NAME` revokes it.

When the session cookie lapses the app shows "Sign in": one fingerprint prompt, a login ceremony
signed with the same key.

## Enable push on iOS (APNs)

Nothing goes into the build: the daemon sends to Apple itself (DESIGN §4.3.3, `web/apns.rs`).
Make an APNs key in the Apple Developer site and save it in the daemon's vault ([docs/web-app.md](../docs/web-app.md),
"iPhone app notifications"). In the app: Settings, "Turn notifications on", which
registers `POST /api/push {"endpoint": "apns:<device token>", keys}`.

The alert has no content: "zephyr: approve #N" (with Approve on a quick card, and Deny) or "New
reply". Tapping it opens the card; the buttons call `/api/push/decide` as on Android. What the
card asks is read in the app, so Apple never carries it. Showing the text in the notification
would need a Notification Service Extension that decrypts the RFC 8291 body; it is not built.

## Enable push on Android (FCM)

Push is off unless the build has a Firebase config; the app builds and runs without it, and
Settings says so.

1. Create a Firebase project, add an Android app with package `io.github.yansigit.zephyr`, and
   save its `google-services.json` as `mobile/google-services.json` (git-ignored).
2. Rebuild (`expo prebuild --clean`, then gradle); `app.config.ts` wires the file in.
3. Save the Firebase service account in the daemon's vault ([docs/web-app.md](../docs/web-app.md),
   "Android app notifications").
4. In the app: Settings, "Turn notifications on". It registers
   `POST /api/push {"endpoint": "fcm:<token>", "keys": {p256dh, auth}}` with a P-256 key pair and
   16-byte auth secret generated on the phone (private parts in secure storage).

Messages are data-only; `data.z` is an RFC 8291 `aes128gcm` body. A background task
(`expo-task-manager`) decrypts it in JS and shows the notification `sw.js` would: a card
(`card-<id>`, with Approve when `quick`, and Deny) or a reply. Tapping opens the card; the buttons
call `/api/push/decide` like the service worker and fall back to the card if the daemon refuses.

## Tests

```sh
npm test            # Jest: CBOR, WebAuthn builders, RFC 8291 vector, markdown; writes test/vectors/webauthn.json
npm run typecheck
npm run test:ui     # exports the web build, drives it in Chromium against test/ui/stub-server.js
```

`test:ui` runs the real app on react-native-web, with `src/keystore.web.ts` (a WebCrypto software
key) and `src/storage.web.ts` standing in for the native modules; Metro only picks the `.web.ts`
files for web builds. It saves screenshots to `$SHOTS`. It does not exercise the Keystore,
BiometricPrompt, the Secure Enclave, FCM or APNs, and the Swift module has not been compiled in
this repository's checks: build it in Xcode or EAS before trusting it.
