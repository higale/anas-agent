# Anas Skills Guide

Languages: [English](./AGENT_SKILLS.en.md) | [中文](./AGENT_SKILLS.zh-CN.md) · [Back to the user guide](./USER_GUIDE.en.md)

A skill provides instructions an Agent reads when needed, optionally with scripts and reference material. Enabling a skill does not install dependencies or enable tool permissions.

## Add And Manage Skills

Use **Settings > Skills** to manage global sources and browse skill instructions and files. Select a group name to list its Skills on the right; use the boxed arrow to expand or collapse it. External-directory names save on Enter or focus loss. Anas manages internal registration keys; they are hidden and cannot be edited. Text and scripts support syntax highlighting and **Edit** with explicit saving; system and plugin Skill files remain read-only. Saving checks for external changes, and closing with unsaved edits asks before discarding. Click a source directory, Skill, or file title to locate it in your file manager. Skill locations are also clickable.

Markdown files open in rendered **Preview**, with a **Source** switch and collapsible metadata. Relative images load from the file's directory; same-page links jump to headings, and other local file links reveal their targets in your file manager.

Select an available User or external directory to create or import skills. Selecting a skill or one of its files uses its owning directory. Creation and import are disabled for All, System, plugin contributions, unavailable sources, or no selection. **Add directory** remains available. Button tooltips show the destination.

- **New skill**: Click **+** before the move-up and move-down buttons in the left toolbar, then edit a standard `SKILL.md`. Saving creates a directory matching the metadata `name`. Cancelling creates no files; invalid content or a name conflict keeps the draft open with an error.
- **Import skills**: Click **Import skill** at the top of the page. Select one or more skill directories containing `SKILL.md` to copy into the selected directory. Name conflicts prevent import without overwriting existing skills. The picker opens in the examples directory by default. On success, the destination group expands and the first imported skill is selected and scrolled into view.
  Import copies the contents of linked files and directories into the editable skill. You can move the originals afterwards. A broken link or directory cycle causes that skill to fail. Anas checks the definitions and names for the entire selection before importing each skill. If one fails, previously imported skills stay in place and the remaining imports continue. Settings lists the successes and the reason for each failure. Incomplete temporary copies go to the system trash. If a copy cannot be safely moved, Settings shows the path to check.
- **Add directory** (top right): Select an external directory containing skill subdirectories. Anas references its files without copying them. External sources can be renamed, reordered, or removed. Removing a source only removes its reference, not its files.
- **Project skills**: in the project editor, use the add button beside the **Capabilities > Skills** heading to reference custom skills roots. Each directory appears as **Project - directory name**, alongside other sources. Source folders’ `.agents/skills/` are no longer scanned automatically; add those roots manually to keep using them. Sources are grouped by directory, with open-folder and custom-reference removal actions saved with the project. They appear only in that project’s capabilities and conversations, not on the global Skills page.

`~/.agents/skills` is a default external source and can be removed. Refresh after editing files; unreadable skills show an error.

Select an external directory, then use the left toolbar to move it up or down or remove its reference. Select a Skill in a user or external directory to delete it: after confirmation, the entire package moves to the recycle bin and its enabled setting is cleared. For directory links, only the link is removed; target files are preserved. System and plugin Skills cannot be deleted directly; manage plugin Skills by uninstalling their plugin. Skill entries cannot be reordered. Delete and reorder buttons are disabled when a package file is selected.

To rename a Skill, expand it, open `SKILL.md`, click **Edit**, and change the front matter `name`. Saving also renames its package directory, preserving other files and its enabled state. An occupied directory name prevents saving. Names use lowercase letters, digits, and hyphens, up to 64 characters. Renaming in the app preserves the registration key and its configuration references. Copying a Skill to a new location creates an independent registration on refresh. Registration data is never written into `SKILL.md`. System and plugin Skills remain read-only; frozen configurations of started tasks are unchanged.

## Choose Who Can Use Skills

