---
name: config
description: "Modify Anas application settings and the assistant avatar when the user asks to change appearance, conversation defaults, environment context, speech reply, assistant name, role, or avatar. Do not use for capability selection, model/provider definitions, projects, MCP servers, subagents, Skills, or user preferences."
compatibility: "Requires Anas and its update_config tool implementing the settings schema in references/settings.md."
---

# Application Settings

Read [references/settings.md](references/settings.md) before changing a setting. It is the source of truth for supported keys, value types, ranges, and enum values.

Use `update_config` with `config: "settings"`, one dot-separated leaf key, and the complete replacement value. Pass `value` as its actual JSON type, never as serialized JSON text. For example, pass a string as `"dark"`, a boolean as `true`, and a number as `14`.

Only persist a change when the user explicitly asks for it. Modify only the requested keys. Do not edit `settings.json` through file tools, guess undocumented keys or enum values, or claim success unless the tool returns `ok: true`.

For assistant settings:

- Update `profile.assistant.role` only when the user explicitly asks to change the global assistant role setting. Apply task-specific directions and preferences in their own context.
- To change the assistant avatar, set `profile.assistant.new_avatar` to a typed object. Read [avatar choices and the complete icon catalog](references/avatar.md) for image paths, emoji, icon names, colors, and default restoration. This is a one-time request, cleared after the attempt. Do not retry a failed request unless the user asks or supplies another value.
- For requests such as “remember this” or “from now on, answer briefly”, follow the preference in this conversation and use the memory mechanism specified in the request context. Do not write preferences to settings or use general file tools.
