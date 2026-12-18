# Voice input (Qwen3-ASR)

[中文](README.zh.md) · [Design](DESIGN.md)

Use the DSH recorder to transcribe speech locally on an Apple Silicon Mac.
When you stop recording, Qwen receives the complete WAV and returns one final transcript.
MLX Audio runs on the Mac hosting DSH. Qwen sends no audio to a cloud service.
DSH defaults to 120 seconds and 4 MiB per recording.

If upgrading from the combined version, find automatic cleanup, glossary settings
and draft previews in the separate **Dictation refine** plugin.
Voice input works independently.

## Setup

1. In **Plugins**, enable the built-in **Voice input** and **Voice input (Qwen3-ASR)**.
   Open the Qwen plugin page.
2. Under **Local speech models**, click **Download** next to a model.
   If the files are already on disk but the model shows **Setup needed**, click **Prepare**.
   First-time setup installs a shared Python and MLX environment and downloads the model.
   It needs access to GitHub, PyPI and Hugging Face.
   Cancelling a download keeps completed files for a retry.
   Downloading alone leaves the current engine unchanged.
3. To start using Qwen, click **Use for voice input** next to the selected model.
   To select a different model first, click **Choose for Qwen**.
   If you already use Qwen, click **Switch** to change models.
4. When the model shows **In use for voice input**, click the **Dictate** microphone in the composer.
   Click **Stop and transcribe** when you finish speaking.

## Choosing a model

All four standard Qwen3-ASR models support Chinese and English in the same recording.
Both 0.6B and 1.7B come in 4-bit and 8-bit versions.
Choose a standard model if you want to stay close to the original wording.

| Model | Model files | Notes |
| --- | --- | --- |
| Qwen3-ASR 0.6B 8-bit | 1.01 GB | Recommended default for new installations. Balances transcription speed, accuracy and memory use |
| Qwen3-ASR 0.6B 4-bit | 712.8 MB | Smallest option |
| Qwen3-ASR 1.7B 8-bit | 2.47 GB | Original model, reused in place when present |
| Qwen3-ASR 1.7B 4-bit | 1.61 GB | Smaller 1.7B download |
| FormalASR 0.6B BF16 | 1.58 GB | Experimental model that may rephrase spoken Chinese into written Chinese |

File sizes exclude the shared runtime.

DSH lists a single Qwen engine. Its **Download and prepare** button
in the built-in **Voice input** settings uses the model selected on the Qwen plugin page.
The plugin keeps one Python worker warm across recordings.
After a restart, the first recording loads the model.
Switching waits for the current transcription to finish and saves the new choice only after a successful warmup.

## Local files and disabling Qwen

By default, managed tools, models and Python live under `.mlx-runtime/`, outside Git and the npm package.
The plugin checks the size and SHA-256 hash of each new model file against a pinned version.
Before deleting a model in use, switch models or choose another recognition service.
Confirm the model name and disk usage on the plugin page.
The plugin verifies the files again before deletion and leaves external model folders, unrelated files,
old ONNX caches and the system Python installation alone.

Disabling **Voice input (Qwen3-ASR)** stops the worker and removes the Qwen engine and model controls.
Downloaded files stay on disk. You can still choose SenseVoice or cloud recognition in **Voice input**.

## Configuration

| Configuration | Default | Purpose |
| --- | --- | --- |
| `runtimeDirectory` | `.mlx-runtime` in the plugin directory | Absolute path for plugin-managed files |
| `pythonPath` | `venv/bin/python` under `runtimeDirectory` | Absolute path to an externally managed MLX Python environment. The plugin never installs into a configured override |
| `modelDirectory` | `model` under `runtimeDirectory` | Override for the original 1.7B 8-bit model. External folders cannot be deleted |
| `maxNewTokens` | `2048` | Maximum output tokens per recording |
| `hotwords` | empty | Comma-separated prompt hints. Experimental and may leak into the transcript |

Other models live in `models/<model-id>` under `runtimeDirectory`.
DSH saves the model choice in the current profile.
Qwen3-ASR accepts `auto`, `zh`, `en`, `yue`, `ja` and `ko`.
FormalASR uses Chinese for both `auto` and `zh`.

The `qwen3_asr_models` tool lists local models and download progress.
The tool needs full access to prepare a model, cancel a download, select a model or enable Qwen for voice input.
Deletion is available only on the plugin page.

## Checks

In a source checkout, run `pnpm install --frozen-lockfile` and `npm run build` before linking the plugin in DSH.
`npm test` builds the browser module and runs the tests.
`npm run check` also checks that the browser build is current.
Use `npm pack --dry-run --json` to inspect the package.

To execute the GPU integration test, set `QWEN3_MLX_FIXTURES` to the absolute path
of the experiment's fixture directory containing the 2.19 s `brief.wav` and 104.84 s `long.wav`,
then run `npm test` with the model and environment installed.
Set `QWEN3_MLX_FRESH_SETUP` to the absolute path of `brief.wav` to also test the full fresh Prepare flow.
This test downloads the model and runtime again into a temporary directory and removes it after the run.
See the [integration notes](docs/MLX-VERIFICATION.md) for the five-model and DSH controller fixtures.