Project skills appear in **Project - directory name** groups alongside other sources in **Capabilities > Skills**. Each uses a standard checkbox, with multiple entries per row. Selecting a project skill enables both shortcuts and model use. Only the top-level Skills section can collapse; its sources and directories are displayed directly. Add directories beside the outer Skills heading; open or remove references beside each directory heading. Changes are saved with the project; Cancel does not write them.

Ordinary skill details show a single **Enabled** toggle. Plugin skills configure this switch in **Settings → Plugins**, with read-only status and a link from the Skills page:

- **Enabled**: supplies the Agent with the name, description, and absolute `SKILL.md` path for autonomous discovery, and allows explicit invocation with `/skill-name request` in the message input (type `/` to see suggestions). Anas sends the complete, unchanged `SKILL.md` and its source path, with the text after the command as a separate user request; expand the skill entry in the conversation to inspect the actual submitted text.
- **Disabled**: hides the skill from the model and the normal `/` menu. Valid skills (not broken and not from a disabled plugin) can still be invoked manually in the main chat input with `/!skill-name request` (type `/!` to see disabled skills).

When disabled, the list shows **Disabled** on the right; the skill can still be viewed and edited. Plugin skills also follow the plugin’s overall switch. While the plugin is disabled, skill choices remain saved and editable, taking effect when the plugin is enabled again. Skills and tools are configured independently; disabling tools does not disable skills. Loading failures show **Error** separately, without strikethrough.

Project and subagent skill entries have one checkbox. Selected ordinary skills follow their global enabled switch; selected project skills enable both `/` shortcuts and model use; subagents only use skills through the model. Globally disabled or project-excluded valid skills stay hidden from the model but can still be invoked manually via `/!` in the main chat. Plugin skills are selected with their entire plugin.

Subagents configure model use only, may enable **Project skills**, and use their own capabilities and loaded experts. Subagent packaged skills are not added to the main chat; those skills are available only to the owning Agent's model and have no shortcuts. Removing a subagent does not affect ordinary skill shortcuts or block recovery because of unused packaged skills; tasks that require deleted skills still report an error. See [Subagents](./USER_GUIDE.en.md#subagents).

When names conflict, Anas checks explicit project directories in order, then User, external directories in order, System, and Plugins sorted by plugin ID. `/name` selects the first enabled entry and `/!name` selects the first disabled entry. Other sources use `@number`. Both commands share the same numbering, counting only sources you can invoke in the current project. Skill settings show the shortcut used in the current project's composer. The enable switch remains global.

`/all` and `/fav` open input history. Enabled skills with those names use numbered commands starting at `@1`. Reordering plugins in settings does not change skill priority.

If a menu refresh changes the source of a keyboard-highlighted command, select it again. If a selected command now points to another source, sending stops and your draft stays in the composer. This also happens when a `/!` command is invalid or its skill is missing. Editing only the arguments of a past message keeps the original skill source. Resending or regenerating also checks the original file path and reads the latest instructions. If the skill is missing or the command points to another file, select the skill again.

Skill names in commands are case-insensitive. Changing only the case of the name keeps the selected source. Arguments retain their original case.

If a registered skill loses its `SKILL.md` file or folder, or its source goes offline, a typed command stops before sending unless another valid skill shares its name. Your draft stays in the composer. Removing the registration or source releases its command. An unregistered empty folder does not reserve a command.

Numbers can change when the available sources or their order change. Skill files do not store them. Configuration selections use host-managed keys. When several sources reference the same directory, their selections and registrations remain independent.

## Script Execution

Skill scripts use the existing Shell tool and follow the current conversation access mode: normal command approval in Strict approval, existing read-only checks and model decisions in Smart approval, and no pre-execution permission approval in Full access. Enabling a skill does not enable a disabled command tool or expand tool capabilities.

Global, per-skill, and project script auto-approval have been removed. Previous exemption settings no longer apply; skill files, Shortcut choices, and Model choices are unaffected. Pending calls that relied on a historical Skill exemption must be submitted again under the current access mode.

