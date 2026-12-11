## Anas v6.0.9

### 中文

- 专家外部引用路径、MCP 连接字段及自定义工具命令支持多平台值。可分别配置 macOS Apple Silicon／Intel、Windows x64／ARM64、系统通用值及默认值，按 Anas 运行系统与架构选择完整字段，方便同一个专家包跨平台使用。
- 共用多平台编辑窗口：主输入框显示本机生效值，内嵌铅笔按钮打开编辑；平台菜单和已添加条目使用对应图标，新增平台或 MCP 标头后自动聚焦输入框并将光标移到末尾。
- MCP 工具列表保留当前目录中缺失的禁用项，使用警告色及提示说明，点击即可清理禁用记录，无需启动服务。未启用服务中的正常工具不再显示警告色。
- 只修改其他平台且本机连接不变时保留已有 MCP 工具目录；修复专家 MCP 编辑回填裁掉 `Bearer ` 后空格的问题，并保留连续编辑的正确草稿。
- 侧栏隐藏时，聊天和最大化面板顶部提供设置入口，设置页面同位置提供返回按钮，保留聊天草稿及面板状态。
- **配置说明：** 原有普通值继续有效，多平台配置使用可选的 `$platform` 对象，MCP 工具目录及禁用名单仍跨平台共用。配置及数据库版本不变，不迁移旧格式；各平台所需程序、依赖与凭据仍须自行准备。Windows 安装包仍为 x64。

### English

- Add platform-specific values for expert external-reference paths, MCP connection fields, and custom-tool commands. Configure macOS Apple Silicon/Intel, Windows x64/ARM64, OS-wide values, and a default; Anas selects each complete field using its running OS and architecture so one expert package can serve multiple platforms.
- Use a shared platform editor with the effective local value in the main field and an inline pencil button. Show matching icons in the platform menu and added entries. Adding a platform or MCP header focuses its input with the caret at the end.
- Keep disabled MCP tools that are missing from the current catalog visible with a warning color and tooltip. Click to remove their disabled records without starting the service. Normal tools no longer use warning colors merely because their service is disabled.
- Preserve an existing MCP catalog when only another platform changes and the local connection stays the same. Fix expert MCP editing trimming the space after `Bearer ` and preserve the correct draft across consecutive edits.
- When the sidebar is hidden, provide a Settings button above the chat or maximized panel and a matching Back button in Settings, preserving the chat draft and panel state.
- **Configuration:** Existing plain values remain valid; platform choices use an optional `$platform` object. MCP catalogs and disabled-tool lists remain shared across platforms. Configuration and database versions are unchanged, with no legacy migration. Required programs, dependencies, and credentials must still be prepared for each platform. The Windows package remains x64.
