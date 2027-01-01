# 内置用量信息

用量信息是模型设置和侧栏的系统功能，不经过插件后台或 HTML widget。主进程实现位于 [usage/](../src/main/usage/usageService.ts)，前后端共用 [Base URL 识别与设置类型](../src/shared/usageMeter.ts)，界面位于 [UsageSettingsField](../src/renderer/src/ui/model/UsageSettingsField.tsx) 和 [UsageMeter](../src/renderer/src/ui/model/UsageMeter.tsx)。

## 配置与生命周期

- API Key 标签右侧提供“显示用量信息”。按 URL 的精确主机、路径和地域识别，自动识别的类型默认开启。未识别的有效 HTTP(S) 地址可通过齿轮手动选择查询类型，默认不查询。无效地址关闭且禁用。从不支持切回支持类型默认开启，同一类型保留手动选择。模板可用 `usage_enabled` 指定新供应商的开关初值。MiniMax 按量模板关闭套餐查询，M Plan 开启。模板 ID 不参与持久化和运行时识别。
- 腾讯、火山引擎、百炼和千问 AI 在 API Key 标签同行提供额外查询凭据设置按钮，关闭显示仍可编辑。凭据按供应商隔离，切换类型不删除。弹窗取消不保存，保存沿用供应商的串行自动保存和失败重试；查询密钥仅输入聚焦时显示，失焦遮蔽，悬停不显示；遮蔽不代表加密。
- 腾讯设置及中英文手册说明：为查询凭据对应的腾讯云用户添加 `ReadOnlyAccess` 权限，再填写 SecretId 和 SecretKey。腾讯可能将本月用量查询限定为主账号操作，保留有余额查询权限的子用户凭据即可。
- `config/models.json` v0 的供应商可选 `usage` 分组保存 `enabled`、`manual_query`、`glm_query`、`tencent_secret_id`、`tencent_secret_key`、`tencent_show_balance`、`volcengine_access_key_id`、`volcengine_secret_access_key`、`volcengine_show_balance`、`bailian_access_key_id`、`bailian_access_key_secret`、`bailian_show_balance`。缺省为自动识别地址开启、空凭据。`manual_query` 可取 `none`（默认）、`sub2api` 或 `newapi`。百炼余额默认关闭，腾讯和火山引擎默认开启。`glm_query` 可取 `balance`（默认）或 `plan`。保留显式 false，不升级格式或回写已有文件。查询设置不附加到模型执行快照。
- 侧栏跟随当前模型。窗口可见且仪表活动时每分钟读取，成功数据缓存五分钟；手动刷新绕过缓存。展示、语言与字号变化不触发网络查询。临时失败通常保留同一上下文的成功数据。百炼和千问 AI 查询失败时清空对应读数。请求去重、有界缓存、响应上限 1 MiB；普通接口限时 15 秒，百炼完整链路限时 30 秒。
- 同时最多执行 32 项接口查询。本地限流提示独立于供应商错误，切换语言时仍可显示，实际查询结束后清除。跳过刷新不会覆盖配置提示、增加失败次数或缩短失败后的等待时间。没有失败记录的跳过项可在下次读取时重试。空闲缓存按最近使用顺序保留最多 32 项。仍在读取的条目不占用空闲名额，包括已完成但还在等待另一项结果的条目。
- 模型配置或凭据变化使旧上下文失效；关闭显示、恢复数据和退出会取消相关工作，包括一个并行请求失败后的其他请求；恢复期间尚在加载配置的旧请求不会再启动网络查询，迟到结果不能发布到新上下文。查询不持有应用数据锁等待网络。临时令牌和读数仅在内存，不需要持久化用量数据库。
- 模型 Key 环境变量缺失时，仅依赖该 Key 的查询提示配置错误。腾讯、火山引擎和已开启的阿里云余额查询继续使用各自凭据。

## 厂商范围

