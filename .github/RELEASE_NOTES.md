## Anas v5.2.36

### 中文

- 专家支持通过包内 `PROMPT.md` 添加提示词，直接使用现有文件编辑器；新建专家附带空文件，已有专家没有该文件时继续按无附加提示词使用。
- 附加提示词仅在加载专家后、本轮对话或子 Agent 当前任务内生效，结束后停止添加；空白文件不生成标签，重复加载不重复注入。
- 提示词在任务开始时冻结，审批等待及重启恢复保留原正文；编辑在新任务生效，包改名、导入和事务恢复保留文件。配置及数据库版本不变，无需迁移。

### English

- Experts support additional instructions in an optional package `PROMPT.md`, editable with the existing file editor. New experts include an empty file; existing packages without it continue to work without additional instructions.
- Instructions apply only after loading an expert and last for the current user turn or subagent task. Injection stops when the task ends; blank files produce no wrapper, and repeated loads do not duplicate instructions.
- Instruction text freezes when a task starts and survives approval waits and restart recovery. Edits apply to new tasks; package renames, imports, and transaction recovery preserve the file. Configuration and database versions are unchanged, with no migration required.
