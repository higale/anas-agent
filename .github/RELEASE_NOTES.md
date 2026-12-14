## Anas v6.0.14

### 中文

- 技能改用一个「启用」开关，同时控制模型可用性和普通 `/` 菜单。插件技能在「设置 → 插件」中管理。**旧版的两个开关不会自动转换，升级后请复核技能的启用状态。**
- 用 `/!技能名` 手动调用已停用的有效技能，所属插件须保持启用。同名技能可用 `@序号` 选择来源。编辑、重发和重新生成时会核对原技能路径，来源不可用时保留原消息。
- 追加指令按提交顺序显示，每条指令保留自己的附件和可展开的技能详情。对话打开失败时会显示原因及可用的文件路径。
- 手动备份在覆盖旧 ZIP 前校验配置、项目、技能和已登记的会话文件。恢复和修复会先保全原件，遇到异常目录链接时保护目标文件。
- 附件清理、下载和插件安装会检查临时目录。插件预览目录被替换时会中止安装，保留原插件和数据。

当前格式的数据可继续使用。6.0.0 之前的数据不支持升级。

### English

- A single **Enabled** switch now controls both model access and the regular `/` menu. Manage plugin skills in **Settings → Plugins**. **The previous two switches are not migrated. Review your skill settings after upgrading.**
- Use `/!skill-name` to run a disabled skill manually if the skill is valid and its parent plugin is enabled. Use `@number` to choose among skills with the same name. Editing, resending and regenerating check the original skill path and keep the message intact if the source is unavailable.
- Follow-up instructions appear in submission order, each with its own attachments and expandable skill details. When a conversation cannot open, Anas shows the reason and the file path when available.
- Manual backups now check configuration, projects, skills and registered conversation files before replacing an existing ZIP. Restore and repair preserve the originals first and protect files behind unexpected directory links.
- Attachment cleanup, downloads and plugin installation now check temporary directories. If a plugin preview directory is replaced, installation stops and the existing plugin and its data stay intact.

Current-format data remains usable. Data from versions before 6.0.0 has no upgrade path.
