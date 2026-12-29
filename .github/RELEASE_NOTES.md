## Anas v6.1.5

### 中文

- 主对话和子 Agent 的工具参数、结果可分别滚动。普通文本最多显示 20 行，自动换行也计入行数。超长内容仍使用只读编辑器。右上角的悬浮按钮可复制全文。
- 在同一面板内重新展开工具或滚回原处时，参数和结果分别恢复上次的阅读位置。连续滚动到正文顶部时，只有带动外层对话向上滚动才会暂停跟随新消息。
- 朗读回复时会合并相邻短句，减少停顿，避免在小数点处分句。语音连接提前关闭时，当前片段最多自动重试两次。如果仍有片段未能朗读，后续播放成功也会保留提示。

当前格式的数据可继续使用。6.0.0 之前的数据不支持升级。

### English

- Tool arguments and results now scroll independently in chats and subagent panels. Each plain-text entry shows up to 20 lines, including wrapped lines. Very large entries still use the read-only editor. The floating button in the upper right copies the full entry.
- Each entry remembers its scroll position when you reopen a tool or scroll back to it in the same panel. Reaching the top of an entry during a continuous gesture pauses automatic following only if the conversation itself scrolls up.
- Read-aloud groups short sentences to reduce pauses and avoids treating decimal points as sentence endings. If the speech connection closes early, Anas retries the current segment up to twice. A warning stays visible if a segment was skipped, even when later segments play successfully.

Current-format data remains usable. Data from versions before 6.0.0 has no upgrade path.
