# AGENTS.local

本文件补充 [AGENTS.md](AGENTS.md)。

- 使用说明维护在 [README.md](README.md) 和 [README.zh.md](README.zh.md)，产品设计入口是 [DESIGN.md](DESIGN.md)。
  实现资料由 [docs/README.md](docs/README.md) 索引。
- JavaScript Host 入口为 [index.js](index.js)，MLX 推理在常驻 Python 子进程 [worker.py](worker.py) 内运行。
  本仓库没有构建产物。后续 TypeScript 迁移独立进行。
- 包名、插件行 ID 和 provider ID 影响已安装链接或语音选择。
  改显示名称时只更新 `locale/` 的元数据。
- 模型、机器专用设置和本地依赖不进 Git。
  提交前运行 README 中的检查，Markdown 使用 `docs/scripts/reflow`。
