# st-remote

> 发布说明使用 st-remote；实现仍放在 `st-remote-poc/`，保留已安装插件的 ID 和路径。

## 当前阶段

- 状态：0.1.18 预览版（2026-12-16）
- 入口：`README.md` → 安装、用法、诊断和兼容范围；设计档案位于 `docs/`
- 下一步：按 `docs/mobile-remote-poc.md` 收集真实双端结果，再决定正式实现范围

## 约束

- 不改 SillyTavern 核心，不改柏宝绘及其他现有插件。
- 对外发布前执行 `~/.dsh/scripts/publish-leak-check.sh --strict`。
