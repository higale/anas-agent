## Anas v5.2.39

### 中文

- 升级 Electron、React、Radix、Monaco、SQLite 等依赖，更新原生模块打包校验和第三方许可声明；保留仍需使用的嵌套弹层 Escape 修复。
- 修复聊天中的 Windows 文件路径和 `file://` 链接无法定位文件的问题；点击空链接不再触发聊天页面重载。
- 项目选择和权限选择按钮的无障碍名称包含当前显示内容。
- 配置及数据库版本不变。

### English

- Updated Electron, React, Radix, Monaco, SQLite and other dependencies, with native-module packaging checks and license notices updated accordingly. Retained the required Escape-key fix for nested overlays.
- Fixed Windows file paths and `file://` links in chat so they reveal files in the system file manager. Empty links no longer reload the chat page.
- Accessible names for the project and permission selectors now include their displayed values.
- Configuration and database versions are unchanged.
