# Changelog

## 0.1.9 — 2026-12-30

- Support DSH 0.4.1 and align the installation range and build dependencies with this release line.

## 0.1.8 — 2026-12-29

- Reuse shared uv runtime and cache root helpers from local-model-cache.
- Expose switch control in atlas settings.

## 0.1.7 — 2026-12-28

- Bundle the pure-ESM `transcribe-cpp` and `koffi` loader into `transcribe-cpp.js` and depend directly
  on the script-free `@koromix/koffi-*` and `@transcribe-cpp/*` prebuilt `optionalDependencies`,
  eliminating dependency install scripts.

## 0.1.6 — 2026-12-28

- Stop standby prewarming from downloading missing model files in the background.
- Prefer the DSH transport for model catalog requests when available.

## 0.1.5 — 2026-12-26

- Support the DSH 0.4.0 release line.
- Add `transcribe.cpp` as the default backend with backend selection, `Q4_K_M` guidance,
  and legacy shared-root model cleanup.
- Add idle worker unload presets, GGUF `nCtx` tuning, standby prewarm support,
  and a quick-add hotwords management modal.

## 0.1.4 — 2026-12-22

- Expose native plugin details to Atlas, unify third-party notices, shorten the detail page,
  and align localized copy across eight locales.

## 0.1.3 — 2026-12-21

- Return the native DSH transcript directly.
  Remove optional text processing and private result fields.
- Show runtime status separately from model downloads, put the recommended model first
  and retry interrupted progress reads.
- Allow a running model to recover missing shared files.
  Recheck the environment after a failed worker launch.

## 0.1.2 — 2026-12-19

- Share verified Qwen model files within a `DSH_HOME`
  and display model removal paths alongside protected runtime cache guidance.
- Await cancellable optional text refinement and resolve model paths at load time.

## 0.1.1 — 2026-12-18

- Transcribe locally on Windows, Linux and Intel Macs with Qwen3-ASR 0.6B or 1.7B on the CPU.
  Apple Silicon uses MLX by default and supports CPU inference with `cpuOnly`.
- Show the models available on the current host in the model panel and agent tool.
- Let idle Python workers exit cleanly so Windows can release the runtime files when Qwen stops.

## 0.1.0 — 2026-12-18

- Initial public release: download and switch local Qwen3-ASR speech models, then transcribe recordings
  through DSH's built-in Voice input.
- Supports the four standard Qwen3-ASR models plus the experimental FormalASR model,
  and reuses an existing 1.7B 8-bit download.
