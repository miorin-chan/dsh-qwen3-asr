# Voice input (Qwen3-ASR)

[中文](README.zh.md) · [Design](DESIGN.md)

Use the DSH microphone to transcribe speech locally on macOS, Windows or Linux.
When you stop recording, Qwen recognizes the complete WAV in one pass and returns the model's words directly.
A remote browser sends the recording to the DSH host.
Qwen never forwards audio to a cloud service.
DSH defaults to 120 seconds and 4 MiB per recording.

## Setup

1. In **Plugins**, enable the built-in **Voice input** and **Voice input (Qwen3-ASR)**.
   If you installed **Voice Modular Improvement Plan**, enable its Qwen entry.
   Open the Qwen plugin page.
2. Under **Local speech models**, click **Download** next to the recommended **0.6B** model.
   If the files are already on disk but the model shows **Setup needed**, click **Prepare**.
   First-time setup installs Python and the inference library, then downloads the model.
   It needs access to GitHub, PyPI and Hugging Face.
   Downloading alone leaves the current engine unchanged.
3. To start using Qwen, click **Use for voice input** next to the selected model.
   To select a different model first, click **Choose for Qwen**.
   If you already use Qwen, click **Switch** to change models.
4. When the model shows **In use for voice input**, click the **Dictate** microphone in the composer.
   Click **Stop and transcribe** when you finish speaking.

Set the language in **Voice input**.
All standard models support mixed Chinese and English in one recording.
Leave detection on automatic or choose Mandarin, English, Cantonese, Japanese or Korean.
DSH lists a single Qwen engine. **Download and prepare** uses the selection on the Qwen plugin page.

## Choosing a model

| DSH host | Inference | Model files, excluding the runtime |
| --- | --- | --- |
| Apple Silicon Mac | MLX Audio on the Apple GPU | 0.6B at 8 or 4 bits (1.01 GB or 712.8 MB), 1.7B at 8 or 4 bits (2.47 GB or 1.61 GB) |
| Intel Mac, Windows or Linux | sherpa-onnx on the CPU | 0.6B Q8 (929.5 MB), 1.7B Q8 (2.31 GB) |

Start with 0.6B (8-bit on MLX). Choose 4-bit to save disk space or try 1.7B if you have more memory.
Qwen restores your profile's choice when available on this host.
With no saved choice, it can reuse an existing original MLX 1.7B 8-bit model.

MLX also offers **FormalASR 0.6B BF16** (1.58 GB), an experimental Chinese-only recognizer.
The model itself may rephrase speech into written Chinese.
Choose standard Qwen3-ASR to stay close to the original wording.

Windows and Linux support x64 (x86-64-v2 or newer) and ARM64.
Windows needs the system `tar.exe` and the Microsoft Visual C++ runtime for the host architecture.
Linux needs glibc 2.27+ and `/usr/bin/tar`.

## Setup status and switching

- The panel shows the backend and runtime status above the models.
  Click **Prepare** to check or install missing dependencies.
  If you set `pythonPath`, check that interpreter and its inference library.
  Qwen leaves your environment untouched.
- Cancelling a download keeps completed files for a retry.
  Click **Refresh** if progress stops updating.
  Downloading another model leaves the current transcription running.
- One Python worker stays warm across recordings.
  The first recording after a restart loads the model.
  Switching waits for the current transcription and saves the new choice only after a successful warmup.

## Local files and disabling Qwen

Installations using the same DSH home share model files in `$DSH_HOME/speech-to-text/qwen3-asr/models/<model-id>`.
The model panel shows a symbolic path for downloaded files.
Each backend uses its own model IDs.
Python, tools and virtual environments stay under `.mlx-runtime/` for MLX or `.onnx-runtime/` for CPU inference.
After changing installations, **Prepare** may still need to install the local runtime.

The plugin checks file sizes and SHA-256 hashes against a pinned version before reusing shared models.
If a shared model is missing or incomplete, a verified complete copy under the old runtime works in place, read-only.
During a download the plugin can copy verified files from an incomplete old snapshot without modifying the originals.
Before deleting a model in use, switch models or choose another recognition service.
Check the model name, path and disk usage before confirming.
Deleting shared files affects every installation using them.
The plugin verifies the files again before deletion and leaves external model folders, unrelated files,
old ONNX caches and the system Python installation alone.

Disabling **Voice input (Qwen3-ASR)** stops the worker and removes the Qwen engine and model controls.
Downloaded files stay on disk. You can still choose SenseVoice or cloud recognition in **Voice input**.

## Configuration

| Configuration | Default | Purpose |
| --- | --- | --- |
| `dataRoot` | `dshHomePath('speech-to-text', 'qwen3-asr')` | Absolute directory containing `models/<model-id>` |
| `runtimeDirectory` | `.mlx-runtime` or `.onnx-runtime` in the plugin directory | Absolute directory for managed Python and tools |
| `pythonPath` | Managed Python under `runtimeDirectory` | Absolute path to an environment with the selected backend's dependencies. The plugin never installs into a configured override |
| `modelDirectory` | unset | Absolute override for the original MLX 1.7B 8-bit model only. External folders cannot be deleted |
| `cpuOnly` | `false` | Set to `true` on Apple Silicon to use the CPU models instead of MLX |
| `maxNewTokens` | `2048` | Maximum output tokens per recording |
| `hotwords` | empty | Optional comma-separated hints for local recognition. The model may repeat these words even if they were never spoken |

Managed Python uses `venv/bin/python` for MLX, `venv-onnx/bin/python` for CPU on Unix
and `venv-onnx/Scripts/python.exe` on Windows.
The DSH bundle supplies `dataRoot` even when the Host process has no `DSH_HOME` environment variable.
Direct callers without `dataRoot` use `DSH_HOME` when available.
An explicit standalone `runtimeDirectory` without `dataRoot` keeps the original `model` (MLX 1.7B 8-bit)
and `models/<model-id>` layout.
DSH saves the model choice in the current profile.
Qwen3-ASR accepts `auto`, `zh`, `en`, `yue`, `ja` and `ko`.
FormalASR uses Chinese for both `auto` and `zh`.

The `qwen3_asr_models` tool lists local models, runtime status and download progress.
The tool needs full access to prepare a model, cancel a download, select a model or enable Qwen for voice input.
Deletion is available only on the plugin page.

## Checks

In a source checkout, run `pnpm install --frozen-lockfile` and `npm run build` before linking the plugin in DSH.
`npm test` builds the browser module and runs the tests.
`npm run check` also checks that the browser build is current.
Use `npm pack --dry-run --json` to inspect the package.

Set `QWEN3_ONNX_FRESH_SETUP=1` and run `node --test test/onnx-live.test.mjs` for a clean CPU setup test.
It downloads Python, dependencies, the 0.6B model and a pinned Cantonese clip into a temporary directory.
See the [CPU checks](docs/CPU-VERIFICATION.md) for the host matrix and the long-recording test.

To execute the GPU integration test, set `QWEN3_MLX_FIXTURES` to the absolute path
of the experiment's fixture directory containing the 2.19 s `brief.wav` and 104.84 s `long.wav`,
then run `npm test` with the model and environment installed.
Set `QWEN3_MLX_FRESH_SETUP` to the absolute path of `brief.wav` to also test the full fresh Prepare flow.
This test downloads the model and runtime again into a temporary directory and removes it after the run.
See the [integration notes](docs/MLX-VERIFICATION.md) for the five-model and DSH controller fixtures.
