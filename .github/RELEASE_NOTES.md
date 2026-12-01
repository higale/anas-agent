## Anas v5.2.34

### 中文

- 子 Agent、专家、MCP 和自定义来源目录统一使用可编辑的公开 ID 定位，简短名称用于显示；专家与子 Agent 修改 ID 时同步重命名包目录。技能和自定义工具仅使用名称作为标识，左侧列表只显示名称。
- 修复全局、项目和专家设置中目录改名或改 ID 时的闪烁，以及连续保存、刷新、切页和外部修改造成的草稿丢失、过期提示与状态不同步；加强包目录改名、删除及事务恢复的冲突保全。
- 技能新增删除和改名：删除用户或外部技能包时移入回收站，修改技能名称时同步改目录名；改名后旧引用失效，需要重新选择。
- MCP 保留按需连接与逐服务启停，移除主动探活、全局检查和工具数量汇总日志；修复 HTTP／SSE 会话失效后的按需重连。连接配置改用通用标头并提供常用标头菜单，启动参数改为单行，传输类型使用圆角单选按钮。
- **兼容性说明：**资源公开 ID 和来源目录采用当前结构，不转换旧引用；失效的资源选择或目录引用需重新选择、添加，原始文件保留。升级前未完成任务不支持恢复。MCP 旧 `api_key`、`timeout_ms` 不再读取，请重新配置标头；超时仅在文件中使用 `startup_timeout_sec`（默认 10 秒）和 `tool_timeout_sec`（默认 60 秒）。
- 工具返回的 Base64 图片可在预览顶部另存为原始图片，主窗口和独立活动窗口均支持，支持带 URL 转义的图片数据。单图查看成功只返回图片，多图使用路径文本标记，失败项返回简短错误说明。

### English

- Subagents, experts, MCP servers, and custom source directories now use editable public IDs for references and short names for display. Changing an expert or subagent ID also renames its package directory. Skills and custom tools use their names as identifiers without a separate display-name field, and sidebar lists show names only.
- Fixed flickering when renaming directories or editing IDs in global, project, and expert settings. Improved draft retention and state consistency across consecutive saves, refreshes, page switches, and external edits, including stale error suppression and conflict preservation during package renames, deletion, and transaction recovery.
- Added Skill deletion and renaming. Deleted user or external Skill packages go to the recycle bin; renaming a Skill also renames its directory. Previous references become invalid and must be selected again.
- MCP keeps on-demand connections and per-server start/stop controls while removing proactive health checks, global checks, and aggregate tool-count logs. Fixed on-demand reconnection after HTTP/SSE sessions expire. Connection settings now provide general HTTP headers with common templates, single-line startup arguments, and rounded transport radio buttons.
- **Compatibility:** Resource IDs and source directories use the current structure without converting old references. Re-select unavailable resources or re-add directory references; original files are preserved. Unfinished tasks from before this update cannot be resumed. Legacy MCP `api_key` and `timeout_ms` fields are no longer read; configure headers again. Timeouts are file-only settings: `startup_timeout_sec` defaults to 10 seconds and `tool_timeout_sec` to 60 seconds.
- Save Base64 tool images in their original format from the preview toolbar in both the main and detached activity windows, including URL-escaped image data. Single-image tools return only the image on success; batch results use path labels and concise per-file errors.
