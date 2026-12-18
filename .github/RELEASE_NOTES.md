## Anas v6.0.16

### 中文

- 在「模型 → 新建提供商 → China → StepFun」中新增阶跃星辰普通 API 和 Step Plan 模板，均提供 OpenAI Responses、OpenAI Chat Completions 和 Anthropic Messages 三种协议。图标适配深浅主题。
- 修复了 Responses 流式输出中推理或正文的初始 `content` 为空或缺失时，后续内容可能写入失败的问题。
- StepFun 模板共用平台的模型列表。使用 Responses 时，请按[官方文档](https://platform.stepfun.com/docs/zh/api-reference/responses/responses-create)确认模型支持该协议。文件编辑和代码审核使用的部分工具参数可能不受支持。

当前格式的数据可继续使用。6.0.0 之前的数据不支持升级。

### English

- Added StepFun API and Step Plan presets under Model → New provider → China → StepFun. Both offer OpenAI Responses, OpenAI Chat Completions, and Anthropic Messages. The icon adapts to light and dark themes.
- Fixed a Responses streaming error that could prevent reasoning or text from appearing when the initial `content` field was null or missing.
- StepFun presets share the platform’s model list. For Responses, check [StepFun’s documentation](https://platform.stepfun.com/docs/zh/api-reference/responses/responses-create) to confirm model support. Some tool parameters used for file editing and code review may be unsupported.

Current-format data remains usable. Data from versions before 6.0.0 has no upgrade path.
