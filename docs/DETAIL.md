# 语音输入（Qwen3-ASR）

在 Apple Silicon 上用 MLX Audio 本地转写录音。
沿用 DSH 原有的「录完再转写」界面，不上传音频。

在插件目录运行 `npm run setup:mlx`，然后到 **插件 → 语音输入** 选择 `Qwen3-ASR 1.7B (MLX, 8-bit)`。
首次需准备约 2.47 GB 的模型。独立进程在可用前完成一次预热，之后保持常驻。

单次录音仍受 DSH 的 120 秒和 4 MiB 限制。
没有实时字幕。
