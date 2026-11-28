# 语音输入（Qwen3-ASR）

为 DSH 语音输入增加一个本地 Qwen3-ASR 1.7B provider。
模型以 sherpa-onnx 的 ONNX int8 形式运行在独立 worker 进程里，不阻塞 Host；录音仍走 DSH 现有的“录完再转写”流程。

## 首次使用

1. 在 **设置 → 语音输入** 里选择 `Qwen3-ASR 1.7B (INT8)`。
2. 首次选择后按提示下载模型（约 2.4 GB，写入 `~/.dsh/speech-to-text/qwen3-asr`）。
3. 下载完成后开始录音；第一次转写会额外加载约 2 秒模型，之后保持常驻。

## 能力与限制

- 支持中文、英文、粤语、日语、韩语；`auto` 由模型自行判断。
- 单次录音受 DSH 限制：≤120 秒、≤4 MiB。
- 热词通过插件配置的 `hotwords` 传入，逗号分隔。
  当前默认关闭：试验中热词能修正 `DeepSeek Harness`、`Qwen3 ASR 1.7B`、`sherpa-onnx`，但也会被模型当成正文念出来，
  输出不稳定；确认格式前不要默认开启。
- 没有流式中间结果；没有 DSH 原生热词设置界面。
- 目前是试验 bundle，模型来源固定为 Hugging Face 上的 sherpa-onnx 转换版。
