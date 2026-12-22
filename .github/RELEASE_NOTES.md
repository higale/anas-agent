## Anas v6.1.3

### 中文

- 新增 8 个内置搜索引擎。Firecrawl 和 AnySearch 默认开启，支持免 API Key 限额搜索。百度、Exa、Tavily、Brave、Perplexity 和 SearXNG 可按需开启。
- 在项目、子 Agent 或专家的“网络访问”中，可分别选择 HTTP 请求和多个搜索工具。已选择全部工具的项目也会获得默认开启的搜索工具。调用时，搜索词会发送给对应服务。
- 点击搜索工具旁的齿轮即可配置和测试，设置全局共享。API Key 可直接填写或从环境变量下拉列表选择。停用或缺少必填配置的工具以警告色显示，悬停可查看原因。
- 随包的百度搜索示例已移除。已导入的副本会保留。若自定义工具名为 `baidu_search`，请手动改名以避开与内置工具的名称冲突。

当前格式的数据可继续使用。6.0.0 之前的数据不支持升级。

### English

- Added eight built-in search engines. Firecrawl and AnySearch are enabled by default and offer limited searches without an API key. You can also enable Baidu, Exa, Tavily, Brave, Perplexity and SearXNG.
- Under **Network access**, select HTTP requests and search tools independently for each project, subagent or expert. Existing projects that allow all tools also get the default search engines. Each search sends the query to the selected service.
- Use the gear beside a search tool to configure and test it. Settings apply globally. Enter an API key or select an environment variable from the dropdown. Disabled or incomplete tools appear in a warning color. Hover for details.
- Removed the bundled Baidu search example. Imported copies are preserved. If you have a custom tool named `baidu_search`, rename it to avoid a conflict with the built-in tool.

Current-format data remains usable. Data from versions before 6.0.0 has no upgrade path.
