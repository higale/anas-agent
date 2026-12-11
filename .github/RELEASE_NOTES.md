## Anas v6.0.8

### 中文

- 专家包支持独立的包内技能、工具、MCP 和插件入口。能力选择及提示词保存在包内，MCP 服务和工具列表保存在 `mcps/mcps.json`，缺少工具列表时在加载专家时自动发现，单项失败不阻断对话。
- 专家插件仅在所属专家加载后提供能力，后台与页面按对话实例隔离，业务数据及凭据按专家隔离。可分发插件设置保存在插件包 `settings.json`，密码仍保存在本机。
- 项目可为专家选择始终加载、按需加载保留、按需加载释放或关闭；专家设置提供默认加载模式及独立启用开关。工作区侧栏可查看和清理已加载专家，保留模式持续持有 MCP 连接及插件服务，避免轮次结束中断远程操作。
- 包内资源按实际目录扫描，损坏项单独显示错误并向各级目录汇总，保留编辑、删除及文件定位入口。修复资源保存、事务恢复、专家卸载、连接清理和备份期间服务保留问题。
- 外部引用使用单个目录路径，支持当前系统的用户目录缩写；仅在加载专家或显式预览时搜索。分组数量显示包内资源和外部引用数量，顶部操作按所选资源显示。
- 目录名称旁提供带悬停反馈的纯铅笔图标，在全部、定制或关闭模式下均可原位改名；取消编辑保留项目弹窗，外部刷新与失败重试保留正确草稿。修复相对文件链接按项目目录打开，并停止在浏览插件资源时创建空目录。
- **配置变化：** 全局 MCP 改用 `config/mcps.json`；专家能力和提示词改存 `EXPERT.json`，提示词使用 `additional_prompt`，不再读取专家 `PROMPT.md`；插件设置改为包内 `settings.json`。旧名称、旧字段和旧宿主设置不自动读取、迁移或删除，需要手动重新配置；配置及数据库版本不变。

### English

- Add dedicated package skill, tool, MCP, and plugin entries for experts. Store capability selections and prompts in the package, and MCP services and tool catalogs in `mcps/mcps.json`. Discover missing catalogs when loading an expert; individual failures do not interrupt the conversation.
- Expose expert plugin capabilities only while their owner is loaded. Isolate plugin backends and pages by conversation instance, and data and credentials by expert. Keep distributable plugin settings in package `settings.json` and passwords on the local machine.
- Choose always loaded, on-demand retained, on-demand released, or off for each project expert. Expert settings provide a default loading mode and a separate enable switch. Inspect and clear loaded experts from the workspace sidebar; retained experts keep MCP connections and plugin services across turns to preserve remote operations.
- Discover package resources from actual directories. Report broken entries individually, aggregate error indicators through the directory tree, and preserve editing, deletion, and file-location actions. Fix resource saves, transaction recovery, expert removal, connection cleanup, and service retention during backups.
- Use one directory path for each external reference, including the current platform's home-directory shorthand. Search only when loading the expert or explicitly previewing resources. Show package and external-reference counts and contextual resource actions.
- Rename directories in place in All, Custom, or Off mode using a plain pencil icon with hover feedback. Cancel without closing the project dialog, and preserve the correct draft across external refreshes and failed saves. Resolve relative file links against the project directory and avoid creating empty plugin directories while browsing resources.
- **Configuration changes:** Global MCP uses `config/mcps.json`; expert capabilities and prompts live in `EXPERT.json`, with prompts in `additional_prompt` instead of expert `PROMPT.md`; plugin settings move to package `settings.json`. Old names, fields, and host settings are not automatically read, migrated, or deleted and require manual reconfiguration. Configuration and database versions are unchanged.
