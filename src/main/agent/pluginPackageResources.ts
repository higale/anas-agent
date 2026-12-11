import { isCommandShellMetadata } from '@shared/commandShell'
import { isCustomToolMetadata } from '@shared/customTools'
import { toolPathArguments } from './toolPathArguments'
import { resolveWorkspacePath } from '../workspacePath'
import { pluginRuntime } from '../plugins/pluginRuntime'
import { withExpertPluginResources } from '../plugins/expertPlugins'

/** A Shell/custom executable may load package files indirectly. Keep the package
 * directory stable only while its managed executor is alive, never for a whole run. */
export function withPluginToolResources<T>(tool: { name: string; metadata?: unknown }, args: Record<string, unknown>,
  primaryFolder: string, operation: () => Promise<T>): Promise<T> {
  const metadata = (tool as { metadata?: unknown }).metadata
  const processTool = isCommandShellMetadata(metadata) || isCustomToolMetadata(metadata)
  const paths = processTool || tool.name === 'restore_file_edit' ? null
    : (toolPathArguments(tool.name, args) ?? []).map(arg => resolveWorkspacePath(arg.value, primaryFolder))
  if (paths?.length === 0) return operation()
  return pluginRuntime().store.withPackageResources(paths, () => withExpertPluginResources(paths, operation))
}
