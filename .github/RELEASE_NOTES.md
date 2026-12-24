## Anas v6.1.4

### 中文

- 主对话和子 Agent 统一按过程分组展示思考和工具调用。即使只有一条，也先展开过程组，再点击条目查看详情。开启轮次信息后，过程末尾会显示最后一轮回复的用时，以及模型返回的 Token 用量（如有）。
- 在长对话中切换“显示轮次信息”时，保留已展开的详情和阅读位置。工具参数过长时优先保留耗时，等待倒计时只在一处显示。
- 随包的 `weather` 技能示例整合了 wttr.in 和 Open-Meteo，可按网络出口 IP 估算当地天气，或查询指定地点的逐小时预报和最长 16 天的逐日预报。按需导入即可使用，已导入的副本不会自动更新。需要 Python 3.9+ 和网络，无需 API Key。Open-Meteo 免费接口仅限非商业用途，使用数据时须署名。

当前格式的数据可继续使用。6.0.0 之前的数据不支持升级。

### English

- Main chats and subagents now group reasoning and tool calls consistently. Even for a single step, expand the group and select the step to see its details. With round information enabled, the group ends with the timing and token usage for the final reply when available.
- Toggling round information in long conversations keeps details open and preserves your reading position. Long tool arguments leave room for elapsed time, and each wait countdown appears in one place.
- The bundled `weather` example combines wttr.in and Open-Meteo. Estimate local weather from your network's public IP or request hourly forecasts and up to 16 days of daily forecasts for a specific location. Import the example when needed. Existing copies stay unchanged. Requires Python 3.9+ and internet access. No API key is needed. Open-Meteo's free API is for non-commercial use only and requires attribution.

Current-format data remains usable. Data from versions before 6.0.0 has no upgrade path.
