## Anas v6.0.6

### 中文

- 插件设置统一使用增加、上移、下移、删除操作栏，支持调整内置及用户插件的顺序；设置页、工作区菜单与标题栏入口共用顺序，覆盖安装保留位置。
- 插件登记、排序、启停、标题栏图标、工具与提示词选择及首页位置集中保存到 `config/plugins.json`。旧宿主配置和旧事务目录不读取、不迁移、不自动清理，旧登记及选择不继承；缺失新配置时按默认值重新登记。插件业务数据与设置保留，技能用途仍保存在 `config/skills.json`，公开插件 API 不变。
- 同步完善插件安装、覆盖、卸载、备份及手动修复的配置保存和事务恢复，恢复单个插件时保留其他插件的新设置。
- 移除设置、项目、子 Agent 和专家等资源配置条目的简介悬停提示，保留停用原因、警告和操作提示。

### English

- Unify plugin controls for adding, moving, and deleting plugins. Reorder built-in and user plugins consistently across settings, the workspace menu, and title-bar shortcuts; replacement installs keep their position.
- Centralize plugin registration, order, enablement, title-bar visibility, tool and prompt choices, and home location in `config/plugins.json`. Older host settings and transaction directories are not read, migrated, or automatically deleted, and previous registrations and choices are not retained. Missing new configuration uses defaults and registers plugins again. Plugin business data and settings are preserved, skill usage stays in `config/skills.json`, and the public plugin API is unchanged.
- Update configuration saving and transaction recovery for plugin installation, replacement, removal, backups, and manual repair. Recovering one plugin preserves newer settings for other plugins.
- Remove description tooltips from resource configuration entries in settings, projects, subagents, and experts, while retaining disabled reasons, warnings, and action hints.
