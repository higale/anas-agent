## Anas v6.1.8

### 中文

- 侧栏用量详情在左上角显示供应商图标，并用进度条展示各周期的剩余额度。套餐数值和进度条沿用侧栏圆环的告警颜色。OpenRouter 和 Polza AI 设置密钥上限后也可查看剩余比例。
- 首次查询用量或切换模型时显示加载动画。刷新当前模型时保留已有读数。系统开启“减少动态效果”后，加载和刷新图标保持静止。
- 在图标选择器的“图片”页，点击空画框即可选择文件。已有图片时仍可直接在画框中裁剪，用下方的“选择图片”更换文件。
- “设置 → 工具”中，三种审批模式预览和复制的 JSON 工具定义采用相同结构。智能审批只为适用的工具添加 `needs_approval` 参数。

### English

- The usage card now shows the provider icon and a progress bar for each quota with a known remaining percentage. Plan values and bars use the same warning colors as the sidebar ring. OpenRouter and Polza AI keys with a spending limit also show the percentage remaining.
- A spinner appears when usage first loads or you switch models. Refreshing the current model keeps the last reading visible. Both the loading and refresh icons stay still when Reduce Motion is on.
- Click the empty frame on the icon picker's Image tab to choose a file. Once an image is loaded, use the frame to crop it or click Choose image below to replace it.
- In Settings → Tools, JSON definitions now use the same structure for previews and copies across all three approval modes. Smart approval adds `needs_approval` only to tools that support it.
