## Anas v6.0.13

### 中文

- 优化 MCP 通过 stdio 接收大截图等响应时的处理速度，减少界面卡顿。接收上限仍为 64 MiB。
- 使用默认数据目录 `~/.anas` 时，Electron 配置和缓存默认保存在系统应用数据目录。可以在「设置 → Dev → Electron 数据目录」打开实际位置。独立数据目录继续使用各自的 `electron/` 子目录。
- 显式指定 `~/.anas` 或指向它的目录链接与直接启动效果相同。重复启动会激活已有窗口。需要同时运行多个实例时，请使用不同的数据目录。

**升级前请完全退出旧版。** 默认目录的单实例锁位置已改变，请勿让新旧版本同时使用同一份数据。当前格式的数据可继续使用，6.0.0 之前的数据不支持升级。

### English

- Large MCP responses such as desktop screenshots now take less time to process over stdio, keeping the app more responsive. The receive limit remains 64 MiB.
- When you use `~/.anas`, Electron now stores its profile and cache in the standard system location by default. Open the active folder from **Settings → Dev → Electron data directory**. Separate data directories still use their own `electron/` subfolder.
- Specifying `~/.anas` or a link to it works the same as launching without a directory. Launching again activates the existing window. To run multiple instances, use a separate data directory for each.

**Quit the previous version completely before upgrading.** The single-instance lock for the default directory has moved. Do not run both versions against the same data at once. Current-format data remains usable. Data from versions before 6.0.0 has no upgrade path.
