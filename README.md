# Voice input (Qwen3-ASR)

[中文](README.zh.md) · [Design](DESIGN.md)

Use the DSH microphone to transcribe speech locally on macOS, Windows or Linux.
When you stop recording, Qwen recognizes the complete WAV in one pass and returns the model's words directly.
A remote browser sends the recording to the DSH host.
Qwen never forwards audio to a cloud service.
DSH defaults to 120 seconds and 4 MiB per recording.

## Setup

1. In **Plugins**, enable the built-in **Voice input** and **Voice input (Qwen3-ASR)**.
   Open the Qwen plugin page.
2. Under **Local speech models**, click **Download** next to the recommended **0.6B** model.
   If the files are already on disk but the model shows **Setup needed**, click **Prepare**.
   By default Qwen uses the bundled **transcribe.cpp** engine (single-file GGUF,
   no Python runtime), so first setup only downloads the model from Hugging Face.
   If you switch **Inference engine** to **MLX** or **ONNX**, first setup also installs Python
   and the inference library from GitHub and PyPI.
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

| DSH host | Inference engine | Model files, excluding the runtime |
| --- | --- | --- |
| Apple Silicon Mac | `transcribe.cpp` (default, Metal GGUF) or MLX Audio (Apple GPU) | GGUF: 0.6B Q8_0 (850.4 MB) / Q4_K_M (589.6 MB), 1.7B Q8_0 (2.19 GB) / Q4_K_M (1.32 GB). MLX: 0.6B at 8/4-bit (1.01 GB / 712.8 MB), 1.7B at 8/4-bit (2.47 GB / 1.61 GB) |
| Intel Mac, Windows x64, Linux x64 / ARM64 | `transcribe.cpp` (default: CPU on Intel Mac, Vulkan+CPU on Win/Linux) or sherpa-onnx (CPU) | GGUF: 0.6B Q8_0 (850.4 MB) / Q4_K_M (589.6 MB), 1.7B Q8_0 (2.19 GB) / Q4_K_M (1.32 GB). ONNX: 0.6B Q8 (929.5 MB), 1.7B Q8 (2.31 GB) |
| Windows ARM64 | sherpa-onnx (CPU; set `TRANSCRIBE_LIBRARY` to enable a custom `transcribe.cpp` build) | ONNX: 0.6B Q8 (929.5 MB), 1.7B Q8 (2.31 GB) |

Start with 0.6B (Q8_0 on `transcribe.cpp`, 8-bit on MLX) for extra headroom against noise and accents.
On `transcribe.cpp`, **0.6B Q4_K_M** (589.6 MB) is a compact pick: about 30% smaller and faster than Q8_0,
with everyday mixed Chinese-English accuracy close to Q8_0.
On MLX, keep **8-bit** for mixed speech and treat 4-bit as a smallest-footprint fallback.
Try 1.7B if you have more memory and want steadier detail on long sentences.
On `transcribe.cpp`, `worker-gguf.js` bounds the KV cache context (`nCtx`)
from `maxNewTokens` (clamped between 4096 and 16384 tokens instead of 65536) and splits recordings longer
than 60 seconds at silence valleys before joining the chunk transcripts.
**MLX** (0.6B or 1.7B 8-bit) remains available as an optional engine for comparison or long-form recordings.
Qwen restores your profile's saved engine and model choice when available on this host.
When your active model is already downloaded, switching **Inference engine** changes the catalog view
without interrupting dictation; click **Switch** or **Choose for Qwen** on a prepared model
under the target engine to warm it and take over.
With no saved choice, it can also reuse an existing original MLX 1.7B 8-bit model.

MLX also offers **FormalASR 0.6B BF16** (1.58 GB), an experimental Chinese-only recognizer.
The model itself may rephrase speech into written Chinese.
Choose standard Qwen3-ASR to stay close to the original wording.

Windows and Linux support x64 (x86-64-v2 or newer) and ARM64.
Windows `transcribe.cpp` prebuilds require Microsoft Visual C++ 2015–2022 Redistributable 14.40
or newer (an older runtime causes `0xC0000005`; upgrade the redistributable or switch to ONNX).
Linux needs glibc 2.27+. The optional Python backends also need Windows `tar.exe` or Linux `/usr/bin/tar`.

## Setup status and switching

- The panel shows the active catalog's backend and runtime status above the models.
  The default `transcribe.cpp` worker runs in an isolated Node subprocess
  and retries CPU automatically if GPU warmup fails.
  If it reports missing native libraries, reinstall with optional dependencies enabled or switch engines.
  For Python backends, click **Prepare** to check or install missing dependencies.
  If you set `pythonPath`, check that interpreter and its inference library.
  Qwen leaves your environment untouched.
- Cancelling a download keeps completed files for a retry.
  Click **Refresh** if progress stops updating.
  Downloading another model or browsing the other engine leaves the current transcription running.
- At most one worker process stays warm across all engines.
  When a `standby` active model is prepared at recording start, it transitions `standby -> waking -> ready`
  without dropping out of the recordable state, hiding wakeup behind speaking time.
  Under **Idle unload**, choose **1m**, **5m** (default), **15m** or **Keep** (`idleTimeoutMs: 0`) to control
  when an idle worker unloads and frees memory; custom values from configuration are shown directly.
  The choice is saved in the current profile and overrides `config.idleTimeoutMs`.
  Switching models or engines waits for the current transcription and saves the new choice only
  after a successful warmup.
  Returning to the plugin page or passing the idle timeout refreshes status once without continuous polling.
