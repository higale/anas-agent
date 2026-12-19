import stableStringify from 'fast-json-stable-stringify'
import { BrowserWindow } from 'electron'
import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { SseError } from '@modelcontextprotocol/sdk/client/sse.js'
import type { McpCatalogTool, McpToolCatalog } from '@shared/mcpCatalog'
import type { ExpertMcpSource, ExpertMcpDiscovery } from '@shared/expertMcp'
import { expertMcpRuntimeServer } from './expertMcpConfiguration'
import { hasExpertMcpPackage, saveExpertMcpCatalog } from './expertPackages'
import { mcpConfigKey } from './config/mcpServerConfigMapper'
import type { ToolDefinition } from '../runtime/toolDefinition'
import { McpToolResultError } from '../mcp/toolResult'
import { getMcpRuntimeConfigSnapshot, saveMcpToolCatalog, type McpServerConfig } from './config/appConfig'
import {
  createMcpClientForServer,
  mcpErrorMessage,
  type McpConnectionIdentity,
  type McpRuntimeConnection,
  type McpToolLoadResult
} from './mcpTools'
import { runtimeChannelLog, runtimeLog } from './runtimeLogger'
import { serializeToolDefinition } from './toolSchemaSerialization'
import type { McpToolStatus, McpServerType } from '@shared/types'
import { armCurrentAgentToolEffect } from './agent/toolEffectScope'
import { currentToolExecution } from './agent/toolExecutionContext'
import type { ManagedCallControl } from './agent/managedCallService'

type McpRuntimeState = 'idle' | 'starting' | 'ready' | 'degraded' | 'failed' | 'stopped'
type McpManagerLifecycle = 'open' | 'opening' | 'quiescing' | 'closed'
type McpStartReason = 'tool_call' | 'manual_start' | 'tools_changed' | 'expert_load'

interface McpServerRuntimeStatus {
  id: string
  index: number
  name: string
  type: McpServerType
  state: McpRuntimeState
  toolCount: number
  toolNames: string[]
  disabledTools?: string[]
  lastError?: string
  lastStartedAt?: string
}

const mcpOperationWaitMaxMs = 10_000

const runtimeKey = mcpConfigKey
function serverId(server: Pick<McpServerConfig, 'id'>): string { return server.id }

function cachedTool(tool: ToolDefinition): McpCatalogTool {
  return { name: tool.name, description: tool.description, input_schema: serializeToolDefinition(tool).inputSchema as Record<string, unknown>,
    ...(tool.metadata?.annotations ? { annotations: tool.metadata.annotations as Record<string, unknown> } : {}) }
}

async function waitForStart(operation: Promise<void>, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  if (!signal) return operation
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    operation.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  timer.unref?.()
}

function statusTime(): string {
  return new Date().toISOString()
}

function mcpToolEffectTarget(
  server: Pick<McpServerConfig, 'id' | 'name'>,
  connectionIdentity: McpConnectionIdentity,
  toolName: string,
  args: unknown
): Record<string, unknown> {
  return {
    serverId: server.id,
    serverName: server.name,
    transport: connectionIdentity.transport,
    endpoint: connectionIdentity.endpoint,
    connectionFingerprint: connectionIdentity.fingerprint,
    tool: toolName,
    arguments: args
  }
}

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    unrefTimer(timer)
  })
}

function mcpServerLog(level: Parameters<typeof runtimeLog>[0], server: McpServerConfig, message: string, data?: unknown): void {
  runtimeChannelLog(level, `mcp_${server.id}`, 'mcp.server', message, {
    id: server.id,
    name: server.name,
    index: server.index,
    type: server.type,
    ...(data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : { detail: data })
  })
}

function asMcpToolLoadResult(tools: ToolDefinition[], loaded: McpToolLoadResult['loaded'], errors: McpToolLoadResult['errors']): McpToolLoadResult {
  return {
    tools,
    loaded,
    errors,
    close: async () => {
      await mcpRuntimeManager.shutdown()
    }
  }
}

function wrapMcpTool(
  tool: ToolDefinition,
  httpHeaders: Record<string, string>,
  enter: () => () => void
): ToolDefinition {
  return { ...tool, async execute(args, context) {
    const leave = enter()
    try {
      return await tool.execute(args, context)
    } catch (error) {
      // Only a typed, confirmed server result establishes the outcome.
      if (error instanceof McpToolResultError) {
        currentToolExecution()?.setOutcome({ remote_failure_confirmed: true })
      }
      // Preserve the confirmed outcome before replacing an error for display.
      const message = mcpErrorMessage(error, httpHeaders)
      if (message !== mcpErrorMessage(error)) throw new Error(message)
      if (error instanceof McpToolResultError && Object.keys(httpHeaders).length) {
        const result = JSON.stringify(error.result)
        if (mcpErrorMessage(result, httpHeaders) !== result) throw new Error(message)
      }
      throw error
    } finally {
      leave()
    }
  } }
}

class McpServerRuntime {
  private client?: McpRuntimeConnection
  private clients = new Set<McpRuntimeConnection>()
  private clientCloseOperations = new Map<McpRuntimeConnection, Promise<void>>()
  private configKey: string
  private generation = 0
  private latestOperation?: Promise<void>
  private operations = new Set<Promise<void>>()
  private refreshTimer?: ReturnType<typeof setTimeout>
  private state: McpRuntimeState = 'idle'
  private catalog?: McpToolCatalog
  private tools: ToolDefinition[] = []
  private toolNames: string[] = []
  private lastError?: string
  private lastStartedAt?: string
  private activeInvocations = 0
  private resumePendingStart?: () => void
  private pendingToolsRefresh = false
  private stopping = false

