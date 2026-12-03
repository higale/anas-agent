## Anas v6.0.0

### 中文

- **不兼容旧数据，无升级路径。** 从空数据目录开始，重新配置模型和项目，再导入符合当前格式的资源包。不要复制旧 `config/`、`db/` 或恢复旧格式备份；原数据不会自动删除。会话 v3 → v4 等全部自动升级代码已移除。详见[6.0.0 数据说明](https://github.com/higale/anas-agent/blob/v6.0.0/data/help/UPGRADE_TO_6.zh-CN.md)。
- 技能、工具、专家、子 Agent、插件及 MCP 的配置引用改用宿主管理的隐藏 key。应用内改名保留引用；复制或导入资源生成独立登记。共享资源文件不保存 Anas key，模型继续使用公开调用 ID 和标准名称。
- 统一技能和工具的文件修改与配置保存事务，完善冲突检查、失败回滚和中断恢复；项目、专家及子 Agent 的资源选择保存到宿主配置。单个插件安装状态损坏不再影响其他正常插件。
- 备份、恢复和清理在有任务或数据操作进行时拒绝执行，不主动取消任务。备份和清理自动暂停、恢复插件后台，并保留空闲 MCP 连接。
- 备份压缩和校验在应用临时目录完成，目标目录只接收最终 ZIP。记忆清理后刷新已打开的面板；插件重启失败单独警告，保留已完成的备份和清理结果。

### English

- **Incompatible with old data, with no upgrade path.** Start with an empty data directory, configure models and projects again, then import resource packages that match the current definitions. Do not copy old `config/` or `db/` directories or restore old-format backups; original data is not deleted automatically. All automatic data upgrades, including conversation v3 → v4, have been removed. See the [6.0.0 data guide](https://github.com/higale/anas-agent/blob/v6.0.0/data/help/UPGRADE_TO_6.en.md).
- Configuration references for skills, tools, experts, subagents, plugins, and MCP now use hidden host-managed keys. In-app renames preserve references; copied or imported resources receive independent registrations. Shared resource files contain no Anas keys, and models continue to use public invocation IDs and standard names.
- Unified file edits and configuration saves for skills and tools, with conflict checks, rollback, and interrupted-operation recovery. Project, expert, and subagent resource choices are stored in host configuration. A damaged plugin installation state no longer affects other healthy plugins.
- Backup, restore, and cleanup refuse to run while tasks or data operations are active, without cancelling them. Backup and cleanup automatically pause and resume plugin backends while keeping idle MCP connections.
- Backup compression and validation use the application's temporary directory; the destination receives only the final ZIP. Memory cleanup refreshes open panels. Plugin restart failures produce separate warnings while preserving completed backup and cleanup results.
