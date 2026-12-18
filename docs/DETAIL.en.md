# Voice input (Qwen3-ASR)

Record as usual in DSH. Qwen transcribes the full recording locally on Apple Silicon when you stop.

**All four standard Qwen3-ASR models support Chinese and English in the same recording.** Both 0.6B and 1.7B come
in 4-bit and 8-bit versions.

- We recommend **0.6B 8-bit** for its balance of transcription speed, accuracy and memory use.
- **FormalASR** is an experimental model that may rephrase spoken Chinese into written Chinese.

The plugin reuses your existing 1.7B 8-bit download.
Choose a model and click **Use for voice input**.
Downloading alone leaves your voice engine unchanged.

Use **Glossary → Manage** to update the base glossary and set global spellings or workspace exceptions.
Use **Review dictation** to select individual suggestions.
Undo the change before editing again.
Automatic cleanup is off by default.