  hasLiveWork(): boolean { return this.activeInvocations > 0 || this.operations.size > 0 }

  constructor(private server: McpServerConfig, private onStatusChanged: () => void, private canUse: () => boolean,
    private host?: { current(): Promise<McpServerConfig | undefined>; save(catalog: McpToolCatalog): Promise<boolean> }) {
    this.configKey = runtimeKey(server)
    this.catalog = server.toolCatalog?.connection_key === this.configKey ? server.toolCatalog : undefined
  }

  get id(): string {
    return serverId(this.server)
  }

  get isReady(): boolean {
    return this.state === 'ready'
  }

  catalogSnapshot(): McpToolCatalog | undefined { return this.catalog && structuredClone(this.catalog) }

  matches(server: McpServerConfig): boolean {
    return this.configKey === runtimeKey(server)
  }

  updateServer(server: McpServerConfig): void {
    this.server = server
    this.configKey = runtimeKey(server)
    this.catalog = server.toolCatalog?.connection_key === this.configKey ? server.toolCatalog : undefined
  }

  result(): McpToolLoadResult {
    const loaded = this.catalog ? [{ id: this.server.id, index: this.server.index, name: this.server.name,
      toolCount: this.catalog.tools.length, toolNames: this.catalog.tools.map(tool => tool.name) }] : []
    const errors = this.lastError && (this.state === 'degraded' || this.state === 'failed')
      ? [{
          id: this.server.id,
          index: this.server.index,
          name: this.server.name,
          error: this.lastError
        }]
      : []
    return asMcpToolLoadResult(this.server.enabled ? this.catalogDefinitions().filter(tool => !this.server.disabledTools?.includes(tool.name)) : [], loaded, errors)
  }

  catalogDefinitions(): ToolDefinition[] {
    const key = this.configKey
    return (this.catalog?.tools ?? []).map(definition => ({ name: definition.name, description: definition.description,
      inputSchema: definition.input_schema, metadata: { annotations: definition.annotations },
      execute: async (args, context) => {
        const requireCurrent = async () => {
          const config = await getMcpRuntimeConfigSnapshot()
          if (!this.canUse() || this.stopping) throw new Error('MCP runtime is unavailable while stopping.')
          const current = this.host ? await this.host.current() : config.servers.find(server => server.id === this.server.id)
          if (!config.enabled || !current?.enabled || current.disabledTools?.includes(definition.name)) throw new Error(`MCP tool is disabled: ${definition.name}`)
          if (runtimeKey(current) !== key || this.configKey !== key) throw new Error(`MCP connection changed; refresh the tool catalog: ${definition.name}`)
          if (!current.toolCatalog?.tools.some(tool => tool.name === definition.name)) throw new Error(`此工具已不存在: ${definition.name} (${this.server.name})`)
        }
        await requireCurrent()
        context.signal?.throwIfAborted()
        if (!this.isReady) {
          currentToolExecution()?.output('progress', `正在启动 MCP ${this.server.name}…\n`)
          await waitForStart(this.start('tool_call'), context.signal)
          if (!this.isReady) throw new Error(`MCP 启动失败 (${this.server.name}): ${this.lastError ?? '启动已取消或连接已停止。'}`)
        }
        const generation = this.generation
        await requireCurrent()
        context.signal?.throwIfAborted()
        if (!this.isReady || this.generation !== generation) throw new Error(`MCP connection stopped: ${this.server.name}`)
        const live = this.tools.find(tool => tool.name === definition.name)
        if (!live) throw new Error(`此工具已不存在: ${definition.name} (${this.server.name})`)
        const discovered = cachedTool(live)
        if (stableStringify(discovered.input_schema) !== stableStringify(definition.input_schema)
          || stableStringify(discovered.annotations) !== stableStringify(definition.annotations)) throw new Error(`MCP tool definition changed; use the refreshed definition: ${definition.name}`)
        return live.execute(args, context)
      }
    }))
  }

  status(): McpServerRuntimeStatus {
    return {
      id: this.server.id,
      index: this.server.index,
      name: this.server.name,
      type: this.server.type,
      state: this.state,
      toolCount: this.catalog?.tools.length ?? 0,
      toolNames: this.catalog?.tools.map(tool => tool.name) ?? [],
      disabledTools: this.server.disabledTools ?? [],
      lastError: this.lastError,
      lastStartedAt: this.lastStartedAt
    }
  }

  start(reason: McpStartReason): Promise<void> {
    if (!this.canUse() || this.stopping) return Promise.resolve()
    if (this.latestOperation) return this.latestOperation
    const generation = this.generation
    const start = async () => {
      // Replacing an expired session must not abort other calls still using it.
      if (this.activeInvocations > 0) await new Promise<void>(resolve => { this.resumePendingStart = resolve })
      if (!this.canUse() || this.stopping || this.generation !== generation) return
      await this.startNow(reason, this.nextGeneration())
    }
    return this.trackOperation(start())
  }

  waitForCurrentOperation(): Promise<void> {
    if (this.operations.size === 0) return Promise.resolve()
    return Promise.race([
      this.drainOperations(),
      delayMs(mcpOperationWaitMaxMs)
    ])
  }

