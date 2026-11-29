## Anas v5.2.32

### 中文

- 专家标识与子 Agent 统一：可读 `name` 用于展示、调用和包目录，内部身份保持独立；`load_expert` 改用 `names` 参数，移除 `load_id`。本次不兼容或迁移原专家数据及旧调用参数，请按新格式重新创建专家；原文件不自动删除。
- 专家和子 Agent 修改标识时同步重命名包目录，保留内部 ID、引用和包内资源；默认名称会避开实际磁盘上的占用项。
- 修复专家改名失败后的冲突回滚和清单恢复：保留被重新创建的旧目录及并发文件，在新目录恢复已提交的缺失清单，并保留当前配置和恢复失败时的重试材料。
- 专家设置增加“全部专家”分组，统一用户与外部目录的包列表，显示用途和停用状态；更新专家图标，并改善深浅主题与大字号下的显示。

### English

- Aligned expert identifiers with subagents: the readable `name` is used for display, loading, and package directories while internal identity remains separate. `load_expert` now accepts `names`, and `load_id` has been removed. Existing expert data and old call arguments are not supported or migrated; recreate experts in the new format. Original files are not automatically deleted.
- Renaming an expert or subagent now also renames its package directory while preserving internal IDs, references, and packaged resources. Default names avoid entries already present on disk.
- Fixed conflict rollback and manifest recovery after expert renames. Recreated old directories and concurrent files are preserved, missing committed manifests are restored in the new directory, and current settings and retry material are retained when recovery writes fail.
- Added an All Experts group and consistent package lists for user and external sources, including purposes and disabled status. Updated the expert icon and improved presentation in dark and light themes and at larger font sizes.
