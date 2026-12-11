# Anas Tool Package Contract

## Discovery and Identity

Each package is a directory with `TOOL.json` at its root and any scripts/resources beside it. User packages live under the application data directory's `tools/`; project packages live in tool roots explicitly added using the plus button beside the Capabilities > Custom tools heading. `.agents/tools/` under source folders is not scanned automatically. Added external directories are referenced in place. Bundled examples in the application package's `data/examples/tools/` (`out/examples/tools/` in development) must be imported into a user or external directory before use. Project packages do not appear in the global tool-management list.

`config/tools.json` stores host registrations and ordering, not tool definitions. Anas registers new packages when it scans the directory; do not add a manifest or registration key there manually. Inspect names before choosing a destination; do not overwrite a conflicting package. `name` is the single public name used for display, model calls and the package directory. Do not add a separate display name, manifest `id`, or host registration key to a package. Use Anas's management UI to rename or delete installed user packages: it preserves references during renames and coordinates selection, ordering, and active-directory checks. Copying a package to a new location creates an independent registration.

Among valid enabled tools with the same name, precedence is project tool-directory order, user tools, then added external-directory order. A file existing on disk does not establish which definition is selected.

## TOOL.json

Use these persisted field names:

| Field | Contract |
| --- | --- |
| `version` | Required integer `0`, the current application tool format. |
| `name` | The single display and callable name: 1–64 letters, digits, underscores or hyphens, starting with a letter or underscore; unique within its source. Exclude Windows reserved directory names, built-in/Shell names and reserved `mcp_`, `__`, `anas_`, `code_review` prefixes. Do not include source prefixes such as `user:`. |
| `description` | Nonempty operation and usage guidance, at most 8192 characters. |
| `input_schema` | JSON Schema draft 2019-09, root `type: "object"`, serialized JSON at most 65536 characters. Omit `$schema` or declare `https://json-schema.org/draft/2019-09/schema`. Other drafts are rejected. |
| `command` | Executable plus fixed arguments, with exactly one standalone `{{args}}` argument. |
| `timeout_seconds` | Integer from 0 to 2147483; 0 means no deadline. |
| `interactive` | Boolean, default false. True allocates a PTY and requires the Agent's background-tools capability. |

The manifest must be no larger than 128 KiB. Do not write internal fields such as `directory`, `inputSchema`, or `timeoutSeconds` into it. Use `required`, bounds, and `additionalProperties` according to the operation; declare useful argument descriptions. Schema `format` annotations are not runtime format validation, so validate business-specific formats in the script.

To let the model describe an action in chat, declare an optional string property named `summary` and ask for a brief description in the user's language. The script receives it in `{{args}}` when supplied.

## Commands, Paths, and Environment

The process working directory is always the package directory, not the project directory. Resolve packaged resources relative to it; require explicit paths for project files when needed.

Examples:

```text
scripts/run.py {{args}}
"{{tool_dir}}/scripts/run.py" --data {{args}}
node scripts/run.cjs {{args}}
```

Use a virtual environment's interpreter path as the executable when the tool requires its packages.

Anas tokenizes the command first, substitutes `{{tool_dir}}` in fixed arguments, then replaces `{{args}}` with the entire JSON argument string. Model-provided strings are not expanded or parsed as Shell source. There must be exactly one independent `{{args}}`, not `--data={{args}}` or a fragment inside script source.

Quotes group arguments containing spaces; backslashes remain literal. Pipelines, redirection, variable expansion, and multiple Shell statements are unsupported. Put such orchestration in a script. Limits are 16384 command characters and 128 arguments after the executable. JSON input is limited to 1 MiB and also to the operating system's command-line limit; use files for large payloads.

A `.py` entry uses a working system Python 3. Explicit interpreter commands run as configured. Windows interactive tools with an explicit interpreter should use its absolute executable path.

Tools inherit the process environment. Application `.env` variables are additionally supplied only when that Agent's `.env` capability is enabled. Use environment variables for credentials; do not put their values in manifests, scripts, example arguments, or output.

## Platform-Specific Commands

The `command` field may also be a platform value, for example:

```json
{
  "command": {
    "$platform": {
      "darwin-arm64": "\"{{tool_dir}}/native/darwin-arm64/run\" {{args}}",
      "darwin-x64": "\"{{tool_dir}}/native/darwin-x64/run\" {{args}}",
      "win32-x64": "\"{{tool_dir}}/native/win32-x64/run.exe\" {{args}}",
      "win32-arm64": "\"{{tool_dir}}/native/win32-arm64/run.exe\" {{args}}"
    }
  }
}
```

Keys `darwin`, `win32` and `default` provide less specific values. Anas chooses the exact OS and running application architecture first, then the OS, then `default`. It selects one complete command before literal tokenization and argument substitution; each branch must independently contain exactly one `{{args}}`. There are no nested conditions or automatic attempts with another architecture. The original branches remain in the manifest; each run freezes its selected command. Missing platform values make only that tool unavailable. Supply the corresponding executable files and dependencies yourself.

## Results and Long-Running Operations

Successful stdout is returned as text, including JSON if the script chooses that format. Anas does not interpret business fields such as `ok` to determine success. Exit nonzero for failure and put diagnostics on stderr. Validate inputs before performing mutations; report any partial effects accurately.

Inline stdout is limited to 524288 characters and stderr to 120000. Large outputs should be written to an explicit output file and summarized with its path. Truncation does not mean execution failed or that no effects occurred.

Ordinary custom tools do not require the Agent's general command-execution capability. Interactive tools additionally require background tools. PTY output merges stdout/stderr and may contain terminal control sequences; use noninteractive execution for exact machine-readable output.

When background execution returns a call ID, use the available managed-call tools to inspect or wait for that call. For PTY input, `read_call` supplies `terminal_id`, `read_call_output` reads prompts, and `write_call` sends input. Do not launch another process to continue the same operation. Cancellation and timeouts do not roll back completed side effects.

## Activation and Updates

Refresh the tool catalog after creating or changing packages. Project and subagent custom-tool capabilities use All, Custom, or Off. All includes new enabled tools; Custom requires explicit selection; Off excludes them. Projects without capability customization use all enabled tools. Global availability and subagent limits still apply. Subagents use their own selection and may allow the current project's tools. An interactive tool is unavailable while background tools are disabled even if selected.

Definitions are fixed for each run. A subsequent run reads new manifests; changing files does not inject a tool into an already-running Agent. Scripts and dependencies are read at execution time, so inspect whether an existing tool is in use before editing its behavior.

If working on Anas source, the authoritative implementations are `src/shared/customTools.ts` (command and Schema validation), `src/main/toolsStore.ts` (manifest loading and discovery), and `src/main/agent/customToolRuntime.ts` (execution). These repository paths may not exist in an installed application; do not assume they are available.