  async stop(reason: 'disabled' | 'deleted' | 'shutdown' | 'config_changed' | 'manual'): Promise<void> {
    this.stopping = true
    try {
      this.pendingToolsRefresh = false
      this.nextGeneration()
      this.resumePendingStart?.()
      this.resumePendingStart = undefined
      this.clearRefreshTimer()
      this.state = 'stopped'
      this.tools = []
      this.toolNames = []
      this.lastError = undefined
      mcpServerLog('info', this.server, 'Stopping MCP server runtime.', { reason })
      const hadPendingOperations = this.operations.size > 0
      const clientsToClose = new Set(this.clients)
      const firstCloseFailures = await this.closeClients(clientsToClose)
      // Drain every start so late discovery cannot publish after shutdown.
      await this.drainOperations()
      for (const client of this.clients) clientsToClose.add(client)
      const closeFailures = hadPendingOperations || firstCloseFailures.length > 0
        ? await this.closeClients(clientsToClose)
        : []
      this.onStatusChanged()
      if (closeFailures.length > 0) {
        throw new AggregateError(closeFailures, `Failed to stop MCP server ${this.server.name}.`)
      }
    } finally { this.stopping = false }
  }

  private async startNow(reason: McpStartReason, generation: number): Promise<void> {
    this.clearRefreshTimer()
    this.pendingToolsRefresh = false
    this.state = 'starting'
    this.lastStartedAt = statusTime()
    this.onStatusChanged()
    mcpServerLog('info', this.server, 'Starting MCP server runtime.', { reason })
    await this.closeClient()
    if (!this.isCurrentGeneration(generation)) return

    let client: McpRuntimeConnection | undefined
    let connectionError: Error | undefined
    try {
      // Each invocation preserves its args object in the SDK progress closure.
      // Object identity keeps simultaneous identical calls separate without changing MCP.
      const progressOwners = new WeakMap<object, ManagedCallControl>()
      // eslint-disable-next-line prefer-const -- The hooks close over identity before client construction returns it.
      let connectionIdentity: McpConnectionIdentity | undefined
      const created = createMcpClientForServer(this.server, {
        onConnectionError: ({ serverName, error }) => {
          if (!this.isCurrentGeneration(generation)) return
          mcpServerLog('debug', this.server, 'MCP protocol error.', { serverName, error: mcpErrorMessage(error, this.server.httpHeaders) })
          // HTTP 404 invalidates the MCP session without onclose. SSE likewise
          // reports terminal HTTP responses with a status code; recoverable
          // stream/network interruptions have no code and stay with the SDK.
          const terminalSse = error instanceof SseError && error.code !== undefined
          if (terminalSse || error instanceof StreamableHTTPError && error.code === 404) {
            connectionError = error
            if (this.state === 'ready') this.markDegraded(terminalSse ? 'MCP SSE stream closed.' : 'MCP session expired.', error)
          }
        },
        onConnectionClosed: () => {
          if (!this.isCurrentGeneration(generation)) return
          connectionError = new Error('MCP server connection closed.')
          if (this.state === 'ready') this.markDegraded('MCP connection closed.', connectionError)
        },
        onMessage: (message) => {
          mcpServerLog('debug', this.server, 'MCP server log message.', message)
        },
        onProgress: (progress, source) => {
          mcpServerLog('trace', this.server, 'MCP tool progress.', { progress, source })
          const owner = source.type === 'tool' && source.args ? progressOwners.get(source.args) : undefined
          if (owner && !owner.signal.aborted) {
            owner.progress(progress.progress, 'mcp', progress.total)
            if (progress.message) owner.output('progress', `${progress.message}\n`)
          }
        },
        onToolsListChanged: () => {
          if (!this.isCurrentGeneration(generation)) return
          mcpServerLog('info', this.server, 'MCP server tools changed; scheduling refresh.')
          this.scheduleToolsRefresh()
        },
        beforeToolCall: ({ name, args }) => {
          if (!this.isCurrentGeneration(generation) || this.state !== 'ready') {
            throw new Error(`MCP server ${this.server.name} runtime changed before tool ${name} could start.`)
          }
          if (!connectionIdentity) {
            throw new Error(`MCP server ${this.server.name} connection identity is not initialized.`)
          }
          armCurrentAgentToolEffect({
            kind: 'mcp_tool_call',
            target: mcpToolEffectTarget(this.server, connectionIdentity, name, args)
          })
          const owner = currentToolExecution()
          if (owner && args && typeof args === 'object') progressOwners.set(args, owner)
          mcpServerLog('debug', this.server, 'MCP tool call started.', { tool: name, args })
        },
        afterToolCall: ({ name, args, failed }) => {
          if (args && typeof args === 'object') progressOwners.delete(args)
          if (!this.isCurrentGeneration(generation)) return
          mcpServerLog('debug', this.server, failed ? 'MCP tool call failed.' : 'MCP tool call completed.', { tool: name })
        }
      })
      connectionIdentity = created.connectionIdentity
      client = created.client
      this.clients.add(client)
      this.client = client
      const tools = await client.initialize()
      if (!this.isCurrentGeneration(generation)) {
        await this.closeClient(client)
        return
      }
      if (connectionError) throw connectionError
      const catalog = { connection_key: this.configKey, tools: tools.map(cachedTool) }
      if (!await (this.host ? this.host.save(catalog) : saveMcpToolCatalog(this.server.id, catalog))) throw new Error('MCP configuration changed during discovery.')
      if (!this.isCurrentGeneration(generation)) return
      if (connectionError) throw connectionError
      this.catalog = catalog
      this.tools = tools.map((tool) => wrapMcpTool(tool, this.server.httpHeaders,
        () => {
          this.activeInvocations += 1
          return () => {
            this.activeInvocations -= 1
            if (this.activeInvocations === 0) {
              this.resumePendingStart?.()
              this.resumePendingStart = undefined
              if (this.pendingToolsRefresh) {
                this.pendingToolsRefresh = false
                this.scheduleToolsRefresh()
              }
            }
          }
        }))
      this.toolNames = this.tools.map((tool) => tool.name)
      this.state = 'ready'
      this.lastError = undefined
      mcpServerLog('info', this.server, 'MCP server runtime ready.', {
        reason,
        toolCount: this.tools.length,
        toolNames: this.toolNames
      })
      runtimeLog('info', 'mcp', 'MCP server runtime ready.', {
        id: this.server.id,
        name: this.server.name,
        reason,
        toolCount: this.tools.length
      })
      this.onStatusChanged()
    } catch (error) {
      if (client) await this.closeClient(client)
      if (!this.isCurrentGeneration(generation)) return
      this.markFailed(error)
    }
  }

