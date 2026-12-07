# Assistant avatar

Use `update_config` with `config: "settings"`, `key: "profile.assistant.new_avatar"`, and one of these actual JSON values:

| Choice | `value` |
| --- | --- |
| Absolute image path (Windows) | `{"type":"image","path":"C:\\Users\\user\\Pictures\\avatar.svg"}` |
| Absolute image path (macOS/Linux) | `{"type":"image","path":"/home/user/Pictures/avatar.png"}` |
| Workspace-relative image path | `{"type":"image","path":"images/avatar.png"}` |
| Emoji | `{"type":"emoji","emoji":"🍍"}` |
| Icon and color | `{"type":"icon","name":"pineapple","color":"green"}` |
| Icon with automatic color | `{"type":"icon","name":"pineapple"}` |
| Restore the bundled default | `{"type":"default"}` |

Images support SVG, PNG, JPG/JPEG, WebP, GIF, and BMP. Relative paths resolve against the active workspace. Images are shown completely and centered inside a square with transparent padding. Bitmaps are saved as a bounded PNG; SVG retains its original vector content. Tool requests do not retain the source path or accept crop, zoom, or rotation options. SVG can later be edited in the shared UI from its stored content; bitmap source information is not retained by the tool. No image editor is opened by this tool. Emoji and icons retain their selection and render directly in the app. Avatar changes do not change operating-system or window icons.

Use a single valid emoji, including valid skin-tone and joined sequences. Icon names and colors below are exact, case-sensitive tokens. Omit `color` for automatic theme color; do not send the string `"auto"`.

Supported colors: `red`, `orange`, `yellow`, `green`, `blue`, `purple`, `pink`.

Report success only when `ok: true` and `avatar_updated: true`. Requests are cleared after an attempt, including handled failures; retry only when the user asks or provides another value. A failed image request leaves the current avatar unchanged.

## Supported icons

| Name | Meaning |
| --- | --- |
| `folder` | Folder |
| `message-circle` | Chat |
| `circle-dollar-sign` | Finance |
| `book-open` | Reading |
| `graduation-cap` | Learning |
| `pencil` | Writing |
| `pen-tool` | Design |
| `braces` | Code |
| `square-terminal` | Terminal |
| `music` | Music |
| `popcorn` | Movies |
| `satellite` | Satellite |
| `palette` | Art |
| `stethoscope` | Health |
| `flower` | Flowers |
| `briefcase` | Work |
| `chart` | Statistics |
| `cooking-pot` | Cooking |
| `dumbbell` | Fitness |
| `notebook` | Notes |
| `scale` | Law |
| `globe` | World |
| `plane` | Travel |
| `wrench` | Tools |
| `paw-print` | Pets |
| `flask` | Science |
| `brain` | Thinking |
| `heart` | Love |
| `sprout` | Plants |
| `gamepad` | Games |
| `pineapple` | Pineapple |
| `house` | House |
