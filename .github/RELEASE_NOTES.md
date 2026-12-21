## Anas v6.0.22

### 中文

- 新增千问 AI、Agnes AI、ZenMux、SEA-LION、Cloud.ru、Polza AI、ProxyAPI、Upstage、Cohere、NanoGPT、Cerebras 和 Fireworks AI 共 12 家供应商的 40 个模型模板。
- 模板菜单增加国旗。百炼和千问 AI 归入 **China → Alibaba Cloud**，保留各自的图标和官网。Agnes AI 和 SiliconFlow 可按中国站或国际站选择。供应商图标与默认图标相同时隐藏恢复按钮。
- 模型列表地址留空时，Anas 根据协议和 Base URL 自动匹配模板或推导地址。点击链接图标可查看规则和实际地址。已有非空地址仍优先使用，图标显示为蓝色，点击 **清空** 即可恢复自动匹配。切换供应商时减少了候选列表的重复渲染。
- 使用自定义 Anthropic 网关时，无版本号的普通路径会追加 `/v1/models`。例如，`/api` 会得到 `/api/v1/models`。如果网关使用 `/api/models`，请填写 `{base_url}/models`。
- 千问 AI 北京地域支持通过百炼 RAM 凭据查询用量。百炼和千问 AI 的 Token Plan 查询仅支持个人版。NanoGPT 可查看余额、套餐额度和当日净消费，Polza AI 可查看可用余额及密钥额度或消费。

当前格式的数据可继续使用。6.0.0 之前的数据不支持升级。

### English

- Added 40 model templates for 12 providers, including Qianwen AI, Agnes AI, ZenMux, SEA-LION, Cloud.ru, Polza AI, ProxyAPI, Upstage, Cohere, NanoGPT, Cerebras, and Fireworks AI.
- Country menus now show flags. Bailian and Qianwen AI appear under **China → Alibaba Cloud**, each with its own icon and website. Agnes AI and SiliconFlow offer separate China and Global sites. The reset button stays hidden when the provider icon already matches the default.
- Leave the model list URL blank to have Anas match a template or derive the URL from the protocol and Base URL. Click the link icon to see the rule and resolved URL. Existing nonempty URLs still take precedence and turn the icon blue. Select **Clear** to restore automatic matching. Switching providers now triggers fewer updates to the list of available models.
- For custom Anthropic gateways, ordinary paths without a version now get `/v1/models` appended. For example, `/api` resolves to `/api/v1/models`. If your gateway uses `/api/models`, enter `{base_url}/models`.
- Qianwen AI in Beijing supports usage queries with Bailian RAM credentials. Token Plan queries for Bailian and Qianwen AI support individual plans only. NanoGPT shows balances, subscription quotas, and daily net spend. Polza AI shows the available balance and key allowance or spending.

Current-format data remains usable. Data from versions before 6.0.0 has no upgrade path.
