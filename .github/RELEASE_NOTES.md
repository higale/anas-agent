## Anas v6.0.18

### 中文

- 在主对话和子 Agent 中展开工具的 `result`，即可查看原始返回和发送状态。如果实际发送的内容不同，点击模型图标可在独立窗口查看、复制模型输入和预览图片。
- 选择「重试（不返回工具结果）」后仍可查看原始返回。重试时，图片预览会随实际请求更新。删除相关历史后，失效的模型输入窗口会自动关闭。
- 新的 MCP 调用保留完整返回，并减少重复存储。长对话按需读取活动详情，分批计算上下文用量。
- 修复插件窗口在分数缩放、连续调整尺寸或页面重载后丢失尺寸上限的问题。
- 修复进程列表刷新可能覆盖终止失败提示的问题。Windows 上减少短时进程退出引起的误报，文档中的 WMF 预览尺寸也不再随屏幕缩放变化。

当前格式的数据可继续使用。6.0.0 之前的数据不支持升级。

### English

- Expand a tool’s `result` in a conversation or subagent to see the original return value and its delivery status. If the model received different content, click the model icon to inspect and copy the input or preview images in a separate window.
- The original result remains available when you retry without sending tool results. Image previews follow the actual request on retry. Removing the relevant history closes affected model input windows.
- New MCP calls retain the full response with less duplicate storage. Long conversations load activity details on demand and calculate context usage in batches.
- Plugin windows now retain their size limits across fractional scaling, consecutive resize requests and page reloads.
- Refreshing the process list no longer hides a termination error from a newer action. On Windows, short-lived processes cause fewer false alarms and WMF previews in documents keep the same size across display scales.

Current-format data remains usable. Data from versions before 6.0.0 has no upgrade path.
