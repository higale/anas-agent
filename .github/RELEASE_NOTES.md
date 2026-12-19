## Anas v6.0.19

### 中文

- 主对话和子 Agent 的思考过程默认收起。模型思考时，标题下方实时显示最后三行。收起整个运行过程后，预览会移到过程标题下方。
- 预览不会单独滚动。使用滚轮可继续浏览对话，展开思考条目可阅读和复制全文。
- 调整窗口宽度时，预览会继续显示新文字，宽度稳定后自动校准换行。重试时会清除上次尝试的预览。主任务等待审批时，仍在运行的子 Agent 会继续更新预览。

当前格式的数据可继续使用。6.0.0 之前的数据不支持升级。

### English

- Reasoning now starts collapsed in conversations and subagents. The last three lines update live under the reasoning heading. If you collapse the whole process, the preview moves below the process heading.
- Scrolling over the preview scrolls the conversation. Expand the reasoning entry to read or copy the full text.
- New text stays visible as you resize the window, and line breaks adjust once the width settles. Retries clear the previous attempt’s preview. Active subagents keep updating their previews while the main task waits for approval.

Current-format data remains usable. Data from versions before 6.0.0 has no upgrade path.
