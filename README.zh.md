# 语音输入（Qwen3-ASR）

在 Apple Silicon 的 GPU 上使用 MLX Audio 运行 Qwen3-ASR 1.7B（8-bit）。
沿用 DSH 现有录音界面，录完后整段转写，不上传音频，不提供实时字幕。

在本目录运行 `npm run setup:mlx`（需要 `uv` 和 Python 3.12），启用 DSH 原生「语音输入」后链接本目录。
在「插件 → 语音输入」（也可从麦克风的设置按钮进入）选择 `Qwen3-ASR 1.7B (MLX, 8-bit)`，首次需要准备约 2.47 GB 的模型。
原先已选择千问的设置会保留。模型和 Python 环境放在 `.mlx-runtime/`，旧 ONNX 缓存不读取、不删除。
独立进程在准备阶段加载模型并预热一次，随后保持常驻。

配置和测试命令见 [English README](README.md)，产品边界见 [设计](DESIGN.md)。
