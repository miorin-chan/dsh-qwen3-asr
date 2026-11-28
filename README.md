# Voice input (Qwen3-ASR)

[中文](README.zh.md) · [Design](DESIGN.md)

Adds local Qwen3-ASR 1.7B (INT8) transcription to DeepSeek Harness's existing voice input.
The model runs on CPU in a separate process on the DSH host.

## Install

Run `pnpm install --frozen-lockfile`, enable DSH's built-in **Voice input** bundle,
and add this checkout as a local plugin.
If DSH requests a restart, restart it before selecting `Qwen3-ASR 1.7B (INT8)` in **Settings → Voice input**.
Allow about 2.4 GB for model files on first use.

## Configuration

The bundle row accepts:

| Key | Default | Meaning |
| --- | --- | --- |
| `modelDirectory` | `~/.dsh/speech-to-text/qwen3-asr/models/qwen3-asr-1.7b` | Absolute model directory |
| `threads` | `4` | ONNX Runtime CPU threads |
| `maxNewTokens` | `2048` | Decoder cap; 120 s dictation needs well under this |
| `hotwords` | empty | Comma-separated terms baked into the Qwen3 chat prompt; experimental, may leak into the transcript |

If `DSH_HOME` is set, the default cache lives under that directory instead of `~/.dsh`.
Set `modelDirectory` to reuse a model stored elsewhere on the DSH host.

## Limits

- DSH still caps one recording at 120 s / 4 MiB and does not stream partial text.
- The provider accepts `auto`, `zh`, `en`, `yue`, `ja`, `ko`; Qwen3-ASR supports more,
  but the DSH language selector is intentionally short here.
- The model source is the sherpa-onnx conversion published on Hugging Face (`ilmina/qwen3-asr-1.7b-sherpa-onnx`),
  converted from `Qwen/Qwen3-ASR-1.7B` (Apache-2.0).
- This is an unpublished plugin, verified on Apple Silicon with DSH Desktop.
  Other host platforms are unverified.

## Checks

Run `npm test` for the Host and worker syntax checks and the provider registration smoke test.
Use `npm pack --dry-run --json` to inspect the package contents.
