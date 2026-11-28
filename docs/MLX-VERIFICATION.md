# MLX 实机验证

2026-11-28，Apple M5 Pro，macOS 27.2.1，DSH Desktop `0.2.2-rc.5`。
MLX Audio `0.6.8`、MLX `0.32.5`，模型 revision `a8379a2e2f9e313c9292cdf1af4055ab56d50d55`。
权重的 SHA-256 与上游 LFS 对象 `bf304b009cc7eca79283056f787b44c952d24ac22cec787b39732bba3c23c13c` 一致。

同一 provider 从 `checking` 进入 `loading`，用本地生成的一秒静音跑一次推理后才报告 `ready`。
实际 GPU 集成测试的启动及预热约 2.6–4.0 秒，后续调用验证同一个 Python PID 持续接收请求。
显式停止进程后，provider 回到 `standby`，下一次转写会新建进程并再次完成预热。

| 通过实际 DSH 语音 controller 和 registry 的样本 | 模型已预热后的推理 | 核对点 |
| --- | --- | --- |
| 首条，2.19 秒 | 0.18 秒 | 今天下午三点开会 |
| 重复，2.19 秒 | 0.14 秒 | 结果一致 |
| 104.84 秒中英 | 3.57 秒 | 保留末句「星河档案已经完整读完」 |

在隔离的 Electron Node 进程中加载了当前安装包的 `SpeechController` 和 `SpeechToText`，
经相同的 canonical WAV/base64 校验和 provider 选择调用，没有启动独立服务器或修改 profile。
另用 [GPU 集成测试](../test/mlx-live.test.mjs)断言指定普通话、两段英文、长音频后的短句以及单进程复用。
以上是合成音频的 Host 链路验证，不等于活动桌面页面已经重载，亦不涵盖麦克风采集或真实口述准确率。
