# Voice input (Qwen3-ASR)

[中文](README.zh.md) · [Design](DESIGN.md)

Runs Qwen3-ASR 1.7B (8-bit) on the Apple Silicon GPU through MLX Audio.
The existing DSH recorder is unchanged.
A separate Python process loads the model and runs one synthetic warmup before reporting ready.
It stays resident across recordings.

## Setup

On an Apple Silicon Mac, enable DSH's built-in **Voice input** bundle and install this plugin.
In **Plugins → Voice input** (or the microphone setup button), select `Qwen3-ASR 1.7B (MLX, 8-bit)`
and click **Download and prepare**.
The plugin installs its own Python and MLX dependencies if needed, downloads the model (about 2.47 GB), and warms it up.
No terminal, Homebrew, or preinstalled Python is required.
First-time setup needs access to GitHub, PyPI, and Hugging Face.
Already working environments and downloaded model files are reused.

The plugin keeps its managed tools, model and Python environment in `.mlx-runtime/`, outside Git and the npm package.
The previous ONNX cache is not read or removed.
The worker uses the local MLX snapshot and disables remote model lookups.

| Configuration | Default | Purpose |
| --- | --- | --- |
| `runtimeDirectory` | `.mlx-runtime` in the plugin directory | Absolute path for plugin-managed files |
| `pythonPath` | `venv/bin/python` under `runtimeDirectory` | Absolute path to an externally managed MLX Python environment. The plugin never installs into a configured override |
| `modelDirectory` | `model` under `runtimeDirectory` | Absolute path to the pinned MLX model files |
| `maxNewTokens` | `2048` | Maximum output tokens per recording |
| `hotwords` | empty | Comma-separated prompt hints. Experimental and may leak into the transcript |

DSH supplies the full recording at stop, with a 120 s / 4 MiB limit.
This provider decodes the whole recording in one call and returns final text once.
No live captions or cloud fallback.
`auto`, `zh`, `en`, `yue`, `ja`, and `ko` remain available.

## Checks

Run `npm test` for Host syntax and automated tests, and `npm pack --dry-run --json` to check the package contents.
To execute the GPU integration test, set `QWEN3_MLX_FIXTURES` to the absolute path
of the experiment's fixture directory containing the 2.19 s `brief.wav` and 104.84 s `long.wav`,
then run `npm test` with the model and environment installed.
Set `QWEN3_MLX_FRESH_SETUP` to the absolute path of `brief.wav` to also test the full fresh Prepare flow.
This test downloads the model and runtime again into a temporary directory and removes it after the run.