  private markDegraded(message: string, error: unknown): void {
    this.state = 'degraded'
    this.lastError = mcpErrorMessage(error, this.server.httpHeaders)
    this.tools = []
    this.toolNames = []
    mcpServerLog('warn', this.server, message, { error: this.lastError })
    runtimeLog('warn', 'mcp', message, {
      id: this.server.id,
      name: this.server.name,
      error: this.lastError
    })
    this.onStatusChanged()
  }

  private markFailed(error: unknown): void {
    this.state = 'failed'
    this.lastError = mcpErrorMessage(error, this.server.httpHeaders)
    this.tools = []
    this.toolNames = []
    mcpServerLog('warn', this.server, 'MCP server runtime failed.', { error: this.lastError })
    runtimeLog('warn', 'mcp', 'MCP server runtime failed.', {
      id: this.server.id,
      name: this.server.name,
      error: this.lastError
    })
    this.onStatusChanged()
  }

  private scheduleToolsRefresh(): void {
    if (this.state !== 'ready' || this.refreshTimer) return
    if (this.activeInvocations > 0) {
      this.pendingToolsRefresh = true
      return
    }
    if (this.operations.size > 0) return
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined
      if (this.state !== 'ready') return
      if (this.activeInvocations > 0) {
        this.pendingToolsRefresh = true
        return
      }
      void this.start('tools_changed').catch(() => undefined)
    }, 0)
    unrefTimer(this.refreshTimer)
  }

  private nextGeneration(): number {
    this.generation += 1
    return this.generation
  }

  private isCurrentGeneration(generation: number): boolean {
    return this.generation === generation && this.state !== 'stopped'
  }

  private clearRefreshTimer(): void {
    if (!this.refreshTimer) return
    clearTimeout(this.refreshTimer)
    this.refreshTimer = undefined
  }

  private trackOperation(operation: Promise<void>): Promise<void> {
    this.operations.add(operation)
    this.latestOperation = operation
    void operation.then(
      () => this.finishOperation(operation),
      () => this.finishOperation(operation)
    )
    return operation
  }

  private finishOperation(operation: Promise<void>): void {
    this.operations.delete(operation)
    if (this.latestOperation !== operation) return
    this.latestOperation = Array.from(this.operations).at(-1)
  }

  private async drainOperations(): Promise<void> {
    while (this.operations.size > 0) {
      await Promise.allSettled(Array.from(this.operations))
    }
  }

  private async closeClients(clients: Iterable<McpRuntimeConnection>): Promise<unknown[]> {
    const closed = await Promise.allSettled(Array.from(clients).map((client) => (
      this.closeClient(client, true)
    )))
    return closed.flatMap((result) => (
      result.status === 'rejected' ? [result.reason] : []
    ))
  }

  private async closeClient(client = this.client, strict = false): Promise<void> {
    if (!client) return
    let operation = this.clientCloseOperations.get(client)
    if (!operation) {
      operation = Promise.resolve().then(() => client.close())
      this.clientCloseOperations.set(client, operation)
      void operation.then(
        () => {
          this.clientCloseOperations.delete(client)
          if (this.client === client) this.client = undefined
          this.clients.delete(client)
        },
        () => {
          this.clientCloseOperations.delete(client)
          // A failed close must stay discoverable even if a newer generation
          // has already installed another current client. A later stop retries
          // every retained client instead of leaking the stale transport.
          this.clients.add(client)
        }
      )
    }
    try {
      await operation
    } catch (error) {
      mcpServerLog(strict ? 'warn' : 'debug', this.server, strict
        ? 'MCP server close failed.'
        : 'Ignoring MCP server close failure.', { error })
      if (strict) throw error
    }
  }
}

interface ExpertMcpOwner { closed: boolean; connections: Set<string> }
interface ExpertMcpRuntimeEntry { scope: string; server: McpServerConfig; runtime: McpServerRuntime; owners: Set<ExpertMcpOwner>; calls: number }
class McpRuntimeManager {
  private runtimes = new Map<string, McpServerRuntime>()
  private expertRuntimes = new Map<string, ExpertMcpRuntimeEntry>()
  private deletedExperts = new Set<string>()
  private cachedStatus?: McpToolStatus
  private configurationErrors: McpToolStatus['servers'] = []
  private unavailableCatalogs: McpToolStatus['loaded'] = []
  private mutationTail: Promise<void> = Promise.resolve()
  private lifecycle: McpManagerLifecycle = 'open'
  private lifecycleGeneration = 0
  private reopenTask?: Promise<void>
  private shutdownTask?: Promise<void>
  private pendingMutations = 0

  hasLiveWork(): boolean {
    return this.pendingMutations > 0 || [...this.runtimes.values(), ...[...this.expertRuntimes.values()].map(item => item.runtime)].some(runtime => runtime.hasLiveWork())
  }

  get status(): McpToolStatus | null {
    return this.cachedStatus ?? null
  }

  currentTools(): McpToolLoadResult {
    return this.aggregate()
  }

