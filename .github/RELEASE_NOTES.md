## Anas v5.2.38

### 中文

- 加载专家活动显示本轮冻结的专家名称，主 Agent 与子 Agent 使用各自的名称；保留实际工具名 `load_expert`，并使用专家专用图标。
- 优化推理图标，统一用于推理过程和模型推理参数标记。
- 精简活动区运行提示：总分组保留旋转圈，内部运行项改用流光；模型轮次等待首段内容时显示“等待模型响应…”，收到正文、推理或工具调用内容后立即撤下文案和轮次流光。
- 配置及数据库版本不变。

### English

- Expert-loading activities show expert names frozen for the current task, using each main agent or subagent's own catalog. The actual tool name `load_expert` remains visible alongside a dedicated expert icon.
- Refined the reasoning icon and reused it for reasoning activities and model reasoning-parameter indicators.
- Simplified activity indicators: process groups retain a spinner while running entries use a shimmer. Model rounds show “Waiting for model response…” before the first output; the caption and round shimmer stop as soon as text, reasoning, or tool-call content arrives.
- Configuration and database versions are unchanged.
