## Anas v6.1.2

### 中文

- 在模型的用量查询设置中填写火山引擎访问密钥后，可查看账户余额、方舟近 7 天的按量推理用量、个人版 Agent Plan 的 5 小时、周和月剩余额度，以及个人版 Coding Plan 的状态和到期时间。Agent Plan 也可用这组密钥获取模型列表。
- 侧栏紧凑模式会随宽度调整。按量计费优先显示余额，有空间时再显示消费金额或 Token 用量。套餐优先显示剩余额度。悬停可查看完整明细。
- 等待新提问的首轮响应时，输入框下方会淡显上次统计，首次提问显示“统计中”。本次统计就绪后原位更新。
- 修复重新发送或重新生成在准备阶段失败后，点击停止可能丢失原提问和附件、短暂闪现旧统计的问题。

当前格式的数据可继续使用。6.0.0 之前的数据不支持升级。

### English

- Add Volcengine access keys in the model usage settings to see your account balance, seven days of Ark pay-as-you-go inference usage, remaining 5-hour, weekly and monthly quotas for personal Agent Plans, and personal Coding Plan status and expiration. Agent Plan uses the same access keys to fetch the model list.
- The compact sidebar prioritizes the balance for pay-as-you-go accounts and remaining quotas for plans. When space allows, it also shows spending or token usage for pay-as-you-go accounts. Hover for details.
- While waiting for the first response to a new question, the composer keeps the previous statistics dimmed or shows a progress indicator for your first question. New readings appear in place.
- Fixed an issue where stopping a resend or regeneration after a setup failure could remove the original question and attachments and briefly show outdated statistics.

Current-format data remains usable. Data from versions before 6.0.0 has no upgrade path.
