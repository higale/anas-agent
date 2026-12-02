## Anas v5.2.37

### 中文

- 简化插件提供给模型的上下文：技能进入统一技能目录，工具使用工具区的实际注册名称，附加提示词仅加入原文。
- 移除技能目录、技能快捷调用和附加提示词中的工具 ID 映射，以及插件包装标签与资源 ID 标题；保留启停、依赖检查和主／子 Agent 的作用范围。
- 配置与工具注册名称不变。自定义技能或提示词如需指定工具，请使用工具区的实际名称；宿主不转换正文中的旧引用。

### English

- Simplified plugin context for models: skills join the shared skill catalog, tools use their registered names in tool declarations, and additional instructions contribute only their original text.
- Removed tool ID mappings from skill catalogs, skill shortcuts, and additional instructions, along with generated plugin wrappers and resource ID headings. Enablement, dependency checks, and main/subagent scope remain unchanged.
- Configuration and registered tool names are unchanged. Custom skills or instructions that name a tool should use its actual registered name; the host does not convert old references in authored text.
