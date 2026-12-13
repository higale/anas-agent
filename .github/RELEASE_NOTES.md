## Anas v6.0.11

### 中文

- 修复新建自定义子 Agent 时 MCP 能力分组默认显示为“定制”的问题，现与专家、自定义工具、插件、子 Agent、技能等其余分组一致默认关闭；切换为“定制”后仍默认不勾选任何服务。
- 补齐内置用量解析的类型定义并收紧核心运行时的类型检查，不改变现有配置和数据格式。

### English

- Fix newly created custom subagents defaulting the MCP capability group to Custom instead of Off; MCP now starts Off like the other capability groups and keeps all servers unchecked when switched to Custom.
- Tighten core runtime type checks and complete built-in usage parser types without changing configuration or data formats.
