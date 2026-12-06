# 常规
- 说中文, 标点用半角英文标点. 代码注释用英文.
- 尽量复用已有组件. 每个项目只保留根目录的 AGENTS.md 作为 Markdown 文件.

# Windows
- 禁用 pwsh 和 powershell.
- 使用 coreutils 命令时加 coreutils 前缀, 仅用 cat cp head ln ls mkdir mv rm tail touch yes.
- Python 通过 uv 运行, 不依赖 PATH 里的 python. 用 uv 管理依赖.

# Rust
- 用 a.rs 和 a/ 组织模块. 依赖版本只写主版本号.
- 到 $CARGO_HOME 查 crate 源码. 完成后运行 clippy.

# Git
- 提交信息用英文 Conventional Commits 格式, 每行最多 72 个字符.
