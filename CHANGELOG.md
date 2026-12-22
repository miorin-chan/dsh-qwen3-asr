# Changelog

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