| 厂商 | 查询及显示边界 |
| --- | --- |
| MiniMax | [国内](https://platform.minimax.cn/docs/m-plan/usage-rules) `api.minimax.cn` 和[国际](https://platform.minimax.io/docs/m-plan/usage-rules.md) `api.minimax.io` 使用订阅 Key 请求 `GET /backend/account/token_plan/remains_percent`。读取 `general` 中 5 小时与周窗口的总量和已用百分数字符串。状态 1 显示总量减已用，2 显示耗尽，3 跳过。圆环以实际总量为分母，总量不等于 100% 时在详情并列显示剩余和总量。重置时间仅适用于对应窗口。 |
| GLM／Z.ai | 国内[通用地址](https://docs.bigmodel.cn/cn/coding-plan/notice/api-key-management) `/api/anthropic`、`/api/v1` 按 `glm_query` 查账户余额或套餐。`/api/paas/v4` 固定查国内余额，`/api/coding/paas/v4` 固定查套餐。查询路径分别为 `/api/biz/account/query-customer-account-report`、`/api/monitor/usage/quota/limit`，Authorization 直接传 Key。国际普通 API 不支持。查询不影响计费，不代表符合[套餐使用条件](https://docs.bigmodel.cn/cn/coding-plan/faq)。 |
| DeepSeek | `/user/balance`，按币种分别显示可用余额。 |
| Moonshot | `/v1/users/me/balance`，中国站 CNY、国际站 USD，可用余额不自行由分项补算。 |
| Kimi Code | [会员接入](https://www.kimi.com/help/kimi-code/models)使用国内 `api.kimi.com` 或海外 `api.kimi.ai`。以当前模型的 Bearer Key 在同站查询 `GET /coding/v1/usages`，显示账户共享额度。 |
| MiMo | `/v1/platform/balance` 使用整数分扣除冻结金额。[日用量](https://mimo.mi.com/docs/zh-CN/api/asset/consumption-get) `/v1/platform/usage/daily` 按 UTC 当天查询，使用百万分之一货币单位分币种汇总模型与插件消费，保留模型 Token 总量。脱敏 Key 不用于归属判断。中国、新加坡、欧洲套餐仅在同地域查询 `/v1/platform/token_plan`。 |
| StepFun | 普通 API 通过 [`/v1/accounts`](https://platform.stepfun.com/docs/zh/api-reference/accounts/get) 显示账户可用余额。Step Plan 通过 [`/step_plan/v1/usage`](https://platform.stepfun.com/docs/zh/step-plan/usage) 查询账户套餐，按来源分别显示剩余 Credit 比例、重置与到期时间。两个接口都使用当前模型的 Bearer Key。 |
| OpenRouter | 使用同一 Bearer Key 分别查询 `/api/v1/key` 的当前 Key 额度和消费、[`/api/v1/credits`](https://openrouter.ai/docs/api/api-reference/credits/get-remaining-credits) 的账户已购积分与消费之差。组织账户查询受权限限制，不额外索取管理凭据。 |
| Vercel AI Gateway | 使用模型 Key 请求 [`/v1/credits`](https://vercel.com/docs/ai-gateway/sdks-and-apis/rest-api#check-credit-balance)，分别显示团队余额、[Token Pass](https://vercel.com/docs/ai-gateway/token-pass) 剩余额度和可选的 5 小时窗口余量，单位为美元。无套餐时隐藏套餐行，详情保留累计消费。套餐余额为 `null` 时提示暂不可读。 |
| Synthetic | OpenAI 和 Anthropic 模板用同一模型 Key 查询 [`/v2/quotas`](https://dev.synthetic.new/docs/synthetic/quotas)。通过 `subscription.limit` 和 `subscription.requests` 计算剩余请求额度，按 `renewsAt` 显示重置时间。 |
| Polza AI | 同一模型 Key 通过 Bearer 读取[账户可用余额](https://polza.ai/docs/api-reference/other/balance-v2)和[密钥限额](https://polza.ai/docs/api-reference/other/key)。账户余额使用 `available`。密钥无上限时显示今日消费。金额单位为卢布。 |
| NanoGPT | 模型 Key 以 `x-api-key` 调用 [POST /api/check-balance](https://docs.nano-gpt.com/api-reference/endpoint/check-balance)，以 Bearer 读取[套餐](https://docs.nano-gpt.com/api-reference/endpoint/subscription-usage)和[当日消费](https://docs.nano-gpt.com/api-reference/endpoint/usage)。美元与 Nano 分开，日、周输入和试用 Token 按实际窗口显示，降级计数显示未知。消费只统计当前 Key 自 UTC 零点起的 `netCostUsd`。`/api`、`/api/v1` 优先显示余额，`/api/subscription/v1` 优先显示套餐额度。切换入口复用同一供应商、同一 Key 的查询缓存，详情保留全部读数。 |
| Sub2API | [用量接口](#sub2api)仅供手动选择。使用模型 Key 查询钱包、密钥额度或订阅套餐，以及今日和累计用量。 |
| New API | 手动选择后使用模型 Key 查询[计费额度](#new-api)，显示剩余、总额、已用及可选的密钥到期时间。 |
| 腾讯 | 普通 TokenHub 查询广州或新加坡当月用量，历史与当天统计区间不重叠。Token Plan 查询广州、新加坡的个人版套餐，新加坡另查企业版。Coding Plan 仅查云账户余额。“显示余额”默认开启，关闭后保留用量与套餐请求，仅余额地址隐藏仪表。 |
| 火山引擎 | 北京方舟按量入口查询近七天账户推理用量，个人版 Agent Plan 查询 AFP 额度，个人版 Coding Plan 查询订阅状态。云账户可用余额独立查询。 |
| 百炼、千问 AI | 下述百炼 RAM AccessKey 直接 HTTP 链路，支持个人套餐、当前模型免费额度和完整匹配 Key 近七天的在线 Token 总量。 |

MiMo 按量账户的余额与日用量、OpenRouter 的密钥额度与账户积分、Polza AI 的余额与密钥额度、NanoGPT 的余额与套餐额度及当日消费，均按接口独立缓存、刷新、重试和取消。单项临时失败时保留同一上下文的上次成功读数，详情标明失败项、原因及缓存时间。认证失败或权限不足时只清除对应项。MiMo 和 NanoGPT 的日用量缓存按 UTC 日期隔离。

侧栏用量和“设置”共用底部一行。与[输入框统计](UI_CONVENTIONS.md#输入框底部统计)共用详情卡片。悬停或键盘聚焦可预览，点击或按 Enter 固定后可选择和复制文字。再次点击、点击外部或按 Esc 关闭。卡片左上角使用模型选择器中当前供应商的图标，变更图标不影响查询缓存。右上角可刷新，凭据问题时保留配置入口。固定期间自动更新读数，切换模型关闭卡片。查看详情和改变侧栏宽度均不触发查询。

侧栏只显示一组读数，不单独保存布局偏好。侧栏省略“密钥”前缀，保留币种和周期。所有供应商的侧栏金额最多显示两位小数，不补零。非零金额舍入为零时用 `<0.01` 或 `>-0.01` 区分微小余额和欠款。详情卡片及无障碍名称保留原标签和精度。首次读取或切换模型时显示旋转加载图标。加载图标和详情刷新按钮遵循[共享控件规则](UI_CONVENTIONS.md#共享控件)，查询期间始终旋转。刷新同一模型时保留已有读数。`!` 提示异常，有缓存时在错误信息或详情中标明缓存时间。

- 按量优先显示余额，空间不足先隐藏“设置”文字。多币种余额放不下时，按接口顺序保留能完整显示的第一项，详情仍列出全部币种。取得有效余额（含零值）时，其他用量、消费和密钥统计的查询错误仅作为详情中的灰色提示，失败项按原规则重试。火山引擎、MiMo、OpenRouter、Polza AI 和 NanoGPT 的按量入口共用各自的查询凭据，余额有效时，附加接口拒绝访问只提示对应项未获授权，不要求重新配置。余额刷新失败时的旧读数不能消除告警。余额不足和套餐异常仍提示。没有余额时按可用信息显示密钥额度、消费或缩写 Token 数。不把无总量的读数画成比例。
- 套餐用 20px 单环显示详情中第一项有剩余比例的额度，中心为灰色小菱形。多周期按短到长排列，独立套餐按供应商顺序排列。圆环默认灰色，剩余不足 20% 用警告色，不足 10% 用危险色。余额放在环左侧，空间不足先隐藏余额。腾讯 Token Plan 返回用尽、停用等不可用状态或火山 Coding Plan 到期时显示 `!`，没有可用圆环时优先保留状态文字。
- 详情保留余额、各项剩余额度、重置和到期时间、消费及 Token 总量。有剩余比例时，在数值下方用 4px 进度条显示该比例，零额度保留空轨道。套餐进度条和数值沿用圆环的告警阈值，包括仅在详情中显示的套餐。OpenRouter、Polza AI、Sub2API 的密钥额度和 New API 的计费额度有正数上限时显示剩余比例，进度条不使用套餐告警色。省略账户身份、资金拆分、逐次调用和缓存明细、正常状态与例行刷新时间。缺少读数时保留仪表入口，实际为零的读数仍显示。百炼和千问 AI 套餐未返回额度时，详情保留提示，即使同时显示云账户余额。

查询出错后手动刷新可直接重试，无需等待自动重试间隔。重试期间详情用“正在重新查询…”替换旧错误，并保留已有读数。没有读数时侧栏显示加载图标。连接建立超时与整次查询超时分别提示，成功后清除错误。

接口未返回的字段不补造，不跨币种求和，不在本地重置到期额度。

Kimi Code 用量查询参考[官方客户端实现](https://github.com/MoonshotAI/kimi-code/blob/main/packages/account/src/managed-usage.ts)。从 `usages` 独立读取 `limit_5h`、`limit_7d`、`limit_month_total`，按 `1 - used_ratio` 显示剩余比例。跳过比例缺失或无效的周期，无可识别周期时报错。重置时间 `reset_time` 缺失或无效时仍显示比例。未使用网页登录凭据或 CLI 登录状态。

针对[部分账户已用比例误报为零](https://github.com/MoonshotAI/kimi-code/issues/3908)，仅在同一响应已有对应周期且重置时间相差不足两秒时，用 300 分钟的 `limits[].detail` 或周额度的 `usage` 核对零值。计数须满足 `0 < used <= limit`。额度耗尽时接口可能省略 `remaining`，提供时须等于 `limit - used`。

Step Plan 使用 v1 快照的 `quota.credit_buckets`。用整数字符串计算总量和剩余量，进度为剩余量除以总量。总量为零时只显示数量。额度到期和订阅到期分别读取。当前不可调用时提示受限，`no_active_subscription` 显示“暂无有效套餐”，不沿用上一份套餐读数。快照不提供单个 Key 的调用明细。

## 手动选择查询类型

- 已识别地址优先使用内置查询。未识别地址默认不查询，手动选择类型并保存时开启显示，取消勾选只暂停查询。切换到其他部署或已知供应商时清除手动选择，等价的末尾斜杠和 `/v1` 调整保留选择。不会自动探测或请求管理接口。
- 两种类型都以模型 Key 做 Bearer 鉴权，沿用统一请求链路。保留原始协议、主机、端口及部署前缀，末尾已有 `/v1` 时不重复追加。不复制查询串、片段或 URL 凭据，不按供应商别名改写域名。

### New API

- 并行读取 [New API 计费接口](https://github.com/QuantumNous/new-api/blob/276da3bd240f31dd90aad57a8f4e18cbc7b13d68/router/dashboard.go#L9-L20) 的 `GET /v1/dashboard/billing/subscription` 和 `GET /v1/dashboard/billing/usage`。两项共用超时、取消和缓存，成功后成对更新。单项临时失败时只沿用上次完整读数，鉴权失败清除读数。
- 按[上游计算规则](https://github.com/QuantumNous/new-api/blob/276da3bd240f31dd90aad57a8f4e18cbc7b13d68/controller/billing.go#L10-L110)，已用为 `total_usage / 100`，剩余为 `hard_limit_usd` 减去已用，最低显示零。站点决定额度单位及统计范围，不能据字段名假定为美元或账户余额。上限为无限密钥占位值 `100000000` 时只显示已用量。正数 `access_until` 按 Unix 秒显示密钥到期时间。
- 还原已用量时，仅在乘回 100 能精确复现接口读数时消除换算产生的浮点误差。用十进制金额相减后再按侧栏规则显示，保留真实的微小余额。

### Sub2API

- 查询 `GET /v1/usage`。
- 密钥额度优先使用接口报告的剩余值。仅当剩余值缺失或与上限减已用的浮点结果完全相同时，按十进制重新计算，避免详情出现多余尾数。
- 按[上游 Usage 及相关函数](https://github.com/Wei-Shaw/sub2api/blob/73c6954c498473e98a166d2143d5653dae8458d3/backend/internal/handler/gateway_handler.go#L1938-L2254)处理直接返回的 JSON。`quota_limited` 读取 `quota`、`rate_limits` 的 5h、1d、7d 窗口、可选重置时间和密钥到期时间。密钥额度只用中性进度条。
- `unrestricted` 只将 `balance` 作为钱包余额。订阅按日、周、月的美元上限和已用金额计算剩余比例，圆环使用最短有效周期。顶层 `remaining` 不是钱包余额，订阅无限额时为 `-1`。服务端仅返回套餐名时保留缺少额度的提示。
- 详情按当前 Key 汇总 `usage.today`、`usage.total` 的 Token、请求数及实际消费 `actual_cost`。不从 `cost` 推算实际扣费。模拟响应覆盖不同计费模式，未使用真实站点或密钥验证。

## 火山引擎账户与个人套餐

仅匹配 `https://ark.cn-beijing.volces.com` 下的模板路径。使用单独的 AccessKeyID 和 SecretAccessKey 对固定 OpenAPI 请求做 [V4 签名](https://docs.volcengine.com/docs/ark/base-url-and-authentication?lang=zh)。不使用模型 Key，不核对模型所属账户。余额与方舟请求独立缓存、刷新、取消和提示错误。关闭“显示余额”后保留方舟查询。

- [QueryBalanceAcct](https://docs.volcengine.com/docs/billing-center/query-balance-acct-query-user-account-balance-information?lang=zh) 使用 `open.volcengineapi.com`，服务 `billing`，版本 `2022-01-01`。显示账户可用余额 `AvailableBalance`。以下三个请求使用 `ark.cn-beijing.volcengineapi.com`，服务 `ark`，版本 `2024-01-01`。
- `/api/v3` 和 `/api/compatible` 用 [GetInferenceUsage](https://docs.volcengine.com/docs/ark/get-inference-usage-api?lang=zh) 按北京时间取含今天的七个自然日。按 `Fields` 定位列，核对 `DataCount` 和行宽，汇总 `TotalTokens`。无记录时接口可能省略 `Data`。账户统计跨模型、跨 Key，不推算消费金额。
- `/api/plan/v3` 和 `/api/plan` 用 [GetAFPUsage](https://docs.volcengine.com/docs/ark/get-afp-usage-api?lang=zh) 按[文本生成的套餐限制](https://docs.volcengine.com/docs/ark/agent-plan-personal-plan-overview?lang=zh)仅显示 5 小时、周、月三个窗口，忽略 `AFPDaily`。剩余比例为 `max(0, 1 - Used / Quota)`。重置时间为毫秒，未开始的窗口可返回 `-1`。重置时间缺失或无效时仅隐藏该时间，保留额度。档位为空且三个文本窗口总量和已用量全为零时显示暂无有效套餐。
- `/api/coding/v3` 和 `/api/coding` 用 [GetPersonalPlan](https://docs.volcengine.com/docs/ark/get-personal-plan-api?lang=zh) 查询 `CodingPlan` 的档位、状态和到期时间。仅按业务码 `ResourceNotFound.Plan` 识别无订阅，普通 404 仍报错。不把按量推理数据用于估算套餐剩余额度。

个人版 Agent Plan 三种协议共用 [ListArkAgentPlanModel](https://docs.volcengine.com/docs/ark/list-ark-agent-plan-model-api?lang=zh)，以同一组访问密钥签名请求固定地址，指定 `Edition=personal`。仅取 `Result.Datas[].ModelID`，沿用列表去重规则，不推断模型是否可用。模型列表缓存按地址和查询凭据的组合散列隔离。关闭用量显示不影响手动获取列表，模型调用仍使用专属 API Key。

使用获准的访问密钥实测余额、推理用量空记录、个人套餐未开通状态、已购 Agent Plan 四个额度窗口及个人版模型列表。非空推理用量、已购 Coding Plan 和部分接口失败使用隔离模拟数据验证。未验证团队版。

## 腾讯云账户与套餐

按入口显示 `Tencent TokenHub`、`Tencent Token Plan` 或 `Tencent Cloud`。查询范围由 SecretId／SecretKey 和地域决定，未与模型 API Key 核对。云账户余额单独调用 `DescribeAccountBalance`，开启时排在首位。TokenHub 的[用量查询](https://cloud.tencent.com/document/api/1823/132340)返回 OperationDenied.WorkspaceRootOnly 时提示主账号限制。余额和月用量并行时，两项共用 12 秒的请求时限，先于 15 秒的总时限结束。一项超时仍保留另一项的完整结果，月用量分段缺失时不显示部分合计。

广州和新加坡分别使用 `ap-guangzhou` 和 `ap-singapore`。套餐入口调用[个人套餐详情](https://cloud.tencent.com/document/api/1823/140967)查询通用版和 Hy 版。新加坡入口 `tokenhub-intl.tencentmaas.com` 还按页读取[企业套餐列表](https://cloud.tencent.com/document/api/1823/132269)，按 TeamId 区分套餐。优先使用列表的 [PackageInfo](https://cloud.tencent.com/document/api/1823/132279)，启用中的套餐缺少额度时按 TeamId 读取[详情](https://cloud.tencent.com/document/api/1823/132270)。专业套餐以积分计量，轻享套餐以 Token 计量。只展示账户套餐剩余额度，不查询或推算单个 Key 的份额。

企业套餐仅在 `Status=enable` 且处于有效期内时显示剩余额度。`StopReason` 缺失、为空、为 `NORMAL` 或 `none` 均表示没有停用原因，其他非空值按对应原因或停用状态显示。

企业套餐分页或单项查询失败时，保留本次已取得的其他有效套餐并提示错误。限流或超时后停止补查详情，继续显示列表中已有完整额度或停用状态的套餐。

## 百炼 HTTP 链路

百炼和千问 AI 是独立模板，各自保存凭据和显示偏好，按当前 Base URL 显示品牌。[千问 AI 北京地域](https://platform.qianwenai.com/docs/developer-guides/getting-started/regions)的按量入口 `maas.qianwenaiapi.com`、`cn-beijing.maas.qianwenaiapi.com` 和套餐入口 `token-plan.maas.qianwenaiapi.com` 复用此链路，仅匹配 HTTPS 下的 `/compatible-mode/v1` 和 `/apps/anthropic`。同类入口互换保留用量开关。RAM 凭据仅用于阿里云管理接口。

参照[官方鉴权说明](https://help.aliyun.com/zh/model-studio/cli/installation)与[官方 CLI 协议实现](https://github.com/modelstudioai/cli)，独立实现 HTTP 请求，不安装、运行或读取 `bl`。

1. ACS3-HMAC-SHA256 签名请求 `POST https://modelstudio.cn-beijing.aliyuncs.com/modelstudio/cli/generateAccessToken`，Action `GenerateCLIAccessToken`、Version `2026-02-10`，空正文、空查询串。返回 `cliAccessToken`；未提供有效期时只在内存缓存五分钟。并发换令牌合并，`NotLogined` 最多换令牌重试一次。
2. 使用 Bearer 令牌请求 `POST https://bailian-cs.console.aliyun.com/cli/api.json?action=BroadScopeAspnGateway&product=sfm_bailian&api=<接口名>`。表单 `region=cn-beijing`，`params={Api,V:"1.0",Data:{...}}`；`cornerstoneParam` 使用 `protocol: V2`、`console: ONE_CONSOLE`、`productCode: p_efm`、`switchUserType: 3`、`consoleSite: BAILIAN_ALIYUN`。
3. 逐层检查 `success`、`failed`、`successResponse`、`ret`，HTTP 200 不能当作业务成功。错误仅返回本地分类文案，不展示完整响应、令牌或 Key。

| 查询 | 接口与关键参数 |
| --- | --- |
| 身份 | `zeldaEasy.cornerstone-portal.cs-console.loginInfo`；每次实际查询前后核对 uid／parentUid。RAM uid 不等同于主账户 uid。 |
| 套餐 Key | `zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/api-keys/getKeyByUid`，校验已观察到的充分长度脱敏首尾。 |
| 套餐读数 | 同前缀 `/usage`、`/subscription`；订阅参数 `queryInstanceInfoRequest: {}`。按实际 `per<数量><Hour|Day|Week|Month>Percentage/ResetTime` 解析，Percentage 为 0～1 已用比例，超额剩余钳制为零。 |
| 普通 Key | `zeldaEasy.bailian-dash-workspace.api-key.listApiKeys4Agent` 分页；候选再通过 `.getApiKey` 完整匹配。返回仍脱敏时不能视为匹配。 |
| 免费额度 | `zeldaEasy.bailian-commerce.freeTrial.queryFreeTierQuota`，`queryFreeTierQuotaRequest: {models:[模型名]}`；读取 `freeTierQuotas`，`UNKNOWN` 不显示成零。 |
| Key 统计 | 使用同一 RAM 凭据独立签名请求 `GET https://modelstudio.cn-beijing.aliyuncs.com/modelstudio/model-usage/overview`，Action `GetModelUsageOverview`、Version `2026-02-10`。查询串按参数名排序并进行 RFC 3986 编码，签名和请求共用同一串。 |

[用量概览](https://help.aliyun.com/zh/model-studio/cli/usage-quota)按北京时间取含当前小时在内的最近 168 个小时段，`granularity=HOUR`，`timePeriod` 的起止小时均计入。只查询完整匹配的 `API_KEY_ID`、对应 `WORKSPACE_ID` 和 `INFERENCE_TYPE=online`，覆盖该 Key 下的所有模型。按 `AMOUNT_TYPE` 分组，只读取 `TOKEN` 总量。

普通 Key 的免费额度和在线用量并行请求，单项最长 15 秒。完成 Key 匹配后，先从剩余查询时间中为最终账户核对预留 3 秒，剩余不足 6 秒时预留一半。请求失败或数据无效只清除对应读数，保留另一项本次成功的结果。身份变化或核对失败时丢弃两项读数。余额查询独立处理。

用量设置直接显示两段授权说明，按用户指定列出 `AliyunTokenPlanReadOnlyAccess`、`AliyunBSSReadOnlyAccess`、`AliyunModelStudioFullAccess` 三项 RAM 系统策略；其中 `AliyunModelStudioFullAccess` 的[官方内容](https://help.aliyun.com/zh/ram/developer-reference/aliyunmodelstudiofullaccess)包含 `modelstudio:*`。`GenerateCLIAccessToken` 是 API 操作名，不是系统策略名。在百炼“账号管理”中添加 RAM 用户后，进入“权限管理 → 添加权限 → 选择业务空间”，同时勾选“智能体-操作”和“API-Key”两项权限，无需额外添加“订阅套餐”。用户步骤见[中文手册](../data/help/USER_GUIDE.zh-CN.md#百炼-ram-授权与查询排障)和[英文手册](../data/help/USER_GUIDE.en.md#bailian-ram-authorization-and-query-troubleshooting)。不自动修改授权。

2026-11-24 单项 RAM 系统策略复验：用户确认新测试用户仅保留 `AliyunModelStudioFullAccess` 后，使用该用户凭据独立查询，换令牌、身份、套餐 Key、用量、订阅均成功，成功返回月额度剩余、订阅状态 VALID。验证范围为该用户既有百炼业务授权下的个人套餐接口链路；未使用本机模型 Key 做匹配，也未复测普通 Key 链路。该策略属于模型服务管理权限，更小的自定义权限组合未验证。

本机只读验证了百炼普通 Key 的调用、Token 和图片数量，并核对过不同上下文长度分档的缓存读取。千问 AI 使用同一查询链路。未验证最小 RAM 权限组合、主账号身份、国际站及团队版。账单不在实现范围。

## 阿里云账户余额

百炼用量设置的“显示余额”默认关闭；开启后通过同一组 RAM AccessKey 独立调用 `https://business.aliyuncs.com/` 的 `QueryAccountBalance`（2017-12-14，RPC HMAC-SHA1 签名）。使用 `AliyunBSSReadOnlyAccess`，不依赖百炼临时令牌或模型 Key 匹配。只显示 `AvailableCashAmount` 现金余额，侧栏人民币使用“￥”，详情标明币种。

余额与用量请求分别校验、报告失败，成功项保留。余额限时 15 秒，并行时用量限时 25 秒，仍受整体 30 秒及取消信号控制；关闭余额或更换凭据立即废弃旧缓存与请求。配置恢复和执行快照边界沿用现有 models usage 处理。

2026-11-24 使用新增查询实现及用户授权的 RAM 凭据完成真实只读查询：成功返回现金余额、可用额度与信用额度，具体读数不写入公开文档。凭据未写入文件；此验收仅覆盖该账户余额接口，不代表其他站点或账单验证。

## 配置与验证

经用户明确要求，新功能只读取 `models.json` 的供应商用量设置，不接续旧插件的开关、凭据或显示偏好；专用迁移、修复和保全逻辑已移除。缺失新设置时采用默认值，已有新设置继续有效。旧插件文件存在或损坏均不影响启动、模型配置修复与备份恢复，不生成转换标记或专用原件副本。旧 `plugins/_system` 代码原样保留且不再加载、覆盖或清理；通用插件 widget 与用户插件保持可用。

Vercel AI Gateway、Synthetic、Polza AI 和 NanoGPT 的用量展示按官方文档和模拟响应验证，未使用真实订阅密钥验收。ZenMux 需要管理密钥，ProxyAPI 默认未授予查询余额权限，二者只提供模型模板。

行为测试位于 `src/main/usage/`、`src/shared/usageMeter.test.ts` 及现有模型修复／备份测试；Windows 原生界面检查使用 `npm run test:e2e -- --usage-only`，隔离数据与受控 HTTP 响应，截图位于忽略的 `tmp/native-usage/`。真实接口验证只证明上述账户与范围，不等同于所有厂商、跨平台或公开发布验收。

## 退役插件复审

- 仓库中已无旧插件清单、后台、HTML 生成器、图标和独立语言包；新查询链路仅使用模型配置、原生 IPC 与 React 组件，不导入插件宿主、不启动子进程或读取 CLI 配置。
- `data/plugins/README.md` 和通用插件 widget 仍属于插件系统，支持既有用户插件；共享排版和自适应文字组件不是旧用量插件的业务依赖。
- 无旧用量插件的兼容模块或数据读取入口；已有磁盘文件不参与新功能，不自动删除用户文件。
- 百炼 Token Plan 的 Anthropic 路径与随包模板统一为 `/apps/anthropic`；回归覆盖全部六个百炼模板。缓存只按当前厂商需要的凭据区分，不保存重复的供应商配置副本。
