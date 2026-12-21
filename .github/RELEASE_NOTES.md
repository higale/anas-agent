## Anas v6.1.0

### 中文

- 展开运行过程，即可查看每轮模型调用的用时、输入和输出 Token 数及缓存命中率。最后一轮只输出正文时也会显示轮次。历史对话可查看原回复中已有的用量。
- 输入框下方新增本次提问的累计统计，可查看平均首 Token 延迟、输出速度、Token 用量和工具用时。中途追加指令会继续累计，切换对话或重启后可恢复最近一次提问的统计。
- **显示轮次信息** 同时控制过程中的轮次和输入框下方的统计。开启时固定预留一行，发送新提问时输入框保持原位。关闭后收回空间，统计仍会累计并保存。
- 悬停在任务统计或侧栏用量上可查看明细，点击可固定卡片并复制内容。缓存写入量大于零时才显示该项。
- `/` 快捷输入面板与输入框等宽，间距缩至 3 像素。

当前格式的数据可继续使用。6.0.0 之前的数据不支持升级。

### English

- Expand the activity log to see each model call’s duration, input and output tokens, and cache hit rate. The final round now appears even when it contains only the answer. Earlier conversations show usage when the original responses include it.
- Below the composer, you can now see the average time to first token, output speed, token usage, and tool time for the current request. Mid-task instructions keep the totals running. The latest request’s statistics are restored when you switch conversations or restart Anas.
- **Show model rounds** controls both the round details and the statistics below the composer. When enabled, it reserves one line so the composer stays in place as you send a new request. Turning it off frees that space while Anas continues to collect and save the statistics.
- Hover over task statistics or sidebar usage to see details. Click to pin the card and copy the text. Cache writes appear only when the count is positive.
- The `/` shortcut menu now matches the composer’s width and sits 3 pixels above it.

Current-format data remains usable. Data from versions before 6.0.0 has no upgrade path.
