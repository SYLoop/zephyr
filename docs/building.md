# Building the image

[← README](../README.md)

## Building the image

`zephyr up --build` builds `deploy/Dockerfile` from pinned sources: this repo, `rpi-providers` from
`yansigit/rpi-package`, the Cursor provider from `crates/zephyr-cursor`, `rpi-claude-agent` from
`yansigit/rpi-provider-plugins`, and the upstream `rpi` release that `RPI_VERSION` in `deploy/Dockerfile` pins (sha256 checked). Your `gh
auth token` goes in as the BuildKit secret `gh_token`, which is never stored in a layer. The
provider sources are pinned to commit SHAs by the build args (`RPI_PACKAGE_REF`, `PLUGINS_REF`);
local checkouts can stand in for them with `--build-context rpi-package=<dir> --build-context
provider-plugins=<dir>` (see the Dockerfile). Both provider repos are public, so no token is needed.

A smaller image leaves the owner's provider sources out: an empty repo arg skips that source.

```sh
docker build -f deploy/Dockerfile --build-arg RPI_PACKAGE_REPO= --build-arg PLUGINS_REPO= \
  -t ghcr.io/yansigit/zephyr:$(zephyr --version | cut -d' ' -f2) .   # or your ZEPHYR_REPO
zephyr up    # finds the image locally and runs it
```

Without `RPI_PACKAGE_REPO` you lose OpenCode Go, Antigravity, ChatGPT/Codex and every `[[mcp]]`
connector; without `PLUGINS_REPO`, Claude through the Agent SDK (`zephyr login claude-code`). What
stays: zephyr, the policy plugin, Cursor and rpi's own providers (the Anthropic API key). The
config still lists every extension; the agent starts without the missing ones and `zephyr doctor`
names each. `gh workflow run image.yml -f providers=none` builds and checks this variant in CI
(`:dev-minimal`, never pushed).

The build arg `SIGNAL` (default 1) puts signal-cli 0.14.10 and a Java 25 runtime cut to its needs
by `jlink` in `/opt/zephyr/signal`, for the Signal channel: 190 MB on disk (126 MB of jars, a 64 MB
runtime), 160 MB more to pull. `--build-arg SIGNAL=0`
leaves them out, and an arm64 build has none (libsignal's native library ships for x86_64 only);
without `/opt/zephyr/signal` the Signal channel is off.

Voice notes (whisper.cpp with Vulkan, a cut-down static ffmpeg, Piper and their models, about
490 MB in `/opt/zephyr/voice`) are in the image by default. `zephyr up --build` passes no build
args, so build by hand to change that, then point `ZEPHYR_IMAGE` at the tag:
- `--build-arg VOICE=0` leaves voice out; `zephyr doctor` then reads `voice: not in this image`.
- `--build-arg KO_VOICE=1` adds Piper's Korean voice (`ko_KR-kss-medium`), so replies in Korean
  are spoken too; without it they stay text. Its training data, the KSS dataset, is licensed CC
  BY-NC-SA 4.0: non-commercial use only. Whisper hears Korean either way.

```sh
docker build -t zephyr-local:ko --build-arg KO_VOICE=1 -f deploy/Dockerfile .
```

The base images (`rust`, `node`, `ubuntu`, uv and the Dockerfile frontend) are pinned by digest,
which `deploy/bump-rpi.sh` does not move: to take a tag's security fixes, read its multi-arch digest
with `docker buildx imagetools inspect ubuntu:24.04 --format '{{json .Manifest.Digest}}'` and
replace it in `deploy/Dockerfile`.

Pushing a `v*` tag publishes `ghcr.io/yansigit/zephyr:<version>` (`.github/workflows/image.yml`,
which tags `ghcr.io/<the repository it runs in>`, so a fork publishes to its own).

The CLI runs and upgrades from `ghcr.io/yansigit/zephyr` unless `ZEPHYR_REPO` names another
repository: in the environment for one shell, or at build time under its own name
(`ZEPHYR_BUILD_REPO=… cargo install …`, or `--build-arg ZEPHYR_BUILD_REPO=…` for the image's own
CLI), which the CLI keeps; a `ZEPHYR_REPO` exported while you build is not baked in. `ZEPHYR_IMAGE`, one
exact image, wins over both. Your `gh` token only ever goes to ghcr.io; for another registry,
`docker login` to it yourself.
