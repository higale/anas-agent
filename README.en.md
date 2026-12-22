# Anas — Local Desktop AI Agent

[简体中文](README.md) · [English](README.en.md)

See [GitHub Releases](https://github.com/higale/anas-agent/releases) for available packages and the [handoff document](docs/HANDOFF.md) for validation coverage.

**Version 6.0.0 and later do not support data from versions before 6.0.0.** All data upgrade code has been removed, including conversation v3 → v4. When switching from a version before 6.0.0, start with an empty data directory, configure the application again, and import resource packages. Previous settings, tasks, and full backups are not migrated. See the [6.0.0 data guide](data/help/UPGRADE_TO_6.en.md).

Anas is a local desktop AI agent with support for multiple models, projects, tools, skills, and subagents. Each project can choose its working folders, context, and capabilities. Configuration and conversations are stored locally; model requests send the required task content to the selected provider.

[Download](https://github.com/higale/anas-agent/releases) · [GitHub](https://github.com/higale/anas-agent) · [MIT License](LICENSE) · [Contributing](CONTRIBUTING.md)

![Anas interface with projects, a conversation, and the Usage Meter](docs/images/anas.en.png)

## Features

- Connect to OpenAI-compatible and Anthropic-compatible model services, with streamed replies and context compression.
- Organize conversations, working folders, and capabilities by project; configure separate models and tools for subagents. Add custom project skill directories, browse skills by source, and open their directories directly.
- Use file, image, network, memory, and command tools, and extend capabilities through MCP, custom tool packages, and Skills.
- Select multiple search engines under **Network access**. Firecrawl and AnySearch are enabled by default and support limited searches without an API key. Engines with missing required settings are unavailable to the model.
- Attach text and images and use speech input and output. The built-in file tool converts PDF, DOCX, and PPTX to Markdown offline and exports embedded images without requiring Python.
- View subagents, help, file differences, and plugin pages in the right workspace or separate windows.
- Extend the application with plugin interfaces, tools, and skills; use usage information in model settings to check supported providers' quotas or balances.
- Control tool execution permissions and manage local backups, restores, and startup recovery.

## Download And Get Started

1. Download the appropriate package from [GitHub Releases](https://github.com/higale/anas-agent/releases). On Windows, extract it and run `Anas/Anas.exe`, keeping the complete folder. On macOS, choose the DMG for your Mac's architecture, drag Anas into Applications, and launch it.
2. Add a provider in **Settings > Models**, enter its API URL and key, and configure the models you want to use. No model service credentials are bundled.
3. Create a conversation or project, select a model below the message input, and configure working folders and the permission mode for your task.

### Opening the macOS download

If macOS cannot verify the developer on first launch, choose **Open Anyway** in **System Settings > Privacy & Security**. See the [user guide](data/help/USER_GUIDE.en.md#opening-the-macos-download) for further startup help.

## Plugins

Install plugin ZIPs in **Settings > Plugins**, or drag in a ZIP, plugin folder, or `PLUGIN.json`. Plugins can provide side panels, separate windows, tools, skills, and instructions, with availability configurable by project.

See the [user guide](data/help/USER_GUIDE.en.md#plugins) for plugin installation and management, and the [API documentation](docs/PLUGINS.md) and [examples](data/examples/plugins/README.en.md) for plugin development.

## Usage Information

Enable **Show usage information** on the API Key row in model settings to view provider quotas, balances or spending, with compact/detailed layouts and refresh. Support follows the API URL; unsupported addresses disable and clear the checkbox. Configure Tencent, Bailian and Qianwen AI query credentials beside it. This is built in, with no Usage Meter plugin or Bailian CLI required. See [supported providers](data/help/USER_GUIDE.en.md#usage-information).

To set up RAM permissions for Bailian and Qianwen AI or troubleshoot queries, see the [setup guide](data/help/USER_GUIDE.en.md#bailian-ram-authorization-and-query-troubleshooting).

## Local Data

The default data directory is `~/.anas/`. Use `--data-dir <path>` to choose another directory. Project source folders are separate from application data. Anas supports backups and restores; back up project source folders and externally referenced skills separately. See the [user guide](data/help/USER_GUIDE.en.md#local-data-and-backups) for directory locations, contents, and backup coverage.

## Documentation

- User guide: [English](data/help/USER_GUIDE.en.md) · [中文](data/help/USER_GUIDE.zh-CN.md)
- Agent Skills: [English](data/help/AGENT_SKILLS.en.md) · [中文](data/help/AGENT_SKILLS.zh-CN.md)
- [Coding mode and project rules (Chinese)](docs/CODING_MODE.md)
- [Custom tool packages](docs/CUSTOM_TOOLS.md)
- [Plugin development (Chinese)](docs/PLUGINS.md)
- [Plugin examples](data/examples/plugins/README.en.md)
- [Current state storage](docs/CURRENT_STATE_STORAGE.md)
- [Security and approval model](docs/SECURITY_MODEL.md)
- [Dependency patches](docs/DEPENDENCY_PATCHES.md)
- [Coding evaluation](docs/CODING_EVALUATION.md)
- [Development rules](AGENTS.md)

The application's Help menu opens bundled guides in the right workspace pane, with a contents list and saved reading positions.

## Development

Use Node.js 24, npm, and Git, and install dependencies on the target operating system:

```bash
npm ci
npm run dev
```

See the [contribution guide (Chinese)](CONTRIBUTING.md) for environment setup, testing, and local packaging; [AGENTS.md](AGENTS.md) for project conventions; and [source snapshot publishing](docs/SOURCE_PUBLISHING.md) for the release workflow.

## License

Anas uses the [MIT License](LICENSE), copyright © 2026 gale. Third-party components retain their respective licenses; see [Third-party notices](THIRD_PARTY_NOTICES.md).
