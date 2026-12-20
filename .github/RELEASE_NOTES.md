## Anas v6.0.20

### 中文

- 单条思考或工具调用现在只需展开一次。后续步骤成组时会保留已展开的内容和阅读位置。修复了重连后工具结果偶尔不更新的问题。
- 新增 Strata、SGLang 等本地推理模板，以及 LongCat、硅基流动、百度千帆、Vercel AI Gateway、Ollama Cloud、NVIDIA NIM 和 Synthetic 等服务模板。供应商菜单新增官网入口。
- 新增 Kimi Code、MiniMax M Plan、MiMo Token Plan 和火山方舟套餐入口，整理了按量与套餐分组。添加模型时，切换窗口或点击弹窗外部会保留搜索词和勾选项。
- 扩展 Kimi Code、MiniMax、GLM、MiMo、OpenRouter、Vercel AI Gateway 和 Synthetic 的用量或余额显示。多项读数可在窄侧栏换行，刷新失败时会提示受影响的读数。
- Anthropic Messages 可选择 Bearer 鉴权。OpenRouter、LongCat、SGLang、vLLM 的新模板默认开启。**已有 OpenRouter 的 Anthropic Messages 配置需手动勾选“使用 Bearer 鉴权”**，已有配置缺少此项时默认关闭。模型请求不再自动附加环境变量中的自定义请求头。

当前格式的数据可继续使用。6.0.0 之前的数据不支持升级。

### English

- Expand a single reasoning step or tool call with one click. Open details and your reading position are preserved as more steps join the group. Tool results now refresh reliably after reconnecting.
- New templates cover local servers such as Strata and SGLang, plus LongCat, SiliconFlow, Baidu Qianfan, Vercel AI Gateway, Ollama Cloud, NVIDIA NIM, Synthetic, and more. Provider menus now link to official websites.
- Added Kimi Code, MiniMax M Plan, MiMo Token Plan, and VolcEngine plan templates. Pay-as-you-go and subscription options are grouped separately. The Add models dialog keeps your search and selections when you switch windows or click outside.
- Expanded usage and balance reporting for Kimi Code, MiniMax, GLM, MiMo, OpenRouter, Vercel AI Gateway, and Synthetic. Readings wrap in narrow sidebars, and refresh errors identify affected readings.
- Anthropic Messages now offers Bearer authentication. New OpenRouter, LongCat, SGLang, and vLLM templates enable it by default. **For existing OpenRouter Anthropic Messages configurations, turn on “Use Bearer authentication” manually.** The setting defaults to off when absent. Model requests no longer inherit custom headers from environment variables.

Current-format data remains usable. Data from versions before 6.0.0 has no upgrade path.
