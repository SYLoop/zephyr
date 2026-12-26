# The coach's measuring kit: how to run it on the owner's Mac

For one Claude Code session on that Mac. Every step needs the owner's yes to "measuring on the Mac"; without it, stop here.
The owner is at the Mac for steps 2, 5 and 7 (about 25 minutes in all); the rest runs alone. Speak Korean to the owner.

What it touches: only this folder. Python, packages and models go into `.work/` (about 5 GB, from GitHub, PyPI and
Hugging Face, each checked against a fixed sum). It installs nothing elsewhere, changes no setting, and sends nothing out.
Two permissions come up: Chrome's microphone and camera for `127.0.0.1`, and the camera for Terminal. Recordings and texts stay
in `.work/`; `results/` holds numbers only. If a line starts with STOP, stop and report it; do not work around it.

This is for the coach's build 0a8b21f. If another build goes to the Mac: `COACH` in `.github/workflows/coach-kit.yml`, then a new commit, run and sum here.

**Get it** (the commit is fixed, so it is the version that was tried):

```sh
mkdir -p ~/zephyr-coach-kit && cd ~/zephyr-coach-kit
curl -fsSL https://codeload.github.com/SYLoop/zephyr/tar.gz/6f304d09f3d1a46ab8067696e967150e501da37a | tar -xz --strip-components 3 '*/qa/coach-kit/*'
```

Then the app's own listening, `listen`: the coach's code of the build to be installed, made into a program that hears sound files
(`app.py` says how it differs). It is the artifact `coach-listen` of GitHub Actions run 51898460393; put it into `.work/app/` and check it:

```sh
gh run download 51898460393 -R SYLoop/zephyr -n coach-listen -D .work/app   # without gh here: another session copies the file, as for the app
cd .work/app && echo "34553ca5c0420a39f34f8f54643e439100df5477a34880ec19f6ed7de04ee895  listen" | shasum -a 256 -c && chmod +x listen && cat commit && cd ../..
```

`commit` must be the commit of the app that is to be installed. If it is another one, stop: the figures would describe another app.

| | Run | Who | About |
|---|---|---|---|
| 1 | `./kit.sh setup` | alone | 5 min, 2.6 GB to download |
| 2 | `./kit.sh read` | **the owner** reads 20 sentences and answers 5 questions in Chrome, with the earphones used for calls | 12 min |
| 3 | `./kit.sh speed` | alone, no other heavy work; before `score` | 3 min |
| 4 | `./kit.sh score` | alone | 12 min |
| 5 | `./kit.sh check` | **the owner** listens to the places where the models differ and picks what was said | 5 min |
| 6 | `./kit.sh meet` | a Meet call is open (below); then runs alone | 22 min |
| 7 | `./kit.sh camera` | **the owner** presses Allow, the call is still open; keep the kit's Chrome window in front | 2 min |
| 8 | `./kit.sh report` | alone; send `results/summary.txt` and `results/*.json` back | |
| 9 | `./kit.sh clean` | alone, after the results were read | |

`read`, `check`, `meet` and `camera` wait for a person or for a long time: run them in the background and read their output.

**The call for steps 6 and 7.** The owner plugs the Mac in, opens a Meet call of their own in Chrome with the camera on, joins it from the phone
(muted, camera on) and stands the phone up beside the Mac. Nobody else is in it. Then start step 6.
After step 6 ask the owner: "2분이 지난 뒤에 휴대폰에서 화면이나 소리가 끊겼나요?" and run `./kit.sh note meet no` (or `yes` if it broke up).
After step 7 ask: "휴대폰에 보이는 내 화면이 멈추거나 크기가 바뀌었나요?" and run `./kit.sh note camera no` (or `yes`).

**If something does not go.**
- `read` was closed halfway: run it again, it goes on where it stopped.
- Step 7 says "no permission": the owner opens System Settings, Privacy & Security, Camera, turns Terminal on, and you run it once more.
- 8 GB of memory: close other apps before steps 3 to 6.

**Clean-up.** Step 9 removes `.work/` with the recordings, texts, models and Python. The numbers stay in `results/`. The owner can take the
permissions back in System Settings, Privacy & Security, Camera (Terminal), and in Chrome's settings for `127.0.0.1`.
Then `~/zephyr-coach-kit` can go to the Trash.
