## Anas v6.0.1

### 中文

#### 6.0.1 修复

- 修复 Windows 消息滚动后标题栏无法拖动的问题，消息区域和标题栏按钮仍保持正常交互。新增原生命中回归，覆盖顶部、中间、底部及返回顶部的滚动位置。
- 6.0.0 的当前格式数据可继续使用，本次补丁不改变数据格式。以下完整列出本版本包含的 6.0.0 更新。

#### 包含的全部 6.0.0 更新

- **不兼容 6.0.0 之前的数据，无升级路径。** 从空数据目录开始，重新配置模型和项目，再导入符合当前格式的资源包。不要复制旧 `config/`、`db/` 或恢复旧格式备份；原数据不会自动删除。会话 v3 → v4 等全部自动升级代码已移除。详见[6.0.0 数据说明](https://github.com/higale/anas-agent/blob/v6.0.1/data/help/UPGRADE_TO_6.zh-CN.md)。
- 技能、工具、专家、子 Agent、插件及 MCP 的配置引用改用宿主管理的隐藏 key。应用内改名保留引用；复制或导入资源生成独立登记。共享资源文件不保存 Anas key，模型继续使用公开调用 ID 和标准名称。
- 统一技能和工具的文件修改与配置保存事务，完善冲突检查、失败回滚和中断恢复；项目、专家及子 Agent 的资源选择保存到宿主配置。单个插件安装状态损坏不再影响其他正常插件。
- 备份、恢复和清理在有任务或数据操作进行时拒绝执行，不主动取消任务。备份和清理自动暂停、恢复插件后台，并保留空闲 MCP 连接。
- 备份压缩和校验在应用临时目录完成，目标目录只接收最终 ZIP。记忆清理后刷新已打开的面板；插件重启失败单独警告，保留已完成的备份和清理结果。

### English

#### 6.0.1 fix

- Fixed the Windows title bar becoming undraggable after scrolling messages, while keeping the message area and title bar buttons interactive. Added native hit-test coverage at the top, middle, bottom, and back at the top of the message scroll area.
- Current-format data from 6.0.0 remains usable; this patch does not change data formats. All included 6.0.0 updates are listed below.

#### All included 6.0.0 updates

- **Incompatible with data from before 6.0.0, with no upgrade path.** Start with an empty data directory, configure models and projects again, then import resource packages that match the current definitions. Do not copy old `config/` or `db/` directories or restore old-format backups; original data is not deleted automatically. All automatic data upgrades, including conversation v3 → v4, have been removed. See the [6.0.0 data guide](https://github.com/higale/anas-agent/blob/v6.0.1/data/help/UPGRADE_TO_6.en.md).
- Configuration references for skills, tools, experts, subagents, plugins, and MCP now use hidden host-managed keys. In-app renames preserve references; copied or imported resources receive independent registrations. Shared resource files contain no Anas keys, and models continue to use public invocation IDs and standard names.
- Unified file edits and configuration saves for skills and tools, with conflict checks, rollback, and interrupted-operation recovery. Project, expert, and subagent resource choices are stored in host configuration. A damaged plugin installation state no longer affects other healthy plugins.
- Backup, restore, and cleanup refuse to run while tasks or data operations are active, without cancelling them. Backup and cleanup automatically pause and resume plugin backends while keeping idle MCP connections.
- Backup compression and validation use the application's temporary directory; the destination receives only the final ZIP. Memory cleanup refreshes open panels. Plugin restart failures produce separate warnings while preserving completed backup and cleanup results.