  shutdown(): Promise<void> {
    if (this.lifecycle === 'quiescing' && this.shutdownTask) return this.shutdownTask
    if (this.lifecycle === 'closed' && !this.reopenTask) return Promise.resolve()
    const generation = ++this.lifecycleGeneration
    this.lifecycle = 'quiescing'
    const task = this.enqueueMutation(async () => {
      await this.stopAll('shutdown')
      this.broadcast()
      if (this.lifecycleGeneration === generation) this.lifecycle = 'closed'
    })
    this.shutdownTask = task
    void task.catch(() => {
      if (this.shutdownTask === task) this.shutdownTask = undefined
    })
    return task
  }

  reopen(): Promise<void> {
    if (this.lifecycle === 'open') return Promise.resolve()
    if (this.lifecycle === 'opening' && this.reopenTask) return this.reopenTask
    const generation = ++this.lifecycleGeneration
    this.lifecycle = 'opening'
    const task = this.enqueueMutation(async () => {
      if (this.lifecycleGeneration !== generation) return
      this.lifecycle = 'open'
      this.deletedExperts.clear()
      this.shutdownTask = undefined
    })
    this.reopenTask = task
    void task.then(
      () => {
        if (this.reopenTask === task) this.reopenTask = undefined
      },
      () => {
        if (this.reopenTask === task) this.reopenTask = undefined
      }
    )
    return task
  }

  async setServerRunning(id: string, running: boolean): Promise<McpToolStatus> {
    this.assertOpen()
    const runtime = await this.enqueueMutation(async () => {
      await this.applyCurrentConfig()
      const config = await getMcpRuntimeConfigSnapshot()
      const server = config.servers.find(item => item.id === id)
      if (!server) throw new Error(config.errors?.find(item => item.id === id)?.lastError ?? `MCP server does not exist: ${id}`)
      const runtime = this.runtimes.get(id)
      if (!runtime) throw new Error('MCP runtime is unavailable.')
      if (running) {
        if (!runtime.isReady) void runtime.start('manual_start')
      } else await runtime.stop('manual')
      this.broadcast()
      return runtime
    })
    // Start waits for discovery and persistence, but does not block Stop's queue.
    if (running) await runtime.waitForCurrentOperation()
    return this.enqueueMutation(async () => this.broadcast())
  }

  /** Frozen tools reacquire their own connection on demand, even after an idle version was retired. */
  expertTools(sources: readonly ExpertMcpSource[], owner?: ExpertMcpOwner, discoveries: readonly ExpertMcpDiscovery[] = []): ToolDefinition[] {
    return sources.flatMap(source => source.servers.filter(server => server.enabled && !server.resolutionError).flatMap((definition, index) => {
      const discovered = discoveries.find(item => item.expertKey === source.key && item.serverKey === definition.key)
      const server = expertMcpRuntimeServer(discovered?.tools === undefined ? definition : { ...definition, tools: discovered.tools }, index)
      if (server.toolCatalog?.connection_key !== runtimeKey(server)) return []
      const existing = this.expertRuntimes.get(this.expertRuntimeKey(source.key, server))
      if (owner && !owner.closed && existing) {
        existing.owners.add(owner)
        owner.connections.add(this.expertRuntimeKey(source.key, server))
      }
      return server.toolCatalog.tools.filter(tool => !server.disabledTools?.includes(tool.name)).map(tool => ({
        name: tool.name, description: tool.description, inputSchema: tool.input_schema, metadata: { annotations: tool.annotations },
        execute: async (args, context) => {
          if (!owner || owner.closed) throw new Error('Expert MCP task has ended.')
          const runtime = await this.expertRuntime(source.key, server, owner)
          const key = this.expertRuntimeKey(source.key, server)
          const entry = this.expertRuntimes.get(key)
          if (!entry || entry.runtime !== runtime) throw new Error('Expert MCP connection was closed.')
          try {
            const current = runtime.catalogDefinitions().find(item => item.name === tool.name)
            if (!current) throw new Error(`MCP tool no longer exists: ${tool.name}`)
            if (stableStringify(current.inputSchema) !== stableStringify(tool.input_schema)
              || stableStringify(current.metadata?.annotations) !== stableStringify(tool.annotations)) throw new Error(`MCP tool definition changed; use the refreshed definition: ${tool.name}`)
            return await current.execute(args, context)
          } finally {
            await this.finishExpertCall(entry, owner)
          }
        }
      }))
    }))
  }

  expertDiscoveries(sources: readonly ExpertMcpSource[], previous: readonly ExpertMcpDiscovery[] = []): ExpertMcpDiscovery[] {
    return sources.flatMap(source => source.servers.filter(server => server.enabled).flatMap((server, index) => {
      if (server.resolutionError) return [{ expertKey: source.key, serverKey: server.key!, error: server.resolutionError }]
      const runtime = this.expertRuntimes.get(this.expertRuntimeKey(source.key, expertMcpRuntimeServer(server, index)))?.runtime
      const catalog = runtime?.isReady ? runtime.catalogSnapshot() : undefined
      if (catalog) return [{ expertKey: source.key, serverKey: server.key!, tools: catalog.tools.map(tool => ({ ...tool, name: tool.name.slice(`mcp__${server.id}__`.length) })) }]
      const saved = previous.find(item => item.expertKey === source.key && item.serverKey === server.key)
      return saved ? [saved] : server.tools === undefined ? [] : [{ expertKey: source.key, serverKey: server.key!, tools: server.tools }]
    }))
  }

