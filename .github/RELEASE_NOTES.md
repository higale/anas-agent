## Anas v6.0.12

### 中文

- 修复 MCP 工具返回较大的桌面截图等内容时连接中断、提示 `Connection closed` 的问题。全局和专家包内 MCP 的 stdio 接收缓冲上限从 10 MiB 提高到 64 MiB，无需修改配置。

### English

- Fixed a `Connection closed` error when MCP tools returned large responses such as desktop screenshots. The stdio receive buffer limit increased from 10 MiB to 64 MiB for both global and expert MCP servers. No configuration changes are needed.
