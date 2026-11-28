# Voice input (Qwen3-ASR)

[中文](README.zh.md) · [Design](DESIGN.md)

Runs Qwen3-ASR 1.7B (8-bit) on the Apple Silicon GPU through MLX Audio.
The existing DSH recorder is unchanged.
A separate Python process loads the model and runs one synthetic warmup before reporting ready.
It stays resident across recordings.

## Setup

On an Apple Silicon Mac with `uv` and Python 3.12 available, run `npm run setup:mlx` from the linked plugin directory.
Enable DSH's built-in **Voice input** bundle, link this checkout, and restart DSH if requested.
In **Plugins → Voice input** (or the microphone setup button), select `Qwen3-ASR 1.7B (MLX, 8-bit)`
and prepare the model (about 2.47 GB).
If it was already selected before the migration, the saved provider ID still works.

The linked checkout keeps the model and Python environment in `.mlx-runtime/`, outside Git and the npm package.
The previous ONNX cache is not read or removed.
The worker uses the local MLX snapshot and disables remote model lookups.

| Configuration | Default | Purpose |
| --- | --- | --- |
| `pythonPath` | `.mlx-runtime/venv/bin/python` in the plugin directory | Absolute path to a Python environment with the pinned MLX dependencies |
| `modelDirectory` | `.mlx-runtime/model` in the plugin directory | Absolute path to the pinned MLX model files |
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