  async loadExpertTools(sources: readonly ExpertMcpSource[], owner: ExpertMcpOwner, previous: readonly ExpertMcpDiscovery[], signal?: AbortSignal): Promise<ExpertMcpDiscovery[]> {
    const discoveries = this.expertDiscoveries(sources, previous)
    return Promise.all(sources.flatMap(source => source.servers.filter(server => server.enabled).map(async (definition, index) => {
      signal?.throwIfAborted()
      const identity = { expertKey: source.key, serverKey: definition.key! }
      if (definition.resolutionError) return { ...identity, error: definition.resolutionError }
      const server = expertMcpRuntimeServer(definition, index)
      let entry: ExpertMcpRuntimeEntry | undefined
      try {
        if (owner.closed) throw new Error('Expert MCP task has ended.')
        const saved = discoveries.find(item => item.expertKey === source.key && item.serverKey === definition.key)
        if (saved?.tools !== undefined) {
          this.expertTools([{ ...source, servers: [definition] }], owner, [saved])
          return saved
        }
        const runtime = await this.expertRuntime(source.key, server, owner)
        entry = this.expertRuntimes.get(this.expertRuntimeKey(source.key, server))
        signal?.throwIfAborted()
        if (!runtime.isReady) await waitForStart(runtime.start('expert_load'), signal)
        signal?.throwIfAborted()
        if (owner.closed) throw new Error('Expert MCP task has ended.')
        if (!runtime.isReady) throw new Error(`MCP 启动失败 (${server.name}): ${runtime.status().lastError ?? '启动已取消或连接已停止。'}`)
        return this.expertDiscoveries([{ ...source, servers: [definition] }])[0]
      } catch (error) {
        signal?.throwIfAborted()
        return { ...identity, error: mcpErrorMessage(error, server.httpHeaders) }
      } finally {
        if (entry) await this.finishExpertCall(entry, owner)
      }
    })))
  }

  private expertRuntimeKey(scope: string, server: McpServerConfig): string {
    return `${scope}:${server.key}:${runtimeKey(server)}`
  }

  private async expertRuntime(scope: string, server: McpServerConfig, owner?: ExpertMcpOwner): Promise<McpServerRuntime> {
    this.assertOpen()
    return this.enqueueMutation(async () => {
      this.assertOpen()
      if (owner?.closed) throw new Error('Expert MCP task has ended.')
      if (this.deletedExperts.has(scope)) throw new Error('Expert package was removed.')
      if (!(await getMcpRuntimeConfigSnapshot()).enabled) throw new Error('MCP is disabled.')
      const key = this.expertRuntimeKey(scope, server)
      const found = this.expertRuntimes.get(key)
      if (found) {
        if (owner) { found.owners.add(owner); found.calls++; owner.connections.add(key) }
        return found.runtime
      }
      if (!await hasExpertMcpPackage(scope)) throw new Error('Expert package is unavailable.')
      // Retire idle obsolete definitions. Frozen tasks can recreate them without reading edited settings.
      for (const [otherKey, item] of this.expertRuntimes) {
        if (item.scope === scope && item.server.key === server.key && !item.owners.size && !item.calls && !item.runtime.hasLiveWork()) {
          await item.runtime.stop('config_changed')
          this.expertRuntimes.delete(otherKey)
        }
      }
      // Availability belongs to each frozen task; the shared connection serves their union.
      const frozen = { ...structuredClone(server), enabled: true, disabledTools: [] }
      const runtime: McpServerRuntime = new McpServerRuntime(frozen, () => this.broadcastExpert(scope),
        () => this.lifecycle === 'open' && !this.deletedExperts.has(scope) && this.expertRuntimes.get(key)?.runtime === runtime, {
          current: async () => frozen,
          save: async catalog => {
            // Editing a package does not change an already frozen task's definition.
            await saveExpertMcpCatalog(scope, frozen.key!, catalog)
            frozen.toolCatalog = catalog
            return true
          }
        })
      this.expertRuntimes.set(key, { scope, server: frozen, runtime, owners: new Set(owner ? [owner] : []), calls: owner ? 1 : 0 })
      owner?.connections.add(key)
      return runtime
    })
  }

  async releaseExpertConnections(owner: ExpertMcpOwner): Promise<void> {
    owner.closed = true
    await this.enqueueMutation(async () => {
      for (const key of owner.connections) this.expertRuntimes.get(key)?.owners.delete(owner)
      await this.releaseDetachedExpertConnections(owner)
    })
  }

  async reconcileExpertConnections(owner: ExpertMcpOwner, sources: readonly ExpertMcpSource[]): Promise<void> {
    const keep = new Set(sources.flatMap(source => source.servers.filter(server => server.enabled && !server.resolutionError)
      .map((server, index) => this.expertRuntimeKey(source.key, expertMcpRuntimeServer(server, index)))))
    await this.enqueueMutation(async () => {
      for (const key of owner.connections) if (owner.closed || !keep.has(key)) this.expertRuntimes.get(key)?.owners.delete(owner)
      await this.releaseDetachedExpertConnections(owner)
    })
  }

  private async releaseDetachedExpertConnections(owner: ExpertMcpOwner): Promise<void> {
    const released = await Promise.allSettled([...owner.connections].map(async key => {
      const entry = this.expertRuntimes.get(key)
      if (!entry) { owner.connections.delete(key); return }
      if (entry.owners.has(owner)) return
      if (!entry.owners.size && !entry.calls) {
        await entry.runtime.stop('shutdown')
        this.expertRuntimes.delete(key)
      }
      if (!entry.calls) owner.connections.delete(key)
    }))
    const failures = released.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
    if (failures.length) throw new AggregateError(failures, 'Failed to release every expert MCP connection.')
  }

