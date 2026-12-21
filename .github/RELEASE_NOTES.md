## Anas v6.0.21

### 中文

- 在模型设置中输入 Base URL 时，匹配在线供应商的域名或子域名后，右侧会显示蓝色的 **官网** 链接。点击即可在系统浏览器打开对应平台。本地部署地址不参与匹配。
- 各供应商统一使用 **显示用量信息** 开关。MiniMax 按量 API 和 M Plan 共用接口地址，按量模板默认关闭，M Plan 模板默认开启。
- MiniMax 国内旧域名不再支持用量查询。已有配置不会自动改写。切换到 `api.minimax.cn` 时，请同时核对模型列表地址，或选择 **恢复模板列表设置**。使用按量 API Key 时请关闭 **显示用量信息**。

当前格式的数据可继续使用。6.0.0 之前的数据不支持升级。

### English

- In model settings, a blue **Official website** link appears beside Base URL when the address matches a hosted provider’s domain or subdomain. Click it to open the provider’s site in your default browser. Local deployments are excluded.
- All providers now use the **Show usage information** checkbox. MiniMax PAYG and M Plan share the same API endpoints. PAYG templates leave the box unchecked by default, while M Plan templates enable it.
- Usage queries no longer support MiniMax’s former mainland China domain. Existing settings stay unchanged. When switching to `api.minimax.cn`, check the model list URL or select **Restore template list settings**. Turn off **Show usage information** if you use a PAYG API key.

Current-format data remains usable. Data from versions before 6.0.0 has no upgrade path.
