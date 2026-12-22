# Anas — 本地桌面 AI Agent

[简体中文](README.md) · [English](README.en.md)

可用安装包见 [GitHub Releases](https://github.com/higale/anas-agent/releases)，当前验证范围见[交接文档](docs/HANDOFF.md)。

**自 6.0.0 起，不兼容此前的数据。** 所有数据升级代码已移除，包括会话 v3 → v4。从 6.0.0 之前的版本切换时，请从空数据目录开始，重新配置并导入资源；旧配置、任务和整包备份不迁移。详见[6.0.0 数据说明](data/help/UPGRADE_TO_6.zh-CN.md)。

Anas 是本地桌面 AI Agent，支持多模型、项目、工具、技能和子 Agent。每个项目可以选择自己的工作目录、上下文和能力。配置与会话保存在本地；请求模型时，会将任务所需的内容发送给所选模型供应商。

[下载](https://github.com/higale/anas-agent/releases) · [GitHub](https://github.com/higale/anas-agent) · [MIT 协议](LICENSE) · [参与贡献](CONTRIBUTING.md)

![Anas 界面：项目列表、对话与用量仪表](docs/images/anas.zh-CN.png)

## 功能

- 接入 OpenAI 兼容和 Anthropic 兼容的模型服务，支持流式回复与上下文压缩。
- 按项目管理对话、工作目录和能力，为子 Agent 配置独立的模型与工具；项目技能支持自定义目录，按来源分组并可直接打开目录。
- 使用文件、图片、网络、记忆和命令工具，通过 MCP、自定义工具包和 Skills 扩展能力。
- 在“网络访问”中选择多个搜索引擎。默认开启 Firecrawl 和 AnySearch，支持免 API Key 限额搜索。缺少必填配置的引擎不会提供给模型。
- 支持文本、图片附件和语音输入输出。内置文件工具可将 PDF、DOCX、PPTX 离线转为 Markdown 并导出图片，无需安装 Python。
- 在右侧工作区或独立窗口中查看子 Agent、帮助、文件差异和插件页面。
- 通过插件扩展界面、工具和技能；模型设置内置用量信息，可查看受支持供应商的额度或余额。
- 提供工具执行权限控制、本地数据备份、恢复与启动故障恢复。

## 下载与开始使用

1. 从 [GitHub Releases](https://github.com/higale/anas-agent/releases) 下载适合平台的版本。Windows 解压后运行 `Anas/Anas.exe`，保留完整文件夹；macOS 选择对应芯片架构的 DMG，将 Anas 拖入“应用程序”后启动。
2. 在“设置 > 模型”中添加模型供应商，填写 API 地址和密钥，并配置要使用的模型。应用不内置模型服务凭据。
3. 新建对话或项目，在输入框下方选择模型，根据任务需要配置工作目录与权限模式。

### 打开下载的 macOS 应用

macOS 首次启动若提示无法验证开发者，可在“系统设置 > 隐私与安全”中选择“仍要打开”。其他启动问题见[用户指南](data/help/USER_GUIDE.zh-CN.md#打开下载的-macos-应用)。

## 插件

在“设置 > 插件”中安装插件 ZIP，也可拖入 ZIP、插件目录或 `PLUGIN.json`。插件可提供侧边页面、独立窗口、工具、技能及提示词，并按项目选择是否启用。

插件安装与管理见[用户指南](data/help/USER_GUIDE.zh-CN.md#插件)，开发插件见[接口文档](docs/PLUGINS.md)和[示例](data/examples/plugins/README.md)。

## 用量信息

在模型设置的 API Key 行开启“显示用量信息”，查看当前供应商的额度、余额或消费数据，支持紧凑／详细显示与刷新。按 API 地址判断支持情况，不支持时关闭并禁用；腾讯、百炼和千问 AI 在旁边配置查询凭据。功能已内置，无需用量仪表插件或百炼 CLI。支持范围见[用户指南](data/help/USER_GUIDE.zh-CN.md#用量信息)。

百炼和千问 AI 的 RAM 子账号添加、授权及常见错误见[配置指南](data/help/USER_GUIDE.zh-CN.md#百炼-ram-授权与查询排障)。

## 本地数据

默认数据目录为 `~/.anas/`。可通过 `--data-dir <路径>` 指定其他目录；项目源码目录与应用数据相互独立。应用支持备份与恢复，项目源文件夹和外部引用的技能需另行备份。目录位置、内容及备份范围见[用户指南](data/help/USER_GUIDE.zh-CN.md#本地数据与备份)。

## 文档

- 用户指南：[English](data/help/USER_GUIDE.en.md) · [中文](data/help/USER_GUIDE.zh-CN.md)
- Agent Skills：[English](data/help/AGENT_SKILLS.en.md) · [中文](data/help/AGENT_SKILLS.zh-CN.md)
- [编码模式与项目规则](docs/CODING_MODE.md)
- [自定义工具包](docs/CUSTOM_TOOLS.md)
- [插件开发](docs/PLUGINS.md)
- [插件示例](data/examples/plugins/README.md)
- [当前状态存储](docs/CURRENT_STATE_STORAGE.md)
- [安全与审批模型](docs/SECURITY_MODEL.md)
- [依赖补丁](docs/DEPENDENCY_PATCHES.md)
- [编程能力评估](docs/CODING_EVALUATION.md)
- [开发规则](AGENTS.md)

应用的“帮助”菜单会在右侧工作区打开内置指南，提供目录并保存阅读位置。

## 开发

使用 Node.js 24、npm 和 Git，在目标操作系统上安装依赖：

```bash
npm ci
npm run dev
```

开发环境、测试与本地打包见[贡献指南](CONTRIBUTING.md)，项目约定见 [AGENTS.md](AGENTS.md)，发布流程见[源码快照发布](docs/SOURCE_PUBLISHING.md)。

## 开源协议

Anas 使用 [MIT 协议](LICENSE)，版权归 © 2026 gale 所有。第三方组件保留各自的协议，详见[第三方声明](THIRD_PARTY_NOTICES.md)。
