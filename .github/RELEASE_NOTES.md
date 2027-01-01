## Anas v6.1.9

### 中文

- 在“设置 → 模型”中，未自动识别的地址可通过“显示用量信息”旁的齿轮选择 Sub2API 或 New API。默认不查询，启用后直接使用模型 API Key。更换服务地址后需重新选择。
- 侧栏金额最多显示两位小数，微小余额与额度耗尽更容易区分。点击侧栏用量可查看服务返回的额度、消费和重置时间等详情。
- 用量查询失败后，点击刷新会立即显示重试状态，超时提示也更具体。系统开启“减少动态效果”时，加载和刷新图标仍会旋转。
- 启动时自动清除失效的默认模型选择，并在修复损坏配置前保留原件。有效的模型预设、专家加载方式和 MCP 服务选择会尽量保留。若修复改变了本地 MCP 服务的启动配置，请核对后重新启用。

### English

- In Settings → Models, use the gear next to “Show usage information” to select Sub2API or New API for an unrecognized endpoint. Queries are off by default and use the model’s API key when enabled. Choose the query type again if you change services.
- Sidebar amounts now show at most two decimal places and distinguish tiny balances from exhausted quotas. Open the usage card to see available limits, spending, and reset times.
- Refreshing after a failed query immediately shows that a retry is in progress. Timeout messages are more specific, and loading and refresh icons keep spinning when Reduce Motion is on.
- At startup, Anas clears missing default model references and saves the original files before repairing damaged settings. Recovery preserves valid model presets, expert loading preferences, and MCP selections where possible. If recovery changes how a local MCP server starts, review its settings before re-enabling it.