  private async finishExpertCall(entry: ExpertMcpRuntimeEntry, owner: ExpertMcpOwner): Promise<void> {
    entry.calls--
    if (owner.closed) await this.releaseExpertConnections(owner)
    else if (!entry.owners.has(owner)) await this.enqueueMutation(() => this.releaseDetachedExpertConnections(owner))
  }

  async stopExpert(scope: string): Promise<void> {
    this.deletedExperts.add(scope)
    await this.enqueueMutation(async () => {
      const stopped = await Promise.allSettled([...this.expertRuntimes].filter(([, entry]) => entry.scope === scope).map(async ([key, entry]) => {
        await entry.runtime.stop('deleted')
        this.expertRuntimes.delete(key)
      }))
      const failures = stopped.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
      if (failures.length) throw new AggregateError(failures, 'Failed to stop every expert MCP connection.')
    })
  }

  async expertStatus(source: ExpertMcpSource, running?: { id: string; value: boolean }): Promise<McpToolStatus> {
    this.assertOpen()
    await this.enqueueMutation(async () => {
      const current = new Set(source.servers.filter(server => !server.resolutionError).map((server, index) => this.expertRuntimeKey(source.key, expertMcpRuntimeServer(server, index))))
      for (const [key, entry] of this.expertRuntimes) if (entry.scope === source.key && !current.has(key) && !entry.owners.size && !entry.calls) {
        await entry.runtime.stop('config_changed')
        this.expertRuntimes.delete(key)
      }
    })
    if (running) {
      const server = source.servers.find(item => item.id === running.id)
      if (!server) throw new Error('Expert MCP server does not exist.')
      if (running.value) {
        if (server.resolutionError) throw new Error(server.resolutionError)
        const runtime = await this.expertRuntime(source.key, expertMcpRuntimeServer(server, source.servers.indexOf(server)))
        void runtime.start('manual_start'); await runtime.waitForCurrentOperation()
      } else await this.enqueueMutation(async () => {
        for (const entry of this.expertRuntimes.values()) if (entry.scope === source.key && entry.server.key === server.key) await entry.runtime.stop('manual')
      })
    }
    const runtimes = source.servers.flatMap((server, index) => {
      if (server.resolutionError) return []
      const config = expertMcpRuntimeServer(server, index)
      return [this.expertRuntimes.get(this.expertRuntimeKey(source.key, config))?.runtime
        ?? new McpServerRuntime(config, () => {}, () => false)]
    })
    const status = this.statusFor(runtimes)
    status.servers = source.servers.map((server, index) => ({ ...(status.servers.find(item => item.id === server.id)
      ?? { id: server.id, name: server.name, type: server.type, state: 'failed' as const, toolCount: server.tools?.length ?? 0,
        toolNames: server.tools?.map(tool => `mcp__${server.id}__${tool.name}`) ?? [], lastError: server.resolutionError }), index,
      disabledTools: server.disabledTools.map(name => `mcp__${server.id}__${name}`) }))
    status.errors.push(...source.servers.flatMap((server, index) => server.resolutionError ? [{ id: server.id, name: server.name, index, error: server.resolutionError }] : []))
    status.loaded.push(...source.servers.flatMap((server, index) => server.resolutionError && server.tools !== undefined
      ? [{ id: server.id, name: server.name, index, toolCount: server.tools.length, toolNames: server.tools.map(tool => `mcp__${server.id}__${tool.name}`) }] : []))
    status.loaded.sort((a, b) => a.index - b.index)
    return status
  }

  private statusFor(runtimes: McpServerRuntime[]): McpToolStatus {
    const results = runtimes.map(runtime => runtime.result())
    return { servers: runtimes.map(runtime => runtime.status()), loaded: results.flatMap(result => result.loaded),
      errors: results.flatMap(result => result.errors), tools: runtimes.flatMap(runtime => runtime.catalogDefinitions().map(serializeToolDefinition)),
      toolNames: runtimes.flatMap(runtime => runtime.status().toolNames) }
  }

  private broadcastExpert(key: string): void {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('experts:mcpStatusChanged', key)
  }

  async loadFromCurrentConfig(): Promise<McpToolStatus> {
    this.assertOpen()
    return this.enqueueMutation(() => this.applyCurrentConfig())
  }

  async runtimeFromCurrentConfig(): Promise<McpToolLoadResult> {
    this.assertOpen()
    return this.enqueueMutation(async () => {
      // Chat preparation reads saved definitions without opening connections.
      await this.applyCurrentConfig()
      return this.aggregate()
    })
  }

  private async applyCurrentConfig(): Promise<McpToolStatus> {
    const config = await getMcpRuntimeConfigSnapshot()
    this.configurationErrors = config.errors ?? []
    this.unavailableCatalogs = config.unavailableCatalogs ?? []
    if (!config.enabled) {
      await this.stopAll('disabled')
      return this.broadcast()
    }

    await this.reconcileServers(config.servers)
    for (const server of config.servers) {
      const runtime = this.runtimes.get(serverId(server))
      if (!runtime) continue
      if (!runtime.matches(server)) await runtime.stop('config_changed')
      runtime.updateServer(server)
    }
    return this.broadcast()
  }

  private async reconcileServers(servers: McpServerConfig[]): Promise<void> {
    const activeIds = new Set(servers.map(serverId))
    const stale = Array.from(this.runtimes.values()).filter((runtime) => !activeIds.has(runtime.id))
    await Promise.all(stale.map(async (runtime) => {
      await runtime.stop('deleted')
      if (this.runtimes.get(runtime.id) === runtime) this.runtimes.delete(runtime.id)
    }))

    for (const server of servers) {
      let runtime = this.runtimes.get(serverId(server))
      if (!runtime) {
        runtime = new McpServerRuntime(server, () => this.broadcast(),
          () => this.lifecycle === 'open' && this.runtimes.get(server.id) === runtime)
        this.runtimes.set(runtime.id, runtime)
      }
    }
  }

