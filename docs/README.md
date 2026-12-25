# 文档

- [中文说明](../README.zh.md)和 [English guide](../README.md)介绍如何启用千问、选择模型和管理本地文件。
- [产品设计](../DESIGN.md)记录使用场景和验收标准。
- 插件详情页短文：[中文](DETAIL.zh.md) · [English](DETAIL.md)，其余语言回退到英文。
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

模型选择存在当前配置档的 `qwen3_asr` 版本 1，表 `choices` 中键 `voice` 的 `model` 字段（切换引擎时记录 `backend`，
保存热词时记录 `hotwords` 并覆盖默认 `config.hotwords`，
保存空闲卸载时记录 `idleTimeoutMs` 并覆盖默认 `config.idleTimeoutMs`）。
切换只更新自有字段，保留已有记录的其他内容。
热词按大小写不敏感去重并保留首次输入的大小写与顺序，按次传入工作进程，修改后在下一次转写生效，不重启已预热的推理进程。
空闲时长可通过 `POST /api/qwen3-asr/models` 或工具传 `{ action: 'idle', idleTimeoutMs }`
更新（`0`–`2147483647` 整数 ms，`0` 关闭自动卸载），保存后立即重排或取消当前 `ready` 进程的空闲定时器；
达到时长后停止当前工作进程并回到 `standby` 状态。
对已选 `standby` 模型调用 `ctx.speechToText.prepare` 时走轻量 `standby -> waking -> ready` 预热路径，
不经 `checking`，保持在可录音状态内。
管理面板将热词和空闲卸载的配置文件写入与目录 `pending` / `busy` 解耦，
在页面 `visibilitychange` 回到可见及空闲卸载到期后各刷新一次状态，不持续轮询。
默认引擎为 `transcribe.cpp`（`gguf`，通过独立 Node 子进程 `worker-gguf.js` 与 `wav.js` 加载单文件 GGUF 权重），
按 `maxNewTokens` 将 `nCtx` 限定在 `4096`–`16384` 之间并在音频超过 60 秒时于静音谷切分后合并文本；
并可在受支持主机上切换为 `mlx`（可选用于效果对照或长录音）或 `onnx`。
文件清单来自磁盘。
