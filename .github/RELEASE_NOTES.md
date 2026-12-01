## Anas v5.2.35

### 中文

- 修改技能、工具目录 ID 或专家包 ID 时，同次保存同步更新所在配置文件内的引用，保留技能用途、工具启停与排序及能力选择；修复目录与插件同名时误改插件技能用途的问题。
- 失效技能和工具按原目录分组显示，可整组移除引用；修复失效技能的全选／全不选。移除引用不删除源文件，其他配置文件中的旧引用仍需重新选择。
- 资源条目统一只显示名称，移除能力标题中影响布局、可能误判的依赖提示；用户提问弹窗不再默认显示选项焦点蓝框，键盘操作仍保留焦点提示。

### English

- Editing a Skill or tool directory ID, or an expert package ID, now updates references within the same configuration file in the same save, preserving Skill usage, tool enabled states and order, and capability selections. Fixed plugin Skill usage being changed when a directory and plugin share an ID.
- Unavailable Skill and tool references are grouped by their original directory and can be removed as a group. Fixed select-all and clear-all for unavailable Skills. Removing references preserves source files; old references in other configuration files still need to be selected again.
- Resource entries now show names only. Removed misleading dependency hints that disrupted capability headers. User question dialogs no longer highlight the first option with a focus ring on opening, while keyboard focus indicators remain available.
