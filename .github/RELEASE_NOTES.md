## Anas v5.2.31

### 中文

- 新增专家：以独立目录和 `EXPERT.json` 管理能力组合，支持导入、外部目录引用、包内技能和工具，以及独立引用技能、工具总目录。模型通过可编辑 ID 调用 `load_expert` 按需加载，活动记录显示 ID，本轮结束后自动释放。
- 项目与自定义子 Agent 独立选择专家。新任务按子 Agent 自身能力执行，取消项目能力上限，根项目允许启动的子 Agent 名单仍生效；已有任务保留冻结配置。加载专家时保留基础同名技能和工具，专家之间按本轮冻结顺序决定。
- 完善专家自动保存、配置冲突检测、中断事务恢复与手动修复，保留外部修改和包内资源，并补齐操作失败提示；配置读取失败时直接进入恢复页面。
- MCP 工具选择改用 `disabled_tools` 字符串数组，空列表表示全部启用。原 `tool_choices` 不再读取或迁移，升级后如需停用个别工具，请重新勾选。
- 修复项目菜单中 Unicode 表情图标被拉伸及长名称溢出的问题，并同步中英文说明。

### English

- Added experts as standalone directories with `EXPERT.json`, package import, external directory references, packaged Skills and tools, and separately referenced Skill and tool directories. Models load experts on demand through editable IDs with `load_expert`; activity entries show IDs, and capabilities are released when the task ends.
- Projects and custom subagents select experts independently. New subagent tasks use their own capabilities without the former project capability ceiling; the root project's allowed subagent list still applies, and existing tasks retain frozen configurations. Baseline Skills and tools keep priority on name conflicts, followed by the frozen expert order.
- Improved expert autosave, configuration conflict detection, interrupted transaction recovery, and manual repair while preserving external edits and package resources, and added localized failure messages. Configuration read failures now open the recovery page directly.
- MCP tool selection now uses a `disabled_tools` string array; an empty array enables all tools. The former `tool_choices` field is neither read nor migrated. After upgrading, reselect any tools that should remain disabled.
- Fixed stretched Unicode emoji and overflowing long names in the project menu, and updated Chinese and English documentation.
