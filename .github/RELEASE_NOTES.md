## Anas v6.1.6

### 中文

- 新增 DeepSeek 搜索，支持网页搜索、文搜图和以图搜图。在内置工具中启用并填写 API Key 后即可使用。
- 其余八个搜索引擎也可按各自的能力调用。例如，百度可按城市、站点和时间筛选，Firecrawl 可同时搜索网页、新闻、图片和论文。搜索结果保留更多长正文及图文片段。
- 搜索引擎设置集中到“设置 → 工具 → 内置工具”。可用的工具排在前面，停用的引擎默认隐藏。能力页仅列出已启用的引擎，配置有误时以警告色标出。点击“搜索引擎设置”可直接查看全部引擎，返回时保留项目草稿。
- 模型误传 `needs_approval` 时，错误提示会根据当前权限模式和工具要求，说明应移除该字段还是改用布尔值。

### English

- DeepSeek now searches the web and finds images using text or another image. Enable it in Built-in tools and enter an API key to get started.
- The other eight search engines now expose their own options. Baidu can filter by city, site and date, for example, and Firecrawl can search the web, news, images and papers together. Results preserve more article text and keep images with their surrounding text.
- Manage search engines in Settings → Tools → Built-in tools. Available tools appear first, and disabled engines are hidden by default. The capability editor lists only enabled engines and highlights configuration issues. Open Search engine settings to see all engines without losing your project draft.
- When a model sends an invalid `needs_approval` argument, the error message now tells it to remove the field or use a boolean, depending on the current permission mode and tool.
