# Changelog

## Unreleased

- Transcribe locally on Windows, Linux and Intel Macs with Qwen3-ASR 0.6B or 1.7B on the CPU.
  Apple Silicon keeps MLX by default.
  The model panel and agent tool list the models for the current host.

## 0.1.0 — 2026-12-18

- Initial public release: download and switch local Qwen3-ASR speech models, then transcribe recordings
  through DSH's built-in Voice input.
- Supports the four standard Qwen3-ASR models plus the experimental FormalASR model,
  and reuses an existing 1.7B 8-bit download.