  private aggregate(): McpToolLoadResult {
    const results = Array.from(this.runtimes.values()).map((runtime) => runtime.result())
    return asMcpToolLoadResult(
      results.flatMap((result) => result.tools),
      results.flatMap((result) => result.loaded),
      [...results.flatMap((result) => result.errors), ...this.configurationErrors.map(server => ({ id: server.id, name: server.name, index: server.index, error: server.lastError! }))]
    )
  }

  private async stopAll(reason: 'disabled' | 'shutdown'): Promise<void> {
    const current = [...this.runtimes.values(), ...[...this.expertRuntimes.values()].map(item => item.runtime)]
    const stopped = await Promise.allSettled(current.map((runtime) => runtime.stop(reason)))
    stopped.forEach((result, index) => {
      const runtime = current[index]
      if (result.status === 'fulfilled' && runtime && this.runtimes.get(runtime.id) === runtime) {
        this.runtimes.delete(runtime.id)
      }
      if (result.status === 'fulfilled') for (const [key, item] of this.expertRuntimes) if (item.runtime === runtime) this.expertRuntimes.delete(key)
    })
    const failures = stopped.flatMap((result) => (
      result.status === 'rejected' ? [result.reason] : []
    ))
    if (failures.length > 0) {
      throw new AggregateError(failures, 'Failed to stop every MCP server runtime.')
    }
  }

  private enqueueMutation<T>(operation: () => Promise<T>): Promise<T> {
    this.pendingMutations += 1
    const result = this.mutationTail.then(operation, operation).finally(() => { this.pendingMutations -= 1 })
    this.mutationTail = result.then(() => undefined, () => undefined)
    return result
  }

  private assertOpen(): void {
    if (this.lifecycle !== 'open') {
      throw new Error('MCP runtime is unavailable while application data is closing.')
    }
  }

  private currentStatus(): McpToolStatus {
    const result = this.aggregate()
    return {
      servers: [...Array.from(this.runtimes.values()).map((runtime) => runtime.status()), ...this.configurationErrors].sort((a, b) => a.index - b.index),
      loaded: [...result.loaded, ...this.unavailableCatalogs].sort((a, b) => a.index - b.index),
      errors: result.errors,
      tools: Array.from(this.runtimes.values()).flatMap(runtime => runtime.catalogDefinitions().map(serializeToolDefinition)),
      toolNames: Array.from(this.runtimes.values()).flatMap(runtime => runtime.status().toolNames)
    }
  }

  private broadcast(): McpToolStatus {
    const status = this.currentStatus()
    this.cachedStatus = status
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send('mcp:status', status)
    }
    return status
  }
}

const mcpRuntimeManager = new McpRuntimeManager()

export function hasMcpWork(): boolean { return mcpRuntimeManager.hasLiveWork() }

export async function closeCachedMcpRuntime(): Promise<void> {
  await mcpRuntimeManager.shutdown()
}

export async function reopenCachedMcpRuntime(): Promise<void> {
  await mcpRuntimeManager.reopen()
}

export async function getCachedMcpRuntime(): Promise<McpToolLoadResult> {
  return mcpRuntimeManager.runtimeFromCurrentConfig()
}

/** Read available definitions without connecting, waiting, or changing servers. */
export function getLoadedMcpRuntime(): McpToolLoadResult {
  return mcpRuntimeManager.currentTools()
}

export async function loadMcpRuntimeForCurrentConfig(): Promise<McpToolStatus> {
  return mcpRuntimeManager.loadFromCurrentConfig()
}

export function getCachedMcpStatus(): McpToolStatus | null {
  return mcpRuntimeManager.status
}

export async function setMcpServerRunning(id: string, running: boolean): Promise<McpToolStatus> {
  return mcpRuntimeManager.setServerRunning(id, running)
}

export function getExpertMcpTools(sources: readonly ExpertMcpSource[], discoveries: readonly ExpertMcpDiscovery[] = []): ToolDefinition[] { return mcpRuntimeManager.expertTools(sources, undefined, discoveries) }
export function createExpertMcpLease() {
  const owner: ExpertMcpOwner = { closed: false, connections: new Set() }
  return { tools: (sources: readonly ExpertMcpSource[], discoveries: readonly ExpertMcpDiscovery[] = []) => mcpRuntimeManager.expertTools(sources, owner, discoveries),
    load: (sources: readonly ExpertMcpSource[], previous: readonly ExpertMcpDiscovery[] = [], signal?: AbortSignal) => mcpRuntimeManager.loadExpertTools(sources, owner, previous, signal),
    discoveries: (sources: readonly ExpertMcpSource[], previous: readonly ExpertMcpDiscovery[] = []) => mcpRuntimeManager.expertDiscoveries(sources, previous),
    reconcile: (sources: readonly ExpertMcpSource[]) => mcpRuntimeManager.reconcileExpertConnections(owner, sources),
    close: () => mcpRuntimeManager.releaseExpertConnections(owner) }
}
export function stopExpertMcp(key: string): Promise<void> { return mcpRuntimeManager.stopExpert(key) }
export function getExpertMcpStatus(source: ExpertMcpSource, running?: { id: string; value: boolean }): Promise<McpToolStatus> {
  return mcpRuntimeManager.expertStatus(source, running)
}
