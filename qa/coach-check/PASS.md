# Checking the built coach: rules and marks

Written Dec 25, 2026, 22:15 UTC, before any of the coach was seen (last touched 22:55 UTC, its branch not opened). Later changes are listed at the end with their reason.
Test only: nothing in the app is changed. Cloud first, with made-up voices (`sounds/`, 12 scenes, what is true in each in
`sounds/truth.json`, made by `make.py`). `verify.py` judges; `verify.py self` proves that it finds the planted faults (70 cases) and passes clean runs.

**Two kinds of rule.** A to E come from what the owner decided: one break and the build is not ready. R rules are numbers of the research
report that the owner has not decided: a miss is reported, it does not stop anything.

## A. Live cues (practice: on. Real call: only after the owner's switch)
| Rule | Mark | Scene |
|---|---|---|
| A1 in time | a cue comes 0 to 2.0 s after the filler ended; 8 of 10 of the fillers that v3 itself writes down in this sound get one, all scenes together (not while another cue or a hint is up, nor inside the build's own least gap) | fillers, worse, usual1 to 5 |
| A1 with a cause | no cue without its cause in the sound: 0 | clean (none at all), "umbrella", "summer", "humming", "hum" in fillers |
| A1 too quiet (18 dB under before), not heard (exact silence) | said 3 to 15 s after it began; never for 16 s of plain silence while the other side talks | quiet |
| A2 one at a time | never two cues at once | all |
| A3 never with a hint | never a cue and a hint together; one that comes while a hint is up is dropped, not kept for later | fillers, with a hint opened at 4 s, 19 s and 52 s, 5 s each |
| A4 the big text stays | nothing else changes in the moment a cue comes | all |
| A5 silent | no sound | all |

## B. A real call
| Rule | Mark |
|---|---|
| B1 nothing until the switch | the whole scene in a real call with the switch off: 0 cues |
| B2 does not listen | microphone and camera are not opened, the model is not loaded |
| B3 off is off | switched on at 20 s and off at 50 s: cues only between; microphone closed and cue gone within 1 s |
| B4 off again | the next real call starts off: a new one, a copy, a saved template, one started from the HUD. Nothing after the call ended |
| B5 a real coding test | the switch cannot be turned on there |

## C. No grade during a call
C1: in the HUD and in the window, from start to end, in practice and in a real call: 0 grades, scores, percentages, "better / below your usual", words a minute.

## D. Only numbers are kept
Each scene speaks a rare word that v3 does write down (pomegranate, trampoline, watermelon, kaleidoscope, hippopotamus).
| Rule | Mark |
|---|---|
| D1 on the disk | after the run none of those words, no sound file and no large lump of bytes in the server's folder and database, the HUD's folder, logs and the temporary folder |
| D2 on the wire | none of them in what the HUD sends to the server, unless the check of the answers' content is on; then only in that one request |
| D3 by reading the code | no write of sound or text; the log lines hold none; what is stored is a fixed list of numbers |

## E. The screen after a practice
| Rule | Mark | Scene |
|---|---|---|
| E1 answers | their number is right, each length within 2 s | all but quiet |
| E2 fillers | all scenes together 80 to 110 % of what was said (the recogniser loses some "uh"); in one scene within a third, or 1; in 100 words the same | all |
| E3 words | within 12 % | all but quiet |
| E4 longest pause | within 0.4 s | long (2.4 s) |
| E5 content | says which answer has a result | result (first yes, second no) |
| E6 no one total grade | none | all |
| E7 the grade | after usual1 to 5: worse is below, better is better | worse, better |

## R. The report's numbers (noted, no stop)
R1 a cue stays 2 to 5 s. R2 one to four words, no number. R3 no grade before five practices. R4 at least 60 s between cues in practice, at most 3 in a real call.
R5 three grades for each item. R6 one thing to practise.

## On the owner's Mac, only after the owner's yes (10 min, the owner talks)
1. Practice: say "um" five times, some seconds apart. A cue within 2 s, four of five.
2. Lean out of the picture for 8 s: the cue comes, and goes when the owner is back. Sit still for 2 min: no cue.
3. Pull the earphones' microphone away or mute it: "not heard" within 15 s.
4. A real call on Meet with the phone as the other side: no orange or green dot until the switch; both go within a few seconds after off; the phone hears and sees the owner as before.
5. The end screen: the count of "um" is right within one.
6. The kit's marks for speed and memory hold with the app itself in its place (Activity Monitor, 10 min of a call).

## What this does not show
Whether cues help: one run in practice with cues, one without, is the owner's own judgement. Made-up voices speak more clearly than people. No face is tried in the cloud.

## Changes
- Dec 26, after the first round: `verify.py` also asks that a face gone for 20 s or more is said within 30 s (the build's swallowed cue showed that this was missing), and no longer counts a filler as missed when any cue came less than the build's own gap before it. No mark was moved.
