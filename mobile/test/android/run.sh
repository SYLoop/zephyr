#!/usr/bin/env bash
# Black-box Android checks over adb (README.md here). Usage: test/android/run.sh SERIAL APK [OUT]
# SERIAL is an emulator with a fingerprint enrolled (emulator-NNNN) or redroid (localhost:5555,
# no fingerprint: the approval flows are skipped there).
set -euo pipefail
serial=$1 apk=$2 out=${3:-$PWD/android-shots}
here=$(cd "$(dirname "$0")" && pwd)
port=8790
adb_() { adb -s "$serial" "$@"; }
mkdir -p "$out"

node "$here/stub.js" >"$out/stub.log" 2>&1 &
stub=$!
trap 'kill $stub 2>/dev/null || true' EXIT
for _ in $(seq 1 20); do curl -fs "http://127.0.0.1:$port/__test/state" >/dev/null && break; sleep 0.5; done

adb_ wait-for-device
adb_ install -r "$apk" >/dev/null
adb_ reverse tcp:$port tcp:$port
adb_ shell locksettings set-pin 1234 >/dev/null 2>&1 || true # the passkey needs a screen lock; already set is fine

flows="$here/flows"
run() { maestro --device "$serial" test --test-output-dir "$out" "$flows/$1"; }
run 01-enrol.yaml
run 02-chat.yaml
if [[ $serial == emulator-* ]]; then
  run 03-approvals.yaml
  adb_ emu finger touch 1 && sleep 1 && adb_ emu finger remove 1
  run 04-approved-deny-expired.yaml
else
  echo "skip approvals: $serial has no fingerprint sensor"
fi

# Font scales: a screenshot and a uiautomator dump of the chat screen at each.
for fs in 1.0 1.3 1.5; do
  adb_ shell settings put system font_scale "$fs"
  adb_ shell am force-stop io.github.yansigit.zephyr
  adb_ shell am start -n io.github.yansigit.zephyr/.MainActivity >/dev/null
  sleep 4
  adb_ exec-out screencap -p >"$out/chat-fs$fs.png"
  adb_ shell uiautomator dump /sdcard/ui.xml >/dev/null
  adb_ exec-out cat /sdcard/ui.xml >"$out/chat-fs$fs.xml"
done
adb_ shell settings put system font_scale 1.0
curl -fs "http://127.0.0.1:$port/__test/state" >"$out/stub-state.json"
python3 -I - "$out/stub-state.json" <<'PY'
import json, sys
s = json.load(open(sys.argv[1]))
assert not s["failures"], s["failures"]
print("stub: keys", len(s["keys"]), "decided", s["decided"])
PY
