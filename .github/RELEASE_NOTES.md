## Anas v5.2.33

### 中文

- 设置页的新建入口统一为列表工具栏中的“+”按钮；模型设置新增刷新按钮，重新读取配置并保留当前选择，未保存成功的修改不会被覆盖。
- Skills 新增创建功能，通过编辑 `SKILL.md` 保存有效技能；技能、工具、子 Agent 和专家的新建与导入使用当前选中的用户或外部总目录，选中包内文件时使用所属总目录，全部、内置及不可用来源禁用这些操作。
- MCP 服务数、工具数和检查时间紧随标题显示，并与标题底部对齐。
- 修复外部专家、子 Agent 目录重定向后的写入和事务恢复问题，增加新建前的目录容量检查。
- 恢复共享文件编辑器的查找、折叠、JSON 括号与引号补全、缩进和注释操作；查找栏打开时按 Esc 优先关闭查找，保留编辑弹窗。

### English

- Standardized creation controls as + buttons in settings list toolbars. Model settings now has a refresh button that reloads configuration, preserves the current selection, and protects edits that failed to save.
- Added Skill creation through a validated `SKILL.md` editor. Skills, tools, subagents, and experts are created or imported into the selected user or external root; selecting a package file uses its owning root. These actions are disabled for All, built-in, and unavailable sources.
- MCP service/tool counts and check time now appear beside the title with aligned text baselines.
- Fixed writes and transaction recovery when external expert or subagent directories are redirected, and added directory capacity checks before creation.
- Restored shared editor search, folding, JSON bracket/quote completion, indentation, and comment commands. Escape closes an open search widget before dismissing the file editor.
