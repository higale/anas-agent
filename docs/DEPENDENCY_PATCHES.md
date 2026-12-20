# 依赖补丁

补丁位于 [patches/](../patches)，修改锁文件指定版本的发布代码，ESM 与 CommonJS 同时覆盖。

## 当前补丁

| 依赖版本 | 修复范围 | 回归入口 |
| --- | --- | --- |
| `@modelcontextprotocol/sdk@1.32.2` | stdio 分块接收大响应时阻塞主进程 | [缓冲区测试](../src/mcp/stdioBuffer.test.ts)、[会话测试](../src/mcp/session.test.ts) |
| `@radix-ui/react-dismissable-layer@1.2.1` | 嵌套弹层的 Escape 分发 | [项目预览 E2E](../scripts/electron-project-previews.cjs) |
| `openai@7.5.0` | 允许模型客户端在初始化前关闭环境请求头解析 | [模型请求头隔离测试](../src/providers/openAiClient.test.ts) |

### MCP stdio 分块接收

SDK 的 `ReadBuffer` 每收到一块就拼接此前的所有字节，再从头查找换行符。补丁按块保存未读数据，合并零碎写入，只扫描新增字节。跨块消息在收到换行符后一次拼接并解码，保留 UTF-8、CRLF、多条消息及解析失败后的读取行为。未读字节仍受[原有接收上限](RESOURCE_CONFIGURATION.md#mcp-配置与连接)约束。

### 嵌套弹层的 Escape

Radix 原实现按渲染时的最高层状态管理 Escape 监听，嵌套弹层显示后、effect 更新前，底层监听仍可能关闭项目设置并丢失草稿。补丁在键盘事件发生时查询 Radix 的当前层集合，只允许最高层处理 Escape；焦点和弹窗生命周期仍由 Radix 管理。

2026-12-02 核对官方 `1.2.1` 的 ESM 和 CommonJS 发布代码，两者仍按渲染时的最高层状态注册监听，尚未包含这项修复。未打补丁的目标版本通过了本次项目预览回归，但单次通过不能排除该时序问题；升级后继续维护此补丁。

### OpenAI 环境请求头

SDK 在构造时解析 `OPENAI_CUSTOM_HEADERS`。无效请求头会阻止客户端初始化，有效请求头可能覆盖所选密钥。补丁增加 `useCustomHeadersFromEnv` 选项，只有显式传入 `false` 才跳过读取。Anas 的 Chat Completions 和 Responses 客户端均关闭此选项，保留显式请求头，不修改进程环境。

## 安装与升级

`npm ci` 的 postinstall 首先执行 `npm run apply:patches`，随后准备 Electron 和原生模块。`dev`、`build`、`preview` 和 `test` 也在启动前执行同一命令，确保拉取代码后复用已有依赖时仍会应用新增补丁。覆盖率测试、DOM 测试和两种编码评测共用 `test` 入口，真实供应商评测在加载模型前完成补丁应用。补丁失败即中止当前命令。依赖版本变化时仍须重新执行 `npm ci`。编码评测的源码指纹包含补丁文件。

升级相关依赖时，先用未应用补丁的目标版本运行对应回归，确认哪些修复已进入上游。删除已不需要的补丁；仍需修复的部分按目标版本重新生成并检查，不能忽略补丁失败或强行套用旧差异。当前本地生成命令：

```sh
npx patch-package @modelcontextprotocol/sdk
npx patch-package @radix-ui/react-dismissable-layer
npx patch-package openai
```

生成后验证干净安装、相关测试和构建。项目预览测试由 `npm run test:e2e` 调用；补丁版本必须与锁文件中实际安装版本一致。