- **Recognition hotwords** under the model list accepts up to 32 terms (up to 64 characters each),
  deduplicated case-insensitively while preserving first-seen casing and order.
  Paste a list into **Add proper noun** or **All hotwords**.
  You can mix line breaks, commas and semicolons, including full-width punctuation.
  Check the number of new terms after duplicates are excluded, then press Enter or click **Add**.
  If the list exceeds a limit, you can edit the draft in place.
  The main row shows the saved count and a preview.
  Open **All hotwords** to highlight matches, remove individual terms or click **Clear all**.
  **Clear all** shows how many saved hotwords it will remove and asks for confirmation.
  Your draft stays in the input box whether you confirm or cancel.
  Above 16 terms, the count badge switches to warning tone and the modal shows a soft reminder
  that too many terms can dilute per-term bias.
  Hotwords are saved in the current profile and applied on the next recording without restarting a warm worker,
  and saving hotwords or idle unload does not lock model switching buttons.
  Prefer rare English proper nouns (for example `TypeScript, GitHub, DeepSeek, MLX`),
  and leave common homophones or large word lists to text proofreading.

## Local files and disabling Qwen

Installations using the same DSH home share model files in `$DSH_HOME/speech-to-text/qwen3-asr/models/<model-id>`.
The model panel shows a symbolic path for downloaded files.
Each backend uses its own model IDs.
Python, tools and virtual environments stay under `.mlx-runtime/` for MLX or `.onnx-runtime/` for CPU inference.
After changing installations, **Prepare** may still need to install the local runtime.

The plugin checks file sizes and SHA-256 hashes against a pinned version before reusing shared models.
Verified models from earlier flat `$DSH_HOME/speech-to-text/qwen3-asr/models/<model-id>` folders are reused
in place and can be deleted from the panel once not in use, whereas copies inside `runtimeDirectory`
and external `modelDirectory` overrides remain read-only.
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
| `backend` | `gguf` (or `onnx` on Windows ARM64) | Optional default backend (`gguf`, `mlx` or `onnx`) when no profile preference is saved |
| `cpuOnly` | `false` | Set to `true` on Apple Silicon to disable GPU acceleration (`gguf` runs on CPU, Python uses `onnx`) |
| `idleTimeoutMs` | `300000` | Default milliseconds before unloading an idle worker (`0` keeps it warm; overridden once saved in the profile via the panel or `action: 'idle'`) |
| `maxNewTokens` | `2048` | Maximum output tokens per recording (also bounds `transcribe.cpp` `nCtx` between 4096 and 16384) |
| `hotwords` | empty | Optional default comma-separated hints (overridden once saved in the profile; prefer English proper nouns) |

Managed Python uses `venv/bin/python` for MLX, `venv-onnx/bin/python` for CPU on Unix
and `venv-onnx/Scripts/python.exe` on Windows.
The DSH bundle supplies `dataRoot` even when the Host process has no `DSH_HOME` environment variable.
Direct callers without `dataRoot` use `DSH_HOME` when available.
An explicit standalone `runtimeDirectory` without `dataRoot` keeps the original `model` (MLX 1.7B 8-bit)
and `models/<model-id>` layout.
DSH saves the model choice in the current profile.
Qwen3-ASR accepts `auto`, `zh`, `en`, `yue`, `ja` and `ko`.
FormalASR uses Chinese for both `auto` and `zh`.

The `qwen3_asr_models` tool lists local models, runtime status, recognition hotwords,
idle timeout and download progress.
The tool needs full access to prepare a model, cancel a download, select a model, switch engines,
update hotwords, set `idleTimeoutMs` (`action: 'idle'`) or enable Qwen for voice input.
Deletion is available only on the plugin page.

## Checks

In a source checkout, run `pnpm install --frozen-lockfile` and `npm run build` before linking the plugin in DSH.
`npm test` builds the browser module and runs the tests, including an isolated `transcribe-cpp` backend probe
when the platform package is installed.
`npm run check` also checks that the browser build is current.
Use `npm pack --dry-run --json` to inspect the package.

Set `QWEN3_GGUF_FRESH_SETUP=1` and run `node --test test/gguf-live.test.mjs` for a clean `transcribe.cpp` setup test.
It downloads `Qwen3-ASR-0.6B-Q8_0.gguf` and the pinned Cantonese clip into a temporary directory,
transcribes via the isolated worker and removes the directory.

Set `QWEN3_ONNX_FRESH_SETUP=1` and run `node --test test/onnx-live.test.mjs` for a clean CPU setup test.
It downloads Python, dependencies, the 0.6B model and a pinned Cantonese clip into a temporary directory.
See the [CPU checks](docs/CPU-VERIFICATION.md) for the host matrix and the long-recording test.

To execute the GPU integration test, set `QWEN3_MLX_FIXTURES` to the absolute path
of the experiment's fixture directory containing the 2.19 s `brief.wav` and 104.84 s `long.wav`,
then run `npm test` with the model and environment installed.
Set `QWEN3_MLX_FRESH_SETUP` to the absolute path of `brief.wav` to also test the full fresh Prepare flow.
This test downloads the model and runtime again into a temporary directory and removes it after the run.
See the [integration notes](docs/MLX-VERIFICATION.md) for the five-model and DSH controller fixtures.
