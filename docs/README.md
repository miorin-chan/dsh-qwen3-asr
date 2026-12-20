# 文档

- [中文说明](../README.zh.md)和 [English guide](../README.md)介绍如何启用千问、选择模型和管理本地文件。
- [产品设计](../DESIGN.md)记录使用场景和验收标准。
- 插件管理器详情短文（八种语言）：
  [中文](DETAIL.md) · [English](DETAIL.en.md) · [Deutsch](DETAIL.de.md) · [Español](DETAIL.es.md) ·
  [Français](DETAIL.fr.md) · [日本語](DETAIL.ja.md) · [Português](DETAIL.pt.md) · [Русский](DETAIL.ru.md)。
- [MLX 实机验证](MLX-VERIFICATION.md)记录五款模型的下载、切换、单引擎转写和权重校验。
- [CPU 跨平台验证](CPU-VERIFICATION.md)记录运行环境、两款 ONNX 模型和长录音的复测方式。
- [第三方资源](../THIRD-PARTY-NOTICES.md)记录控件和图标的来源及许可。

## 可选的转写后处理接口

千问在每次识别开始时调用 `ctx.bail('miorin/speech/transform', signal, advise, retry, refined)`，固定本次处理函数。
函数仍只接收本段转写文字，返回 `string | Promise<string>`。没有监听、处理失败、超时或返回空白时保留原文。
取消识别时终止本次请求。

处理函数可以在返回前调用 `advise(items)`，传入本次修改的 `{ before: string, after: string }[]`。
千问每批只检查前三项，每次最多保留三对差异，每侧最多 80 个 UTF-16 码元。
任一侧可为空，超长或无差异的项会跳过。
只有成功改动文字时，千问才在本次转写结果上附加 `dictationAdvisories` 数组，保留原有文字和计时字段。
提醒不会混入草稿文字。客户端应在对应结果成功插入后读取可选字段，传输层或客户端不支持该扩展时照常使用文字。

用户选择手动润色或自动润色失败时，处理函数可以调用 `retry(ticket)`，然后正常返回未改动的非空转写原文。
此时千问在本次结果上附加 `dictationRetry`，供用户点按按钮润色本次听写。
凭据必须是 64 个小写十六进制字符。
千问只在本次处理期间接收凭据，不写入日志或存储。

规则或模型处理成功时，处理函数可在返回前调用 `refined()`。
只有本次处理期间收到该标记，且处理函数正常返回有改动的非空文字，
千问才将本段原文附在结果的 `dictationOriginal` 字段中，供客户端撤销润色。
该字段可与 `dictationAdvisories` 一同返回。
已标记但文字未变时，只附加 `dictationProcessed: true`，供输入框继续检查本地词条。
原文模式不带标记。千问不缓存原文，也不将其写入日志或存储。

`dictationRetry` 与上述字段互斥。返回原文并提供重试凭据时，优先传递凭据。
处理函数抛出异常、返回无效结果、超过千问等待上限或识别被取消时，均不传递这些字段。
三个回调都可省略，旧版处理函数仍可只返回文字。
