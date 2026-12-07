## Anas v6.0.5

### 中文

- 项目、供应商、头像、子 Agent 和专家共用图标选择器，支持离线表情搜索、内置图标及图片；移除图标和头像的蓝色背景，优化图标与名称的布局。
- SVG 保留矢量内容及缩放、位置、旋转参数；普通图片保存最终 PNG，可选择保留原文件路径与编辑参数。原图不可用时显示警告色，取消保留后禁用并在保存时删除源信息。
- 子 Agent 和专家新增图标设置及活动显示；随包子 Agent 使用易读的英文名称，默认子 Agent 统一使用机器人图标；移除固定表情推荐分组。
- 图标配置统一为 `icon_choice`，头像内联保存到助手设置。旧分散图标字段及头像目录不读取、不迁移、不自动清理，原有自定义图标需重新选择；配置版本不变。工具设置头像支持绝对图片路径、表情和内置图标，仅做完整居中显示；移除由头像生成程序及窗口图标的功能。
- 修复连续保存项目图标、工具设置自动颜色头像，以及大 SVG 专家的保存回滚、启动恢复和链接导入问题。启动和打包脚本先快进拉取代码，失败时停止。

### English

- Share one icon picker across projects, providers, avatars, subagents, and experts, with offline emoji search, built-in icons, and images. Remove blue backgrounds from icon and avatar controls and improve icon/name layouts.
- Preserve SVG vector content and its zoom, position, and rotation settings. Save bitmaps as final PNGs, with optional source paths and editing settings. Warn when the original is unavailable; unchecking disables the option and removes source info when saved.
- Add subagent and expert icons to settings and activity views. Use readable English names for bundled subagents and a consistent robot default. Remove the fixed recommended emoji group.
- Standardize icon storage on `icon_choice`, with avatars embedded in assistant settings. Older separate icon fields and avatar directories are not read, migrated, or automatically deleted; custom icons must be selected again. Configuration versions are unchanged. Tool-based avatar updates accept absolute image paths, emoji, or built-in icons and only fit and center images. Remove avatar-generated application and window icons.
- Fix consecutive project icon saves, tool-based avatar updates using automatic icon colors, and large-SVG expert rollback, startup recovery, and linked-manifest imports. Startup and packaging scripts now fast-forward pull before running and stop on failure.