## System Skills And Examples

Anas reads these system skills directly from `data/skills/` in the application package:

| Skill | Purpose |
| --- | --- |
| `config` | Changes application settings and the avatar; requires Update configuration capability. |
| `skill-manager` | Creates or modifies skills, or installs them from local directories and Git repositories. Requires file reading and writing; remote installation also needs Git and network access, and script testing needs the appropriate runtimes. |
| `tool-manager` | Creates, modifies, and troubleshoots Anas custom tools, with a format reference and Python example template. Requires file reading and writing; testing also needs command execution and the appropriate runtime. |

`data/examples/skills/` in the application package contains examples that are not loaded by default. Use **Import skill** to copy them into **User** before use:

| Example | Purpose and main dependencies |
| --- | --- |
| `weather` | Get quick summaries, airport weather or approximate local weather based on the network exit IP via wttr.in. Use Open-Meteo for current conditions, hourly forecasts or up to 16 days of daily forecasts including today. Requires Python 3.9+ and internet access. No API key needed. Open-Meteo's [free API](https://open-meteo.com/en/terms) is for non-commercial use only and requires attribution. |
| `ip-location` | Public IP and approximate network location; Python 3.8+ and network access to ipinfo.io. |

System skills and examples in `data/examples/` are read directly from the application package. They are not copied into user data; old copies are preserved but no longer used as built-in sources. Import a skill into User or copy it into a project skill directory before customizing it.

Project and external sources cannot reference bundled resource directories, their parents, or directory aliases. Existing references remain in configuration and appear unavailable. File editing also checks the actual target, so links to bundled files are read-only. Independent imported user copies remain editable.

## Prepare To Run

- Check the skill's environment requirements and its `SETUP.md`, if supplied. Selecting a skill does not install Python, Git, ExifTool, or other programs.
- Edit application `.env` in **Settings > Environment**. Commands receive these variables only when the relevant Agent's **.env** capability is enabled. Configure model names, accounts, and service access for the service you actually use.
- Explicit invocation loads the complete `SKILL.md` directly. Autonomous skill loading and reading supporting files still need a file-reading tool or command execution; scripts usually need **Command execution**. The model must also support tool use with **Tool use** enabled. Operations follow the current access mode.

## Write A Skill

Anas uses the [Agent Skills format](https://agentskills.io/specification). Each skill directory must contain an exact uppercase `SKILL.md` file and may include `scripts/`, `references/`, `assets/`, and other resources.

For example, `photo-search/SKILL.md`:

```markdown
---
name: photo-search
description: Search local photos by metadata; not for recognizing image contents.
compatibility: Requires Python 3 and ExifTool.
---

Describe the steps, arguments, and results here.
```

- `name` must match the directory name, use lowercase English letters, numbers, and single hyphens, and be at most 64 characters. It must not start or end with a hyphen.
- The instructions below the front matter must contain more than whitespace. A skill with an empty body shows an error, takes no shortcut number, and leaves other skills with the same name available. If no valid skill has that name, sending the command shows an error and keeps your draft. Check Plugin settings for plugin skill errors.
- Backups restore user skills with valid front matter exactly as saved, even if the instructions are empty. Add instructions before using the skill.
- `description` is required and describes the purpose and applicable tasks. The Agent Skills specification sets a 1024-character limit; Anas shows a warning icon for longer descriptions while preserving the full text and allowing loading, import, saving, model use, and shortcuts. Missing or empty descriptions remain errors.
- `compatibility` is optional; when present, it must be nonempty and at most 500 characters, describing environment dependencies.
- Resolve relative paths from the directory containing `SKILL.md`. User setup instructions may go in `SETUP.md`.
- Explicit invocation preserves the front matter and body without substituting placeholders such as `$ARGUMENTS` or `$0`. Describe how to act on the user’s request in the skill instructions. `SKILL.md` is limited to 1 MiB.

Anas stores the enabled state in its own settings or in the plugin settings. It leaves `SKILL.md` unchanged.
