# What the coach's build needs so that it can be checked (for session "zephyr")

Rules and marks: PASS.md. Test sound: `sounds/` (three of the twelve scenes are here, what is true in each is in `truth.json`; `make.py` makes them all).
Without these four things only the pages can be tested in the cloud, and everything that listens waits for the owner's Mac.

1. **Sound from a file.** In test builds the listening part takes a 16 kHz mono file in place of the microphone, on its own clock, and runs on Linux too.
2. **One line for each change.** The same test run writes when a cue was shown and when it went, in seconds of that sound, with its kind
   (`filler`, `quiet`, `face`) and whether the microphone is open.
3. **Names in the page.** A cue on the HUD carries `data-coach="filler|quiet|face"`, a hint `data-hint`, a grade on the screen after a
   practice `data-grade="better|usual|below|none"` with its item, and each number there `data-value`.
4. **The camera behind one function** that a test can replace: face in the frame, yes or no.

Measured while making the kit (GitHub's virtual M1 on macOS 27 and a Linux server, made-up voices; not the owner's Mac):

- **Keep the recogniser behind one function; do not settle on the processor yet.** One reading of the last 8 s with sherpa-onnx 2.0.4 took 0.4 to 0.75 s on
  that M1 (nine of ten under 0.65 to 0.9), too slow for a reading every 0.5 s (the marks are 0.4 s and 40 % busy). The same model through Core ML
  (`qa/coach-kit/ane.py`, FluidInference's v3) took 0.3 to 0.55 s there with 0.09 GB; a virtual Mac may not use the Neural Engine at all, so the
  owner's Mac should be faster. Which one the app uses is decided from the owner's Mac.
- **Memory:** weights beside the graph and prepacking off: 0.4 GB instead of 1.8 GB.
- **One "um" is one cue.** The same filler comes back in each reading and its place moves by up to 0.5 s. Compare where it *starts*, with 0.6 s of room.
- **When to show it: one constant, set later.** Shown at the first reading, a cue came for nothing in 3 of 15 test scenes; shown once it is sure (a second
  reading has it too, or the phrase is over), in none, but it comes about 0.6 s later and was over 2 s once on a slow machine. The kit measures both on the owner's voice.
- **"uh" is sometimes written "a" or lost.** The count after a practice is a little low, so word it as "about".
- **Models by Hugging Face commit and sum,** as `qa/coach-kit/kit.py` does. The files on sherpa-onnx's release page were replaced on Dec 25.
