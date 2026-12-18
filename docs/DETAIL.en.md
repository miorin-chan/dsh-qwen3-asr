# Voice input (Qwen3-ASR)

Record as usual in DSH. When you stop, Qwen transcribes the full recording on the Apple Silicon Mac running DSH.

**All four standard Qwen3-ASR models support Chinese and English in the same recording.** Both 0.6B and 1.7B come
in 4-bit and 8-bit versions.

- We recommend **0.6B 8-bit** for its balance of transcription speed, accuracy and memory use.
- **FormalASR** is an experimental model that may rephrase spoken Chinese into written Chinese.

Enable the built-in **Voice input** and this plugin.
Choose a model and click **Use for voice input**.
If you already use Qwen, click **Switch** to change models.
The plugin reuses your existing 1.7B 8-bit download.
Downloading alone leaves your voice engine unchanged.

Disabling this plugin stops Qwen and keeps your downloaded models.
