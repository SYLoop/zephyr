# Android checks

Black-box checks of the release APK on x86_64 Android, driven over adb, against
`test/ui/stub-server.js` (the same fake daemon as `npm run test:ui`). They repeat by script what
was checked by hand on the owner's GPU server on 2026-12-08 (results below).

**Status:** all four flows pass on the SDK emulator, and 01–02 on redroid (Maestro 2.13.0,
2026-12-08). The CI job below is still only a proposal.

Tools: `mobile/mise.toml` pins Node, JDK 17, the SDK's cmdline-tools and Maestro (`mise install`
in `mobile/`). Set `ANDROID_HOME` to the SDK root holding the packages; mise's `sdkmanager` needs
`--sdk_root="$ANDROID_HOME"`.

## Devices

- **redroid** (Android 14, `redroid/redroid:14.0.0_64only-latest`, guest rendering, binderfs),
  for fast UI checks: no fingerprint sensor, so no approvals.
- **SDK emulator** (`system-images;android-35;google_apis;x86_64`, KVM, `-gpu swiftshader_indirect`),
  for approvals: a PIN (`locksettings set-pin 1234`) and a fingerprint enrolled once in Settings
  (touches with `adb emu finger touch 1`).

## Build the test APK

As in `mobile/README.md`, for x86_64, with one local change: the stub is plain http on
`127.0.0.1` (`api.ts` `transport`), which a release build refuses, so the test build allows
cleartext. `android/` is git-ignored; never ship this APK.

```sh
npx expo prebuild -p android --clean
sed -i '0,/<application /s//<application android:usesCleartextTraffic="true" /' android/app/src/main/AndroidManifest.xml
(cd android && ./gradlew assembleRelease -PreactNativeArchitectures=x86_64)
```

## Run

```sh
test/android/run.sh emulator-5556 android/app/build/outputs/apk/release/app-release.apk /tmp/android-shots
```

`run.sh` starts the stub on 8790, `adb reverse`s it, sets a PIN, runs `flows/01`–`04` (approvals
only on an emulator), touches the fingerprint between 03 and 04, takes the chat screen at font
scales 1.0, 1.3 and 1.5, and fails if the stub recorded a failure (a passkey it refused).

## Proposed CI job (not added)

A separate self-hosted runner label, e.g. `zephyr-android`, on a host with `/dev/kvm`. The
`zephyr-local` runners deliberately have neither KVM nor a privileged Docker, so this must not be
one of them. Trigger: nightly and on `mobile/**` changes, on pushes and same-repo PRs only (never
a fork's code), `continue-on-error: true` at first, like `real-rpi`. Steps: `npm ci`, the build
above, boot the emulator from a prepared AVD snapshot (PIN and fingerprint already set),
`run.sh`, upload the shots. Registering the runner and editing `.github/workflows` wait for the
owner.

## What was checked by hand (2026-12-08)

| Check | redroid 14 | emulator 35 |
|---|---|---|
| Enrol (stub verified rpIdHash, origin, UP/UV/AT, ES256) | pass | pass |
| Chat send, streamed markdown reply, Korean in the device CJK font | pass | — |
| Composer above the keyboard (adjustResize) | pass | — |
| Approve: BiometricPrompt "Approve #7", fingerprint, signed assertion verified | n/a | pass |
| Wrong finger, then cancel: "Nothing was signed", nothing decided | n/a | pass |
| Deny: no prompt, unsigned | n/a | pass |
| Expired card: listed under Expired, no Approve/Deny | n/a | pass |
| Back: drawer closes; Approvals → Chat; Chat leaves the app | — | pass (after the fix) |
| Rotation: stays portrait (`orientation: 'portrait'`) | — | pass |
| Reduced motion (three animation scales 0): drawer and sheet appear at once | — | pass |
| 5 sizes × font scale 1.0/1.3/1.5: no clipping; narrow bar folds New chat and the count | pass | — |
| Clickable nodes ≥ 44 dp with a label (uiautomator) | pass, but see below | pass |

Found and fixed: the primary button's gradient stopped 44 dp short of its right edge (an Svg
`width="100%"` resolved against the padded content box on Android); back on Approvals, Activity
or Settings left the app; the setup form's keyboard Next only closed the keyboard instead of
moving to the next field (found by flow 01).

Noted, not changed:
- The composer's `TextInput` is 42 dp tall at font scale 1.0 (its 64 dp pill is not itself a
  touch target).
- At 360 × 640 dp the setup screen's Add this phone is below the fold; the web flow accepts the
  same at 320 × 640.
- Enrolment asks for no fingerprint (registration is `fmt: none`, unsigned), although step 3 on
  the setup screen says "Confirm with your fingerprint or face". The first signature (an approval
  or a sign-in) does ask.
- The stub reports a fixed `expires_in_secs` on every fetch, so a card proposed with a short
  expiry counts as waiting for those seconds after each app start. The real daemon counts down.

Untested here: StrongBox and real biometric hardware, OEM fonts, FCM push (no Firebase project
on the test device), iOS.
