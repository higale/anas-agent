## Anas v6.0.4

### 中文

- `wait_call` 新增等待倒计时，与 `sleep` 统一显示“剩余 N 秒”；未指定时长时默认 30 秒。
- 倒计时支持折叠摘要、展开条目和子 Agent，切换对话后继续计时；调用结束后移除，到零后等待实际结果。

### English

- Add a countdown to `wait_call`, using the same “N s remaining” label as `sleep`. The default wait is 30 seconds when no duration is specified.
- Show the countdown in collapsed summaries, expanded entries and subagents, preserving elapsed time when switching conversations. Remove it when the call ends and wait for the actual result when it reaches zero.
