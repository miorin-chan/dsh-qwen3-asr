# CPU 跨平台验证

## 2026-12-18 · 平台覆盖

按运行 DSH 的进程架构选择安装包。
[平台测试](../test/platform.test.mjs)逐一检查六种组合的模型列表、工具参数、Python 路径和安装包摘要校验。
未支持的架构、musl 和 glibc 2.27 以下的主机不注册语音引擎。

### GitHub Actions 原生主机

[首轮检查](https://github.com/miorin-chan/dsh-qwen3-asr/actions/runs/50388964470)中，
两种 Windows 主机完成转写后，清理临时目录时仍有进程占用 `python.exe`。
现在空闲进程读到输入结束后正常退出。
[修复后复测](https://github.com/miorin-chan/dsh-qwen3-asr/actions/runs/50389712144)基于 `d751fc2`，
五个平台分别通过 28 项离线检查和一项从空目录安装、转写、退出及清理测试。

| 主机 | 进程架构 | 0.6B Q8 推理耗时 |
| --- | --- | ---: |
| Windows | x64 | 7.91 秒 |
| Windows 11 | ARM64 | 6.11 秒 |
| Ubuntu 24.04 | x64 | 8.26 秒 |
| Ubuntu 24.04 | ARM64 | 4.66 秒 |
| macOS 15 | Intel x64 | 21.40 秒 |

每次转写使用同一段 16.45 秒的粤语录音，检查结果中是否包含「香港」和「多謝」或「多谢」。
表中为预热后的单次推理耗时，不含下载和安装。
1.7B、长录音和 MLX 的验证范围见下文。

### 本机与虚拟机

| 环境 | 已验证的范围 |
| --- | --- |
| macOS ARM64，Apple M5 Pro | 强制 CPU 模式，空目录自动安装、粤语短片、两款模型切换、中英长录音、进程恢复及 DSH 原生语音控制器。默认 MLX 路径另测五款模型 |
| macOS x64，Rosetta | x64 Node 24.15.0 自动安装运行库和 0.6B 模型，粤语样本通过 |
| Debian 13 ARM64、x64 | 两台断网 QEMU 虚拟机，glibc 2.41。各通过 26 项离线测试，0.6B 预热并识别出「今天下午三点开会」。预先放入安装包和权重，未在虚拟机内联网下载 |

在 DSH Desktop `0.3.0-rc.4` 的 Node 运行时串行执行全部 38 项测试，均通过。
在一次性 Cordis 上下文中，MLX 和 ONNX 均通过原生语音控制器转写、切换模型、重载恢复选择、访客拒绝和停用卸载测试。
浏览器另用模拟模型列表和打包后的面板检查了窄屏下的明暗配色、文字换行和不支持的平台提示。
模拟切换请求断线后，面板只读回主机选择，未重复提交。
切换已生效时显示新选择，未生效时提示核对。
未在用户的活动桌面切换版本或采集麦克风。

## 模型与长录音

两份 Q8 快照均从固定版本下载，文件名、字节数和 SHA-256 见[模型清单](../models.js)。
表中是 Apple M5 Pro 启用 `cpuOnly`、4 个 CPU 线程、已预热后的单次测量。
其他机器的耗时取决于处理器和系统负载。

| 模型 | 文件大小 | 2.19 秒普通话 | 104.84 秒中英混说 |
| --- | ---: | ---: | ---: |
| [0.6B Q8](https://huggingface.co/mccma/sherpa-onnx-qwen3-asr-0.6B-q8-2026-12-11/tree/b1f0cd6f992d8ab43abac98980b0dcee7992e9a1) | 929,490,471 B | 0.26 秒 | 17.24 秒 |
| [1.7B Q8](https://huggingface.co/mccma/sherpa-onnx-qwen3-asr-1.7B-q8-2026-12-10/tree/f3a7b44c355ddfa4c2ecdd571e16a2bd7c127b24) | 2,307,646,482 B | 0.37 秒 | 27.42 秒 |

旧实验中的短缓存会截断长录音。
[推理进程](../worker.py)将音频、提示和输出共用的 `max_total_len` 设为 4096，默认最多生成 2048 个文本 token。
两款模型均保留两段英文和末句「星河档案已经完整读完」。
这项测试用于发现截断和进程复用问题，不能推算个人口述的识别准确率。

## 复测

[自动安装](../runtime.js)使用 [uv 0.13.9](https://github.com/astral-sh/uv/releases/tag/0.13.9) 管理 Python 3.12，
本次使用 3.12.16。
依赖固定为 [sherpa-onnx 2.0.4](https://pypi.org/project/sherpa-onnx/2.0.4/)、
[sherpa-onnx-core 2.0.4](https://pypi.org/project/sherpa-onnx-core/2.0.4/) 和
[NumPy 2.5.5](https://pypi.org/project/numpy/2.5.5/)。

在源码目录执行 `npm test` 可运行离线测试。
以下集成测试按环境变量启用。

- **首次准备**。设 `QWEN3_ONNX_FRESH_SETUP=1`，执行 `node --test test/onnx-live.test.mjs`。
  测试在包含中文和空格的临时目录自动下载依赖与 0.6B 模型，转写经 SHA-256 校验的
  [16.45 秒粤语样本](https://huggingface.co/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/blob/68818b2313fe77bd06f6a7c5068ff3ef59d02b8a/test_wavs/cantonese.wav)，
  然后释放进程并删除临时目录。
  [手动工作流](../.github/workflows/cpu.yml)可在五种 CPU 目标主机上运行同一检查。
- **已下载模型**。将 `QWEN3_ONNX_FIXTURES` 指向含 `brief.wav`、`long.wav` 和 `runtime/` 的样本目录，再运行同一条命令。
  使用上表两段合成录音。`runtime/` 是设置 `runtimeDirectory` 后准备好两款模型的目录，包含 `venv-onnx` 和 `models/`。
  测试还检查切换后只有一个进程、停止后可以唤醒。
- **原生语音服务**。
  将 `QWEN3_DSH_ONNX_FIXTURES` 指向同一目录，并在 `canonical/brief.wav` 提供标准 44 字节头的 16 kHz 单声道 PCM16 短句。
  设置 `DSH_INSTALL_DIR` 后用 DSH 的 Node 运行时执行 `--test test/dsh-live.test.mjs`。
  MLX 的对应变量和样本要求见 [MLX 实机验证](MLX-VERIFICATION.md)。
