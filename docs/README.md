# 文档

- [中文说明](../README.zh.md)和 [English guide](../README.md)介绍如何启用千问、选择模型和管理本地文件。
- [产品设计](../DESIGN.md)记录使用场景和验收标准。
- 插件管理器详情短文（八种语言）：
  [中文](DETAIL.md) · [English](DETAIL.en.md) · [Deutsch](DETAIL.de.md) · [Español](DETAIL.es.md) ·
  [Français](DETAIL.fr.md) · [日本語](DETAIL.ja.md) · [Português](DETAIL.pt.md) · [Русский](DETAIL.ru.md)。
- [MLX 实机验证](MLX-VERIFICATION.md)记录五款模型的下载、切换、单引擎转写和权重校验。
- [CPU 跨平台验证](CPU-VERIFICATION.md)记录运行环境、两款 ONNX 模型和长录音的复测方式。
- [第三方资源](../THIRD-PARTY-NOTICES.md)记录控件和图标的来源及许可。

## 原生语音接口

千问通过 `ctx.speechToText.register` 注册一个 `host-local` 引擎。
`qwen3-asr-1.7b` 是 DSH 已保存的引擎标识。实际模型、支持的语言和准备状态以原生服务快照为准。
输入框沿用 DSH 语音通道，不需要探测千问或调用模型管理接口来转写。

Host 调用方将整段 WAV 交给 `ctx.speechToText.resolve({ audio })`，
再将得到的 `spec` 和取消信号传给 `ctx.speechToText.transcribe(spec, signal)`。
成功结果仅含 `text`、`audioSeconds`、`inferenceSeconds`。
音频只交给所选引擎，出错或取消时不转发到其他服务。

模型选择存在当前配置档的 `qwen3_asr` 版本 1，表 `choices` 中键 `voice` 的 `model` 字段。
切换只更新该字段，保留已有记录的其他内容。
文件清单来自磁盘。
