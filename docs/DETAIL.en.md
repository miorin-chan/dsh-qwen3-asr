# Voice input (Qwen3-ASR)

When you stop recording, Qwen transcribes the entire clip on the DSH host without uploading audio.
All standard Qwen3-ASR models support Chinese and English in the same recording.

- **Apple Silicon Macs** offer five MLX models.
  Both 0.6B and 1.7B come in 4-bit and 8-bit versions.
  The default is **0.6B 8-bit**. Qwen reuses existing 1.7B 8-bit downloads.
  The experimental **FormalASR** model may rephrase spoken Chinese as written Chinese.
- On **Intel Macs**, **Windows** (x64 or ARM64) and **Linux** (x64 or ARM64, glibc 2.27+), Qwen runs on the local CPU.
  Choose either ONNX Q8 model, **0.6B** (default) or 1.7B.

Enable the built-in **Voice input** and this plugin.
Download and select a model, then click **Use for voice input**.
If Qwen is already active, click **Switch** to change models.

Downloading alone leaves your voice engine unchanged.
Disabling the plugin stops Qwen and keeps your downloaded models.
