# AGENTS.local

本文件补充 [AGENTS.md](AGENTS.md)。

- 使用说明维护在 [README.md](README.md) 和 [README.zh.md](README.zh.md)，产品设计入口是 [DESIGN.md](DESIGN.md)。
  实现资料由 [docs/README.md](docs/README.md) 索引。
- JavaScript Host 入口为 [index.js](index.js)，MLX 推理在常驻 Python 子进程 [worker.py](worker.py) 内运行。
  [panel.js](panel.js) 与 [draft.js](draft.js) 经 `npm run build` 打包为 `client.js`，仅发布包包含该产物。
  [cleanup.js](cleanup.js) 由两端复用。
  后续 TypeScript 迁移独立进行。
- 包名、插件行 ID 和 provider ID 影响已安装链接或语音选择。
  改显示名称时只更新 `locale/` 的元数据。
- 界面默认沿用 DSH 原生样式和交互。模型面板参照原生「语音输入」，优先复用宿主控件、图标和主题变量。
  只有能通过少量适配跨宿主复用的通用组件，才可以在内部保留自己的设计。
  DSH 入口和设置仍遵循原生约定。在深浅主题和窄屏下检查两侧留白、控件对齐、键盘焦点和模型准备状态的反馈。
- 模型、机器专用设置和本地依赖不进 Git。
  提交前运行 README 中的检查，Markdown 使用 `docs/scripts/reflow`。
