## Anas v6.0.7

### 中文

- 将插件 `PLUGIN.json` 清单大小上限从 64 KiB 提高到 512 KiB，支持包含更多完整工具描述和输入 schema 的插件。目录、清单文件和 ZIP 安装，以及安装后读取、重启和随包示例校验使用一致的上限。
- 大小按 UTF-8 字节计算；单工具 schema 等字段限制保持不变。超过上限时明确拒绝并保留已安装插件，不改变插件 API 或配置格式。

### English

- Raise the `PLUGIN.json` manifest size limit from 64 KiB to 512 KiB to support plugins with more complete tool descriptions and input schemas. Apply the same limit to directory, manifest-file, and ZIP installation, installed-plugin reads, restarts, and bundled example validation.
- Measure size in UTF-8 bytes and retain existing field limits, including the per-tool schema limit. Reject oversized manifests while preserving installed plugins. The plugin API and configuration formats are unchanged.
