# 语音输入（Qwen3-ASR）

为 DeepSeek Harness 的语音输入增加可选的本地 Qwen3-ASR 1.7B（INT8）转写引擎。
解码在独立 CPU 子进程中运行，保留现有录音与转写界面。

源码安装先运行 `pnpm install --frozen-lockfile`，然后在 DSH 中启用原生「语音输入」插件并链接本目录。
在「设置 → 语音输入」选择 `Qwen3-ASR 1.7B (INT8)`，首次使用前按提示准备约 2.4 GB 的模型。
已缓存模型不会因为仓库迁移而重新下载。

当前仅在 Apple Silicon 的 DSH Desktop 验证。音频在录完后转写，不提供实时字幕。
配置和本地检查见 [English README](README.md)，产品边界见 [设计](DESIGN.md)。
