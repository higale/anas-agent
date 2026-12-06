## Anas v6.0.3

### 中文

- 新建项目时，名称留空且已选择目录，会使用目录最后一段的名称；按当前操作系统处理路径分隔符。
- 技能、插件附加提示词与工具独立启停，不再检查工具依赖；关闭工具不会连带停用技能或提示词，技能页移除依赖工具信息。
- 插件 API 保持 2，已安装插件无需因本次调整重新安装；旧依赖声明不再影响技能与提示词的可用性。
- 图片查看工具的本地文件预算提高到单张及每批合计 1 GiB；模型请求仍按所选模型的图片输入限制校验。
- 修复日志通道重复初始化导致的渲染进程预加载问题。

### English

- When creating a project with a selected folder and no name, use the folder's final path segment as the project name, respecting the current operating system's path separators.
- Skills, plugin prompts and tools can be enabled independently. Tool dependencies are no longer checked, disabling a tool no longer disables skills or prompts, and skill details no longer show tool dependency information.
- Plugin API remains at version 2. Existing plugins do not need to be reinstalled for this change; old dependency declarations no longer affect skill or prompt availability.
- Increase the image viewer's local file budget to 1 GiB per image and per batch. Model requests still enforce the selected model's image input limits.
- Fix renderer preload issues caused by repeated log channel initialization.
