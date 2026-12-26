# The coach's notes on the clock of a sound file

A check of what the coach hears and shows, with no microphone, camera or server. Nothing of it is in the app.

1. `cargo test --release models_come -- --ignored`, then `listens_to_files -- --ignored --nocapture > NOTES.txt` in
   `hud/`, on a Mac, or on Linux after `macos/speech-libs.sh` with `--features listen`. `ZEPHYR_SPEECH` is where the
   models go, `ZEPHYR_SOUND` a folder of 16 kHz mono WAV files; `truth.json` beside them may say when the face is away
   (`{"NAME": {"away": [[from, to]]}}`), in place of the camera (`face.rs`).
2. `node replay.js NOTES.txt OUT [practice|real|real-off] [HINT,HINT...]` gives each note to the real page at its second and
   writes `OUT/NAME.jsonl`, a line at each change of the screen, and `OUT/NAME.end.json`, the numbers after it. The
   least time between two notes is 20 s.

`hud/macos/say.py` makes two small scenes in macOS's own voices and judges them; `hud.yml` runs it.
