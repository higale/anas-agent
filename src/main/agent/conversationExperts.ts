import { createExpertMcpLease } from '../mcpRuntimeService'
import { createExpertPluginLease } from '../plugins/expertPlugins'

/** Live services belong to one main conversation; durable membership belongs to its execution store. */
export class ConversationExpertResources {
  private readonly owners = new Map<string, { mcp: ReturnType<typeof createExpertMcpLease>; plugins: ReturnType<typeof createExpertPluginLease> }>()
  private readonly failures = new Map<string, string>()
  private readonly diagnostics = new Map<string, Partial<Record<'mcp' | 'mcpCleanup' | 'plugins' | 'resources', string[]>>>()
  private owner(key: string) {
    let value = this.owners.get(key)
    if (!value) { value = { mcp: createExpertMcpLease(), plugins: createExpertPluginLease() }; this.owners.set(key, value) }
    return value
  }
  keys(): string[] { return [...this.owners.keys()] }
  error(key: string): string | undefined {
    return [...Object.values(this.diagnostics.get(key) ?? {}).flat(), ...(this.failures.has(key) ? [this.failures.get(key)!] : [])].join('\n') || undefined
  }
  report(key: string, kind: 'mcp' | 'mcpCleanup' | 'plugins' | 'resources', errors: string[]): void {
    this.diagnostics.set(key, { ...this.diagnostics.get(key), [kind]: errors })
  }
  async beginTurn(): Promise<void> {
    // A failed cleanup stays on its revoked owner and is reported with that expert.
    // It must not block unrelated experts or the conversation.
    await Promise.allSettled([...this.owners].map(async ([key, owner]) => {
      if (this.failures.has(key)) return this.release(key)
      if (owner.plugins.expired()) {
        try {
          await owner.plugins.close()
          owner.plugins = createExpertPluginLease()
          this.report(key, 'plugins', [])
        } catch (error) { this.report(key, 'plugins', [String(error)]) }
      }
    }))
  }
  readonly mcp: ReturnType<typeof createExpertMcpLease> = {
    tools: (sources, discoveries) => sources.flatMap(source => this.owner(source.key).mcp.tools([source], discoveries)),
    load: async (sources, previous, signal) => (await Promise.all(sources.map(async source => {
      const found = await this.owner(source.key).mcp.load([source], previous, signal)
      this.report(source.key, 'mcp', found.flatMap(item => item.error ? [item.error] : []))
      return found
    }))).flat(),
    discoveries: (sources, previous) => sources.flatMap(source => this.owner(source.key).mcp.discoveries([source], previous)),
    reconcile: async sources => {
      await Promise.all([...this.owners].map(async ([key, owner]) => {
        try {
          await owner.mcp.reconcile(sources.filter(source => source.key === key))
          this.report(key, 'mcpCleanup', [])
        } catch (error) { this.report(key, 'mcpCleanup', [String(error)]) }
      }))
    },
    close: () => this.close()
  }
  readonly plugins: ReturnType<typeof createExpertPluginLease> = {
    expired: () => [...this.owners.values()].some(owner => owner.plugins.expired()),
    resources: async (sources, agent, preview) => {
      const results = await Promise.all(sources.map(async source => {
        const result = await this.owner(source.key).plugins.resources([source], agent, preview)
        this.report(source.key, 'plugins', result.errors.map(item => item.error))
        return result
      }))
      return { tools: results.flatMap(value => value.tools), prompt: results.map(value => value.prompt).filter(Boolean).join('\n\n'),
        sources: results.flatMap(value => value.sources), errors: results.flatMap(value => value.errors) }
    },
    load: async (sources, agent) => (await this.plugins.resources(sources, agent ?? 'main')).errors,
    close: () => this.close()
  }
  async release(key: string): Promise<void> {
    const owner = this.owners.get(key)
    if (!owner) { this.diagnostics.delete(key); this.failures.delete(key); return }
    const results = await Promise.allSettled([owner.mcp.close(), owner.plugins.close()])
    const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
    if (failures.length) {
      const error = new AggregateError(failures, failures.map(String).join('\n'))
      this.failures.set(key, error.message)
      throw error
    }
    this.owners.delete(key)
    this.failures.delete(key)
    this.diagnostics.delete(key)
  }
  async retain(keys: readonly string[]): Promise<void> {
    const keep = new Set(keys)
    const results = await Promise.allSettled(this.keys().filter(key => !keep.has(key)).map(key => this.release(key)))
    const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
    if (failures.length) throw new AggregateError(failures, failures.map(String).join('\n'))
  }
  close(): Promise<void> { return this.retain([]) }
}
