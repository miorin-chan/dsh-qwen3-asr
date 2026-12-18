# Voice input (Qwen3-ASR)

[中文](README.zh.md) · [Design](DESIGN.md)

Use the DSH recorder with one local voice engine on Apple Silicon.
The plugin receives a complete WAV when recording stops and returns the final text once.
It runs MLX Audio locally and keeps one warmed Python worker across recordings.
DSH defaults to 120 seconds and 4 MiB per recording.

## Setup

Enable the built-in **Voice input** and **Voice input (Qwen3-ASR)** bundles in **Plugins**.
Open the Qwen plugin page, download a model, choose it and click **Use for voice input**.
Once Qwen is your voice engine, use **Switch** to change the model.
The built-in **Download and prepare** action prepares the current Qwen model.
First-time setup installs a shared Python and MLX environment using GitHub, PyPI and Hugging Face.
Cancelling a download keeps completed files for a retry.
Downloading leaves the current engine unchanged.

All four standard Qwen3-ASR models support Chinese and English in the same recording.
Both 0.6B and 1.7B come in 4-bit and 8-bit versions.

| Model | Model files | Notes |
| --- | --- | --- |
| Qwen3-ASR 0.6B 8-bit | 1.01 GB | Recommended default for new installations. Balances transcription speed, accuracy and memory use |
| Qwen3-ASR 0.6B 4-bit | 713 MB | Smallest option |
| Qwen3-ASR 1.7B 8-bit | 2.47 GB | Original model, reused in place when present |
| Qwen3-ASR 1.7B 4-bit | 1.61 GB | Smaller 1.7B download |
| FormalASR 0.6B BF16 | 1.58 GB | Experimental model that may rephrase spoken Chinese into written Chinese |

Managed tools, models and Python live under `.mlx-runtime/`, outside Git and the npm package.
The first recording after a restart loads the selected model.
Switch away from the model in use before deleting it.
Deletion requires confirmation and verifies the pinned file hashes.
Unrelated files and old ONNX caches stay in place.
SenseVoice and cloud engines remain available from the built-in settings.

## Chinese dictation

Automatic cleanup is off by default and only affects Qwen transcripts.
It removes clear Chinese hesitations, stray punctuation around them and some repeated openings.
It joins runs of three to five spaced capital letters and common pairs such as `U I` and `A I`.
For example, `检查 D S H 的 A P I` becomes `检查 DSH 的 API`.
Explicit lists such as `三个选项是 A B C` keep their spaces.
Dates and negations are preserved. A standalone acknowledgment such as 嗯 stays in the transcript.
These changes cannot be undone from the draft.
For literal dictation, use a regular Qwen3-ASR model with cleanup off.

**Review dictation** works on eligible single-line drafts while the plugin is enabled,
including cloud or local transcripts and text you type or paste.
The options to remove hesitations and false starts and to join initials are preselected.
You can uncheck either one. Review extra punctuation, homophones and each correction separately before applying them.
A later sentence can correct a unique earlier reference in the same unsent draft, such as changing 周三 to 周五.
The rules cover a limited set of phrases and leave ambiguous corrections for you to edit.
You can review remaining suggestions or undo the latest change until you edit the draft again.
Only the homophone rule for 绘画 and 会话 consults recent context, using up to 240 characters
from each of the last three loaded user prompt previews in this session.
These local rules require no additional model and never submit text.

## Glossary

On the Qwen plugin page, open **Glossary → Manage** and choose **Global** or a workspace by name and path.
Add a preferred spelling such as `GitHub`.
For other changes, add one explicit alias per entry, such as `Deep Seek Harness` for `DeepSeek Harness`.
Each personal layer holds up to 1,000 entries.
For a given input, a workspace rule overrides your profile-wide spelling, which overrides the base glossary.
Disable a match to keep its original text or restore inheritance to remove an override.

**Review dictation** shows the source and lets you choose each occurrence independently.
Only changes to letter case are preselected for terms.
Review aliases before applying them.
Draft edits, session switches or glossary changes invalidate an old preview.
You can undo the latest application.
Matching runs in the composer and sends no glossary entries to the recognizer.

The [offline dictionaries](THIRD-PARTY-NOTICES.md) include CasePolice, LobeHub, asr-polish and Rime Wanxiang.
Mixed terms keep the original spacing, so `ip地址` becomes `IP地址` and `ip 地址` becomes `IP 地址`.
Select each transcription alias such as `C 加加 → C++` individually.
The base glossary is on by default. In Global, turn it off or use **Check and update** to query npm,
PyPI and GitHub and fetch public release data from GitHub.
The update sends no recording, draft, workspace or personal terms.
Failed updates keep the previous version. Personal entries and exceptions survive updates.
The `qwen3_asr_glossary` tool requires full access for all operations.

## Configuration

| Configuration | Default | Purpose |
| --- | --- | --- |
| `runtimeDirectory` | `.mlx-runtime` in the plugin directory | Absolute path for plugin-managed files |
| `pythonPath` | `venv/bin/python` under `runtimeDirectory` | Absolute path to an externally managed MLX Python environment. The plugin never installs into a configured override |
| `modelDirectory` | `model` under `runtimeDirectory` | Override for the original 1.7B 8-bit model. External folders cannot be deleted |
| `maxNewTokens` | `2048` | Maximum output tokens per recording |
| `hotwords` | empty | Comma-separated prompt hints. Experimental and may leak into the transcript |

Other models live in `models/<model-id>` under `runtimeDirectory`.
Model choice and automatic cleanup are profile-local.
Qwen3-ASR accepts `auto`, `zh`, `en`, `yue`, `ja` and `ko`.
FormalASR uses Chinese for both `auto` and `zh`. The `qwen3_asr_models` tool lists downloads.
Changing settings or preparing models with the tool requires full access.
Deletion is available only on the plugin page.

## Checks

In a source checkout, run `pnpm install --frozen-lockfile` and `npm run build` before linking the plugin in DSH.
`npm test` builds the browser module and runs the tests.
`npm run check` also checks that the browser build is current.
Use `npm pack --dry-run --json` to inspect the package.
To test isolated workspaces, persistence and owner access, run `test/glossary-host.test.mjs` in the DSH Node runtime
with `DSH_INSTALL_DIR` pointing to the DSH installation and `QWEN3_GLOSSARY_DESKTOP=1`.
To execute the GPU integration test, set `QWEN3_MLX_FIXTURES` to the absolute path
of the experiment's fixture directory containing the 2.19 s `brief.wav` and 104.84 s `long.wav`,
then run `npm test` with the model and environment installed.
Set `QWEN3_MLX_FRESH_SETUP` to the absolute path of `brief.wav` to also test the full fresh Prepare flow.
This test downloads the model and runtime again into a temporary directory and removes it after the run.
See the [integration notes](docs/MLX-VERIFICATION.md) for the five-model and DSH controller fixtures.
