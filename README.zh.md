# 语音输入（Qwen3-ASR）

在 Apple Silicon 的 GPU 上使用 MLX Audio 运行 Qwen3-ASR 1.7B（8-bit）。
沿用 DSH 现有录音界面，录完后整段转写，不上传音频，不提供实时字幕。

启用 DSH 原生「语音输入」并安装本插件。
到「插件 → 语音输入」选择 `Qwen3-ASR 1.7B (MLX, 8-bit)`，点击「下载并准备」。
插件会安装自己的 Python 和 MLX 环境、下载约 2.47 GB 的模型。
无需终端、Homebrew 或预装 Python。首次准备需要访问 GitHub、PyPI 和 Hugging Face，已有可用环境和模型会复用。
运行环境保存在 `.mlx-runtime/`，不修改系统 Python，也不读取或删除旧 ONNX 缓存。
独立进程在准备阶段加载模型并预热一次，随后保持常驻。

配置和测试命令见 [English README](README.md)，产品边界见 [设计](DESIGN.md)。
