import { directoryReference, fixtureKey, registerExpertFixtures } from '../../test/resourceFixtures'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import Database from 'better-sqlite3'
import { emptyExpertCapabilities } from '@shared/expert'
import { serializeToolManifest } from '@shared/customTools'
import { seedBuiltinAgentRegistration, defaultWorkspaceProject, previewConfig } from '../../test/agentConfigurationFixture'
import { NativeConversationDatabase } from './nativeConversationDatabase'
import { SqliteMemoryStore } from '../../test/legacyMemoryFixture'
import { FileEditStore } from '../fileEditStore'
import { ManagedCallService } from './managedCallService'
import { createConversationInstance } from './conversationInstance'
import { NativeAgentRuntime } from './nativeAgentRuntime'
import { NativeRuntimeCoordinator } from './nativeRuntimeCoordinator'
import { AgentStorage } from './agentStorage'
import type { ConversationExpertResources } from './conversationExperts'
import { listSkillSnapshot } from '../skillsStore'
import type { RunObserver } from '../../runtime/runExecution'
import type { Project } from '@shared/types'
import { createServer } from 'node:http'
import { validateExpertMcpServers } from '@shared/expertMcp'
import { freezeExpertMcp } from '../expertMcpConfiguration'
import { createExpertMcpLease, getExpertMcpStatus, stopExpertMcp } from '../mcpRuntimeService'
import { readExpertPackages } from '../expertPackages'
import * as mcpClients from '../mcpTools'

async function startExpertMcpFixture(onCall: () => void = () => {}, onInitialize: () => void = () => {}) {
  const remote = createServer((request, response) => {
    void (async () => {
      if (request.method !== 'POST') { response.writeHead(405).end(); return }
      let body = ''; for await (const chunk of request) body += chunk
      const input = JSON.parse(body)
      if (input.id === undefined) { response.writeHead(202).end(); return }
      if (input.method === 'initialize') onInitialize()
      if (request.url === '/broken') {
        response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: input.id, error: { code: -32000, message: 'MCP_FIXTURE_FAILURE' } })); return
      }
      if (input.method === 'tools/call') onCall()
      const result = input.method === 'initialize'
        ? { protocolVersion: input.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'expert-fixture', version: '1' } }
        : input.method === 'tools/list' ? { tools: [{ name: 'ping', description: 'Ping', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }] }
          : { content: [{ type: 'text', text: 'EXPERT_MCP_RESPONSE' }] }
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: input.id, result }))
    })().catch(error => response.writeHead(500).end(String(error)))
  })
  await new Promise<void>(resolve => remote.listen(0, '127.0.0.1', resolve))
  return remote
}

it.each(['missing', 'packaged', 'changed', 'failure'])('loads expert MCP from %s tools, continues the conversation and releases connections', async mode => {
  let calls = 0, initializations = 0
  const remote = await startExpertMcpFixture(() => { calls++ }, () => { initializations++ })
  const global = new Database(':memory:')
  const database = NativeConversationDatabase.open(join(fixtures.root, `mcp-integration-${mode}.sqlite`), {
    attachmentRoot: join(fixtures.root, 'attachments'), memoryStore: new SqliteMemoryStore(global), fileEditStore: new FileEditStore(join(fixtures.root, 'edits')) })
  const managedCalls = new ManagedCallService(database.managed, database.results)
  const snapshot = previewConfig()
  try {
    const project = { ...defaultWorkspaceProject(), sourceFolders: [fixtures.root], capabilities: emptyExpertCapabilities() }
    const url = `http://127.0.0.1:${(remote.address() as import('node:net').AddressInfo).port}`
    snapshot.experts = [{ id: 'mcp-expert', name: 'MCP expert', description: 'Use package MCP', enabled: true, capabilities: emptyExpertCapabilities(),
      mcpServers: validateExpertMcpServers([{ id: 'local', type: 'http', enabled: true, url: `${url}/mcp`,
        ...(['packaged', 'changed'].includes(mode) ? { tools: [{ name: mode === 'changed' ? 'old_ping' : 'ping', description: 'Ping', input_schema: { type: 'object' }, annotations: { readOnlyHint: true } }] } : {}) },
        ...(mode === 'failure' ? [{ id: 'broken', type: 'http', enabled: true, url: `${url}/broken` }] : [])]) }]
    await registerExpertFixtures(fixtures.root, snapshot)
    fixtures.project.mockResolvedValue(project); fixtures.config.mockResolvedValue(snapshot)
    const source = freezeExpertMcp(snapshot.experts[0])[0]
    expect(initializations).toBe(0)
    const thread = database.createThread({ modelConfigId: 'preview-model', accessMode: 'full_access' })
    const runId = 'expert-mcp'
    database.runs.createRun({ threadId: thread.id, runId, operation: 'agent', message: { id: 'mcp-input', value: { id: 'mcp-input', kind: 'user', content: 'Use expert MCP', context: { runId } } } })
    const requests: { tools?: { function: { name: string } }[]; messages: unknown[] }[] = []
    const providerFetch: typeof fetch = async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)))
      if (requests.length === 1) expect(initializations).toBe(0)
      if (requests.length === 2 && ['packaged', 'changed'].includes(mode)) expect(initializations).toBe(0)
      const call = requests.length === 1 ? { name: 'load_expert', arguments: { ids: ['mcp-expert'] } }
        : requests.length === 2 ? { name: mode === 'changed' ? 'mcp__local__old_ping' : 'mcp__local__ping', arguments: {} }
          : mode === 'changed' && requests.length === 3 ? { name: 'mcp__local__ping', arguments: {} } : undefined
      return Response.json({ id: randomUUID(), object: 'chat.completion', created: 1, model: 'preview-model',
        choices: [{ index: 0, finish_reason: call ? 'tool_calls' : 'stop', message: { role: 'assistant', content: call ? '' : 'Done',
          ...(call ? { tool_calls: [{ id: randomUUID(), type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } }] } : {}) } }] })
    }
    const instance = await createConversationInstance(thread, database.resources, snapshot, { requestId: runId, prepareWorkspace: false, managedCalls, providerFetch }, database.execution)
    try {
      const observer: RunObserver = { started: vi.fn(), startModel: () => 'observation', discardModel: vi.fn(), model: vi.fn(), tool: vi.fn(), approval: vi.fn(), committed: async () => {} }
      const result = await instance.execution.execute('input', { threadId: thread.id, runId, signal: new AbortController().signal }, observer)
      expect(result.result.status, JSON.stringify(result, (_key, value) => value instanceof Error ? value.stack : value)).toBe('fulfilled')
      expect(requests).toHaveLength(mode === 'changed' ? 4 : 3)
      expect(requests[0].tools?.map(tool => tool.function.name)).not.toContain('mcp__local__ping')
      expect(requests[1].tools?.map(tool => tool.function.name)).toContain(mode === 'changed' ? 'mcp__local__old_ping' : 'mcp__local__ping')
      if (mode === 'changed') {
        expect(requests[2].tools?.map(tool => tool.function.name)).toContain('mcp__local__ping')
        expect(requests[2].tools?.map(tool => tool.function.name)).not.toContain('mcp__local__old_ping')
      }
      if (mode === 'failure') {
        expect(JSON.stringify(requests[1].messages)).toContain('mcp_errors')
        expect(JSON.stringify(requests[1].messages)).toContain('MCP_FIXTURE_FAILURE')
        expect(JSON.stringify(requests[1].messages)).not.toContain(source.key)
      }
      expect(JSON.stringify(requests.at(-1)!.messages)).toContain('EXPERT_MCP_RESPONSE')
      expect((await readExpertPackages(fixtures.root)).find(item => item.id === 'mcp-expert')?.mcpServers?.[0].tools?.[0].name).toBe('ping')
      expect(calls).toBe(1)
    } finally { await instance.dispose() }
    expect((await getExpertMcpStatus(source)).servers[0].state).toBe('idle')
  } finally {
    await managedCalls.shutdown(); database.close(); global.close()
    remote.closeAllConnections(); await new Promise<void>(resolve => remote.close(() => resolve()))
  }
})

it.each([false, true])('releases expert MCP after resumed initialization fails (shared connection: %s)', async shared => {
  const remote = await startExpertMcpFixture()
  let scope: string | undefined
  const global = new Database(':memory:')
  const database = NativeConversationDatabase.open(join(fixtures.root, `init-failure-${shared}.sqlite`), {
    attachmentRoot: join(fixtures.root, 'attachments'), memoryStore: new SqliteMemoryStore(global), fileEditStore: new FileEditStore(join(fixtures.root, 'edits')) })
  const managedCalls = new ManagedCallService(database.managed, database.results)
  const snapshot = previewConfig()
  try {
    const project = { ...defaultWorkspaceProject(), sourceFolders: [fixtures.root], capabilities: emptyExpertCapabilities() }
    snapshot.experts = [{ id: `init-failure-${shared}`, name: 'MCP expert', description: 'Use package MCP', enabled: true, capabilities: emptyExpertCapabilities(),
      mcpServers: validateExpertMcpServers([{ id: 'local', type: 'http', enabled: true, url: `http://127.0.0.1:${(remote.address() as import('node:net').AddressInfo).port}/mcp` }]) }]
    await registerExpertFixtures(fixtures.root, snapshot)
    fixtures.project.mockResolvedValue(project); fixtures.config.mockResolvedValue(snapshot)
    await getExpertMcpStatus(freezeExpertMcp(snapshot.experts![0])[0], { id: 'local', value: true })
    snapshot.experts = await readExpertPackages(fixtures.root)
    const source = freezeExpertMcp(snapshot.experts[0])[0]
    scope = source.key
    const otherTask = shared ? createExpertMcpLease() : undefined
    if (otherTask) expect(otherTask.tools([source])).toHaveLength(1)
    const thread = database.createThread({ modelConfigId: 'preview-model', accessMode: 'full_access' })
    const runId = 'resume'
    database.runs.createRun({ threadId: thread.id, runId, operation: 'agent', message: { id: 'resume-input', value: { id: 'resume-input', kind: 'user', content: 'Use expert MCP', context: { runId } } } })
    const initial = await createConversationInstance(thread, database.resources, snapshot, { requestId: runId, prepareWorkspace: false, managedCalls }, database.execution)
    await initial.dispose()
    expect(database.runs.store.load(thread.id)).toBeUndefined()
    database.runs.store.start({ threadId: thread.id, runId, expectedRevisionId: database.runs.store.readHead(thread.id)?.revisionId, messages: [{ id: 'started-input', value: { kind: 'user', content: 'Use expert MCP' } }],
      context: { modelCalls: 1, todos: [], loadedExpert: [`init-failure-${shared}`] } })
    const unusableWorkspace = join(fixtures.root, `not-a-directory-${shared}`)
    await writeFile(unusableWorkspace, 'this file blocks workspace preparation')
    project.sourceFolders = [unusableWorkspace]
    await expect(createConversationInstance(thread, database.resources, snapshot, { requestId: runId, prepareWorkspace: true, managedCalls }, database.execution)).rejects.toThrow(/EEXIST|ENOTDIR/)
    if (otherTask) {
      expect((await getExpertMcpStatus(source)).servers[0].state).toBe('ready')
      await otherTask.close()
    }
    expect((await getExpertMcpStatus(source)).servers[0].state).toBe('idle')
  } finally {
    if (scope) await stopExpertMcp(scope)
    await managedCalls.shutdown(); database.close(); global.close()
    remote.closeAllConnections(); await new Promise<void>(resolve => remote.close(() => resolve()))
  }
})

it('lets each child load its own expert independently of the project and releases it at child completion', async () => {
  const project: Project = { ...defaultWorkspaceProject(), sourceFolders: [fixtures.root], expert: { mode: 'off', ids: [] }, capabilities: emptyExpertCapabilities() }
  const snapshot = previewConfig()
  const skillDirectory = join(fixtures.root, 'child-skills')
  await writeSkill(skillDirectory, 'child-guide', 'CHILD_PRIVATE_SKILL', 'Child skill instructions.')
  const toolDirectory = join(fixtures.root, 'child-tools')
  await writeTool(toolDirectory)
  const directory = join(fixtures.root, 'fixture-experts', 'child-expert')
  await mkdir(directory, { recursive: true })
  snapshot.experts = [
    { id: 'reader-id', name: 'reader', description: 'Read delegated files', additionalPrompt: 'CHILD_EXPERT_INSTRUCTIONS', enabled: true, directory, externalReferences: [external('skill', skillDirectory), external('tool', toolDirectory)],
      capabilities: { ...emptyExpertCapabilities(), tools: ['read_file'], customTools: { mode: 'all', project: false, entries: [] }, skills: { mode: 'default', project: false, entries: [] } } },
    { id: 'disabled', name: 'disabled', description: 'Globally disabled', enabled: false, capabilities: emptyExpertCapabilities() }
  ]
  await registerExpertFixtures(fixtures.root, snapshot)
  const childDirectory = join(fixtures.root, 'subagents', 'selective-child')
  await writeSkill(join(childDirectory, 'skills'), 'disabled-child-guide', 'DISABLED_CHILD_PACKAGE_SKILL', 'Unselected child instructions.')
  await writeTool(join(childDirectory, 'tools'), 'disabled_child_probe')
  await writeFile(join(childDirectory, 'AGENT.json'), JSON.stringify({ version: 0, id: 'selective-child', name: 'Selective child', description: 'Choose package resources.' }))
  await writeFile(join(childDirectory, 'PROMPT.md'), 'Complete the delegated task.')
  const registeredChild = (await (await import('../subagentPackages')).readSubagentPackages(fixtures.root)).find(agent => agent.id === 'selective-child')!
  const childCapabilities = emptyExpertCapabilities()
  childCapabilities.skills.sourceModes = { [`subagent:${registeredChild.key}:skill:${registeredChild.packageSkillSource!.id}`]: 'off' }
  childCapabilities.customTools.sourceModes = { [`subagent:${registeredChild.key}:tool:${registeredChild.packageToolSource!.id}`]: 'off' }
  fixtures.project.mockResolvedValue(project); fixtures.config.mockResolvedValue(snapshot)
  await writeFile(join(fixtures.root, 'child.txt'), 'CHILD_EXPERT_CONTENT')
  const global = new Database(':memory:')
  const database = NativeConversationDatabase.open(join(fixtures.root, 'child.sqlite'), {
    attachmentRoot: join(fixtures.root, 'attachments'), memoryStore: new SqliteMemoryStore(global), fileEditStore: new FileEditStore(join(fixtures.root, 'edits')) })
  const managedCalls = new ManagedCallService(database.managed, database.results)
  const parent = database.createThread({ modelConfigId: 'preview-model' })
  database.runs.createRun({ threadId: parent.id, runId: 'parent', operation: 'agent', message: { id: 'parent-input', value: { id: 'parent-input', kind: 'user', content: 'Delegate', context: { runId: 'parent' } } } })
  database.execution.configuration.resolveRunConfiguration({ threadId: parent.id, runId: 'parent' }, { codingMode: false, capabilities: project.capabilities, customTools: [] })
  const observer: RunObserver = { started: vi.fn(), startModel: () => 'observation', discardModel: vi.fn(), model: vi.fn(), tool: vi.fn(), approval: vi.fn(), committed: async () => {} }
  try {
    for (const expert of [{ mode: 'custom' as const, ids: [fixtureKey('reader-id'), fixtureKey('disabled')] }, undefined, { mode: 'all' as const, ids: [] }]) {
      const call = database.runs.createSubagentCall({ id: randomUUID(), ownerThreadId: parent.id, parentThreadId: parent.id, parentRunId: 'parent',
        childThreadId: randomUUID(), childRunId: randomUUID(), description: 'Read the delegated file.',
        config: { ...snapshot.subagents[0], key: registeredChild.key, preset: undefined, builtIn: false, name: 'reader-child', expert, capabilities: childCapabilities },
        childThread: { title: 'Child', projectId: parent.projectId, modelConfigId: 'preview-model' } })
      expect(call.config.expert).toEqual(expert)
      const requests: { tools?: { function: { name: string } }[]; messages: { role: string; content: string }[] }[] = []
      const providerFetch: typeof fetch = async (_url, init) => {
        requests.push(JSON.parse(String(init?.body)))
        const tool = expert && requests.length < 3 ? requests.length === 1
          ? { name: 'load_expert', arguments: { ids: ['reader-id'] } }
          : { name: 'read_file', arguments: { path: 'child.txt' } } : undefined
        return Response.json({ id: randomUUID(), object: 'chat.completion', created: 1, model: 'preview-model',
          choices: [{ index: 0, finish_reason: tool ? 'tool_calls' : 'stop', message: { role: 'assistant', content: tool ? '' : 'Done',
            ...(tool ? { tool_calls: [{ id: randomUUID(), type: 'function', function: { name: tool.name, arguments: JSON.stringify(tool.arguments) } }] } : {}) } }] })
      }
      const child = database.getThread(call.childThreadId)!
      const instance = await createConversationInstance(child, database.resources, snapshot, { requestId: call.childRunId, subagentCall: call, prepareWorkspace: false, managedCalls, providerFetch }, database.execution)
      try {
        const result = await instance.execution.execute('input', { threadId: child.id, runId: call.childRunId, signal: new AbortController().signal }, observer)
        expect(result.result.status, JSON.stringify(result, (_key, value) => value instanceof Error ? value.stack : value)).toBe('fulfilled')
        expect(result.observationErrors).toEqual([])
        const names = requests.map(request => request.tools?.map(tool => tool.function.name) ?? [])
        for (const [index, request] of requests.entries()) {
          expect(names[index]).not.toContain('disabled_child_probe')
          expect(JSON.stringify(request.messages)).not.toContain('DISABLED_CHILD_PACKAGE_SKILL')
        }
        expect(JSON.stringify(requests[0].messages)).not.toContain('CHILD_PRIVATE_SKILL')
        expect(JSON.stringify(requests[0].messages)).not.toContain('CHILD_EXPERT_INSTRUCTIONS')
        expect(names[0]).not.toContain('read_file')
        expect(names[0]).not.toContain('private_probe')
        if (expert) {
          const loaded = requests[1].messages.find(message => message.role === 'tool' && message.content.includes('"loaded"'))
          expect(JSON.parse(loaded!.content)).toEqual({ loaded: [{ id: 'reader-id', name: 'reader' }] })
          expect(names[0]).toContain('load_expert')
          expect(names[1]).toContain('read_file')
          expect(names[1]).toContain('private_probe')
          expect(JSON.stringify(requests[1].messages)).toContain('CHILD_PRIVATE_SKILL')
          expect(requests[1].messages[0].content).toContain('<expert_instruction id="reader-id" name="reader">\nCHILD_EXPERT_INSTRUCTIONS\n</expert_instruction>')
          expect(JSON.stringify(requests[2].messages)).toContain('CHILD_EXPERT_CONTENT')
          expect(JSON.stringify(requests[0].messages)).toContain('delegated task')
          expect(JSON.stringify(requests[0].messages)).not.toContain('Globally disabled')
        } else expect(names[0]).not.toContain('load_expert')
        expect(database.runs.store.load(child.id)?.phase).toBe('completed')
        expect(database.runs.store.load(child.id)?.context.loadedExpert).toBeUndefined()
        expect(database.runs.store.load(parent.id)?.context.loadedExpert).toBeUndefined()
      } finally { await instance.dispose() }
    }
    expect(project.expert?.mode).toBe('off')
    expect(project.capabilities.tools).toEqual([])
  } finally { await managedCalls.shutdown(); database.close(); global.close() }
})

it.each([false, true])('uses public IDs with a frozen catalog across reopening (package resources: %s)', async packaged => {
  const publicId = randomUUID()
  const project: Project = { ...defaultWorkspaceProject(), sourceFolders: [fixtures.root],
    expert: { mode: 'custom', ids: [fixtureKey(publicId)] }, capabilities: emptyExpertCapabilities() }
  const snapshot = previewConfig()
  const packageDirectory = join(fixtures.root, 'fixture-experts', packaged ? 'frozen-package' : 'external-owner')
  const skillsDirectory = packaged ? join(packageDirectory, 'skills') : join(fixtures.root, 'frozen-skills'), replacementDirectory = join(fixtures.root, 'replacement-skills')
  const toolsDirectory = packaged ? join(packageDirectory, 'tools') : join(fixtures.root, 'frozen-tools'), replacementTools = join(fixtures.root, 'replacement-tools')
  await writeTool(toolsDirectory)
  await writeTool(replacementTools, 'replacement_probe')
  const skillFile = await writeSkill(skillsDirectory, 'frozen-guide', 'FROZEN_PRIVATE_SKILL', 'FROZEN_EXPERT_CONTENT')
  await writeSkill(replacementDirectory, 'replacement-guide', 'REPLACEMENT_PRIVATE_SKILL', 'Replacement instructions.')
  await mkdir(packageDirectory, { recursive: true })
  snapshot.experts = [{ id: publicId, name: 'read-files', description: 'Read frozen project files', additionalPrompt: 'FROZEN_EXPERT_INSTRUCTIONS',
    enabled: true, directory: packageDirectory, ...(!packaged ? { externalReferences: [external('skill', skillsDirectory), external('tool', toolsDirectory)] } : {}), capabilities: { ...emptyExpertCapabilities(), tools: ['read_file'], customTools: { mode: 'all', project: false, entries: [] },
      skills: { mode: 'default', project: false, entries: [] } } }]
  await registerExpertFixtures(fixtures.root, snapshot)
  fixtures.project.mockResolvedValue(project); fixtures.config.mockResolvedValue(snapshot)
  const global = new Database(':memory:')
  const file = join(fixtures.root, `frozen-${packaged}.sqlite`)
  const open = () => NativeConversationDatabase.open(file, { attachmentRoot: join(fixtures.root, 'attachments'),
    memoryStore: new SqliteMemoryStore(global), fileEditStore: new FileEditStore(join(fixtures.root, 'edits')) })
  let database = open(), managedCalls = new ManagedCallService(database.managed, database.results)
  const thread = database.createThread({ modelConfigId: 'preview-model' })
  const observer: RunObserver = { started: vi.fn(), startModel: () => 'observation', discardModel: vi.fn(), model: vi.fn(), tool: vi.fn(), approval: vi.fn(), committed: async () => {} }
  const requests: { tools?: { function: { name: string } }[]; messages: { role: string; content: string }[] }[] = []
  const batches = [
    [{ name: 'load_expert', arguments: { ids: ['read-files'] } }],
    [{ name: 'load_expert', arguments: { ids: [publicId] } }],
    [{ name: 'read_file', arguments: { path: skillFile } }, { name: packaged ? 'private_probe' : 'changed_probe', arguments: { value: 'executed' } }]
  ]
  const providerFetch: typeof fetch = async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)))
    if (requests.length === 2) expect(database.runs.store.load(thread.id)?.context.loadedExpert).toBeUndefined()
    if (requests.length === 3) expect(database.runs.store.load(thread.id)?.context.loadedExpert).toEqual([publicId])
    const calls = batches[requests.length - 1]
    return Response.json({ id: randomUUID(), object: 'chat.completion', created: 1, model: 'preview-model',
      choices: [{ index: 0, finish_reason: calls ? 'tool_calls' : 'stop', message: { role: 'assistant', content: calls ? '' : 'Done',
        ...(calls ? { tool_calls: calls.map(call => ({ id: randomUUID(), type: 'function',
          function: { name: call.name, arguments: JSON.stringify(call.arguments) } })) } : {}) } }] })
  }
  try {
    database.runs.createRun({ threadId: thread.id, runId: 'frozen', operation: 'agent', message: { id: 'frozen-input',
      value: { id: 'frozen-input', kind: 'user', content: 'Read frozen file', context: { runId: 'frozen' } } } })
    const initial = await createConversationInstance(thread, database.resources, snapshot,
      { requestId: 'frozen', prepareWorkspace: false, managedCalls, providerFetch }, database.execution)
    await initial.dispose(); await managedCalls.shutdown(); database.close()
    snapshot.experts[0] = { ...snapshot.experts[0], name: 'renamed-reader', additionalPrompt: 'LATE_EXPERT_INSTRUCTIONS', skillDirectories: [directoryReference(replacementDirectory)], toolDirectories: [directoryReference(replacementTools)], capabilities: emptyExpertCapabilities() }
    await writeTool(toolsDirectory, 'changed_probe')
    await writeSkill(skillsDirectory, 'late-guide', 'ADDED_AFTER_FREEZE', 'Not in the frozen selection.')
    database = open(); managedCalls = new ManagedCallService(database.managed, database.results)
    for (const runId of ['frozen', 'next']) {
      if (runId === 'next') database.runs.createRun({ threadId: thread.id, runId, operation: 'agent', message: { id: 'next-input',
        value: { id: 'next-input', kind: 'user', content: 'Continue', context: { runId } } } })
      const instance = await createConversationInstance(database.getThread(thread.id)!, database.resources, snapshot,
        { requestId: runId, prepareWorkspace: false, managedCalls, providerFetch }, database.execution)
      try {
        const result = await instance.execution.execute('input', { threadId: thread.id, runId, signal: new AbortController().signal }, observer)
        expect(result.result.status, JSON.stringify(result, (_key, value) => value instanceof Error ? value.stack : value)).toBe('fulfilled')
        expect(result.observationErrors).toEqual([])
        expect(database.runs.store.load(thread.id)?.context.loadedExpert).toBeUndefined()
      } finally { await instance.dispose() }
    }
    expect(requests).toHaveLength(5)
    const firstPrompt = JSON.stringify(requests[0].messages)
    expect(firstPrompt).toContain('read-files')
    expect(firstPrompt).toContain(publicId)
    expect(firstPrompt).not.toContain('renamed-reader')
    expect(firstPrompt).not.toContain('FROZEN_PRIVATE_SKILL')
    expect(firstPrompt).not.toContain('FROZEN_EXPERT_INSTRUCTIONS')
    expect(requests[0].tools?.map(tool => tool.function.name)).not.toContain('private_probe')
    expect(JSON.stringify(requests[1].messages)).toContain('Requested expert is not available')
    const loaded = requests[2].messages.find(message => message.role === 'tool' && message.content.includes('"loaded"'))
    expect(JSON.parse(loaded!.content)).toEqual({ loaded: [{ id: publicId, name: 'read-files' }] })
    expect(requests[2].tools?.map(tool => tool.function.name)).toContain('read_file')
    expect(requests[2].tools?.map(tool => tool.function.name)).toContain(packaged ? 'private_probe' : 'changed_probe')
    expect(requests[2].tools?.map(tool => tool.function.name)).not.toContain(packaged ? 'changed_probe' : 'private_probe')
    expect(requests[2].tools?.map(tool => tool.function.name)).not.toContain('replacement_probe')
    const loadedPrompt = JSON.stringify(requests[2].messages[0])
    expect(loadedPrompt).toContain('FROZEN_PRIVATE_SKILL')
    expect(loadedPrompt).toContain('FROZEN_EXPERT_INSTRUCTIONS')
    expect(loadedPrompt).not.toContain('LATE_EXPERT_INSTRUCTIONS')
    expect(loadedPrompt).not.toContain('REPLACEMENT_PRIVATE_SKILL')
    expect(loadedPrompt.includes('ADDED_AFTER_FREEZE')).toBe(!packaged)
    expect(JSON.stringify(requests[3].messages)).toContain('FROZEN_EXPERT_CONTENT')
    expect(JSON.stringify(requests[3].messages)).toContain('PRIVATE_TOOL_RESULT:executed')
    expect(JSON.stringify(requests[4].messages[0])).toContain('renamed-reader')
    expect(requests[4].tools?.map(tool => tool.function.name)).not.toContain('read_file')
    expect(requests[4].tools?.map(tool => tool.function.name)).not.toContain('private_probe')
    expect(JSON.stringify(requests[4].messages[0])).not.toContain('FROZEN_PRIVATE_SKILL')
    expect(JSON.stringify(requests[4].messages)).not.toContain('FROZEN_EXPERT_INSTRUCTIONS')
    expect(JSON.stringify(requests[4].messages)).not.toContain('LATE_EXPERT_INSTRUCTIONS')
    expect(JSON.stringify(requests[4].messages)).not.toContain('<expert_instruction ')
    expect(project.expert?.ids).toEqual([fixtureKey(publicId)])
  } finally { await managedCalls.shutdown(); database.close(); global.close() }
})

it.each(['always', 'retain', 'release', 'off'].flatMap(mode => ['all', 'custom'].map(selection => ({ mode: mode as 'always' | 'retain' | 'release' | 'off', selection: selection as 'all' | 'custom' }))))('applies project $selection $mode mode across turns, restart and manual clearing', async ({ mode, selection }) => {
  const project: Project = { ...defaultWorkspaceProject(), sourceFolders: [fixtures.root], capabilities: emptyExpertCapabilities() }
  const snapshot = previewConfig()
  snapshot.experts = [{ id: `lifecycle-${mode}`, name: 'Lifecycle', description: 'Lifecycle instructions', additionalPrompt: 'LIFECYCLE_INSTRUCTIONS', enabled: true, defaultLoadMode: selection === 'all' && mode !== 'off' ? mode : 'release', capabilities: emptyExpertCapabilities() }]
  await registerExpertFixtures(fixtures.root, snapshot)
  const expert = snapshot.experts[0]
  project.expert = { mode: mode === 'off' && selection === 'all' ? 'off' : selection, ids: mode === 'off' ? [] : [expert.key!], lifecycles: { [expert.key!]: mode === 'off' ? 'release' : mode } }
  fixtures.project.mockResolvedValue(project); fixtures.config.mockResolvedValue(snapshot)
  const global = new Database(':memory:'), file = join(fixtures.root, `lifecycle-${mode}.sqlite`)
  const options = { attachmentRoot: join(fixtures.root, 'attachments'), memoryStore: new SqliteMemoryStore(global), fileEditStore: new FileEditStore(join(fixtures.root, 'edits')) }
  let database = NativeConversationDatabase.open(file, options), turn = 0
  const requests: { messages: { role: string; content: string }[] }[] = []
  const providerFetch: typeof fetch = async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)))
    const load = turn === 0 && requests.length === 1 && (mode === 'retain' || mode === 'release')
    return Response.json({ id: randomUUID(), object: 'chat.completion', created: 1, model: 'preview-model',
      choices: [{ index: 0, finish_reason: load ? 'tool_calls' : 'stop', message: { role: 'assistant', content: load ? '' : 'Done',
        ...(load ? { tool_calls: [{ id: randomUUID(), type: 'function', function: { name: 'load_expert', arguments: JSON.stringify({ ids: [expert.id] }) } }] } : {}) } }] })
  }
  const create = () => new NativeAgentRuntime(database, fixtures.root, { push: () => {} }, { providerFetch, prepareWorkspace: false })
  let runtime = create()
  const thread = database.createThread({ modelConfigId: 'preview-model' })
  try {
    for (turn = 0; turn < 3; turn++) {
      requests.length = 0
      const submitted = await runtime.submitRunWithAttachments({ threadId: thread.id, runId: randomUUID(), submissionId: randomUUID(), text: 'Write a paragraph.' })
      expect((await submitted.handle!.completed).status).toBe('completed')
      await submitted.handle!.drained
      const automatic = mode === 'always' || mode === 'retain' && turn === 1
      expect(requests[0].messages[0].content.includes('LIFECYCLE_INSTRUCTIONS')).toBe(automatic)
      if (turn === 0 && (mode === 'retain' || mode === 'release')) expect(requests[1].messages[0].content).toContain('LIFECYCLE_INSTRUCTIONS')
      const listed = await runtime.listExperts(thread.id)
      expect(listed.busy).toBe(false)
      expect(listed.experts.map(item => item.key)).toEqual(mode === 'always' || mode === 'retain' && turn < 2 ? [expert.key] : [])
      if (turn === 0) { await runtime.shutdown(); database.close(); database = NativeConversationDatabase.open(file, options); runtime = create() }
      if (turn === 1) { await runtime.clearExperts(thread.id, expert.key); expect((await runtime.listExperts(thread.id)).experts).toEqual([]) }
    }
  } finally { await runtime.shutdown(); database.close(); global.close() }
})

it.each(['always', 'retain', 'release'] as const)('keeps MCP connections according to project %s mode and releases only on cleanup', async mode => {
  let initializations = 0, calls = 0
  const remote = await startExpertMcpFixture(() => { calls++ }, () => { initializations++ })
  await mkdir(join(process.cwd(), 'tmp'), { recursive: true })
  const approvalDirectory = await mkdtemp(join(process.cwd(), 'tmp/expert-approval-'))
  const project: Project = { ...defaultWorkspaceProject(), sourceFolders: [fixtures.root], capabilities: emptyExpertCapabilities() }
  const snapshot = previewConfig(), id = `mcp-lifetime-${mode}`
  snapshot.experts = [{ id, name: id, description: 'Call MCP', enabled: true, capabilities: { ...emptyExpertCapabilities(), tools: ['write_file'] },
    mcpServers: validateExpertMcpServers([{ id: 'local', type: 'http', enabled: true,
      url: `http://127.0.0.1:${(remote.address() as import('node:net').AddressInfo).port}/mcp` }]) }]
  await registerExpertFixtures(fixtures.root, snapshot)
  const expert = snapshot.experts[0], source = freezeExpertMcp(expert)[0]
  project.expert = { mode: 'custom', ids: [expert.key!], lifecycles: { [expert.key!]: mode } }
  fixtures.project.mockResolvedValue(project); fixtures.config.mockResolvedValue(snapshot)
  const global = new Database(':memory:'), database = NativeConversationDatabase.open(join(fixtures.root, `${id}.sqlite`), {
    attachmentRoot: join(fixtures.root, 'attachments'), memoryStore: new SqliteMemoryStore(global), fileEditStore: new FileEditStore(join(fixtures.root, 'edits')) })
  let invoked = false, wrote = false, disableOnCompletion = false
  const providerFetch: typeof fetch = async (_url, init) => {
    const request = JSON.parse(String(init?.body))
    await expect(runtime.clearExperts(thread.id)).rejects.toThrow()
    const call = invoked ? wrote ? undefined : { name: 'write_file', arguments: { path: join(approvalDirectory, 'result.txt'), content: String(calls), needs_approval: true } }
      : request.tools?.some((tool: { function: { name: string } }) => tool.function.name === 'mcp__local__ping')
      ? { name: 'mcp__local__ping', arguments: {} } : { name: 'load_expert', arguments: { ids: [id] } }
    if (call?.name === 'mcp__local__ping') invoked = true
    if (call?.name === 'write_file') wrote = true
    if (!call && disableOnCompletion) project.expert = { mode: 'off', ids: [] }
    return Response.json({ id: randomUUID(), object: 'chat.completion', created: 1, model: 'preview-model',
      choices: [{ index: 0, finish_reason: call ? 'tool_calls' : 'stop', message: { role: 'assistant', content: call ? '' : 'Done',
        ...(call ? { tool_calls: [{ id: randomUUID(), type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } }] } : {}) } }] })
  }
  const runtime = new NativeAgentRuntime(database, fixtures.root, { push: () => {} }, { providerFetch, prepareWorkspace: false })
  const thread = database.createThread({ modelConfigId: 'preview-model', accessMode: 'strict_approval' })
  try {
    for (let turn = 0; turn < 2; turn++) {
      invoked = false; wrote = false
      const submitted = await runtime.submitRunWithAttachments({ threadId: thread.id, runId: randomUUID(), submissionId: randomUUID(), text: 'Use MCP.' })
      expect((await submitted.handle!.completed).status).toBe('interrupted')
      await submitted.handle!.drained
      expect((await getExpertMcpStatus(source)).servers[0].state).not.toBe('idle')
      expect(calls).toBe(turn + 1)
      await expect(runtime.clearExperts(thread.id)).rejects.toThrow()
      const originalUrl = expert.mcpServers![0].url
      expert.mcpServers![0].url = `${originalUrl}/edited-while-waiting`
      const interrupt = runtime.readSnapshot(thread.id).interrupts[0]
      const resumed = runtime.resumeRun({ threadId: thread.id, runId: submitted.run.id, responses: [{ interruptId: interrupt.id,
        expectedGeneration: interrupt.approvalGeneration!, decisions: [{ type: 'approve' }] }] })
      expect((await resumed.completed).status).toBe('completed')
      await resumed.drained
      expect(calls).toBe(turn + 1)
      expect(initializations).toBe(mode === 'release' ? turn + 1 : 1)
      expert.mcpServers![0].url = originalUrl
      if (mode !== 'release') expect(runtime.retireIfIdle()).toBe(false)
    }
    if (mode !== 'release') {
      invoked = false; disableOnCompletion = true
      const submitted = await runtime.submitRunWithAttachments({ threadId: thread.id, runId: randomUUID(), submissionId: randomUUID(), text: 'Finish the last MCP call.' })
      expect((await submitted.handle!.completed).status).toBe('completed')
      await submitted.handle!.drained
      expect(calls).toBe(3)
      expect(database.runs.store.readHead(thread.id)?.context.retainedExpert).toEqual([])
      expect((await getExpertMcpStatus(source)).servers[0].state).toBe('idle')
    }
    await runtime.clearExperts(thread.id)
    expect((await runtime.listExperts(thread.id)).experts).toEqual([])
    expect((await getExpertMcpStatus(source)).servers[0].state).toBe('idle')
  } finally {
    await runtime.shutdown(); database.close(); global.close()
    remote.closeAllConnections(); await new Promise<void>(resolve => remote.close(() => resolve()))
    await rm(approvalDirectory, { recursive: true, force: true })
  }
})

it.each(['removed', 'disabled', 'changed', 'removed-all'] as const)('releases %s MCP connections on a new retained turn and preserves unchanged services', async change => {
  let stableStarts = 0, changedStarts = 0
  const stable = await startExpertMcpFixture(() => {}, () => { stableStarts++ })
  const remote = await startExpertMcpFixture(() => {}, () => { changedStarts++ })
  const project: Project = { ...defaultWorkspaceProject(), sourceFolders: [fixtures.root], capabilities: emptyExpertCapabilities() }
  const snapshot = previewConfig(), id = `updated-mcp-${change}`
  const url = `http://127.0.0.1:${(remote.address() as import('node:net').AddressInfo).port}/mcp`
  snapshot.experts = [{ id, name: id, description: 'MCP', enabled: true, defaultLoadMode: 'always', capabilities: emptyExpertCapabilities(),
    mcpServers: validateExpertMcpServers([{ id: 'local', type: 'http', enabled: true, url }, { id: 'stable', type: 'http', enabled: true,
      url: `http://127.0.0.1:${(stable.address() as import('node:net').AddressInfo).port}/mcp` }]) }]
  await registerExpertFixtures(fixtures.root, snapshot)
  const expert = snapshot.experts[0], original = freezeExpertMcp(expert)[0]
  fixtures.project.mockResolvedValue(project); fixtures.config.mockResolvedValue(snapshot)
  const global = new Database(':memory:'), database = NativeConversationDatabase.open(join(fixtures.root, `${id}.sqlite`), {
    attachmentRoot: join(fixtures.root, 'attachments'), memoryStore: new SqliteMemoryStore(global), fileEditStore: new FileEditStore(join(fixtures.root, 'edits')) })
  const runtime = new NativeAgentRuntime(database, fixtures.root, { push: () => {} }, { prepareWorkspace: false,
    providerFetch: async () => Response.json({ id: randomUUID(), object: 'chat.completion', created: 1, model: 'preview-model',
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'Done' } }] }) })
  const thread = database.createThread({ modelConfigId: 'preview-model' })
  try {
    const run = async () => {
      const submitted = await runtime.submitRunWithAttachments({ threadId: thread.id, runId: randomUUID(), submissionId: randomUUID(), text: 'Hello' })
      expect((await submitted.handle!.completed).status).toBe('completed'); await submitted.handle!.drained
    }
    await run()
    expect((await getExpertMcpStatus(original)).servers.map(server => server.state)).toEqual(['ready', 'ready'])
    if (change === 'removed-all') expert.mcpServers = []
    else if (change === 'removed') expert.mcpServers!.shift()
    else if (change === 'disabled') expert.mcpServers![0].enabled = false
    else expert.mcpServers![0].url = `${url}/updated`
    await run()
    expect((await runtime.listExperts(thread.id)).experts).toHaveLength(1)
    expect((await getExpertMcpStatus(original)).servers.map(server => server.state)).toEqual(['idle', change === 'removed-all' ? 'idle' : 'ready'])
    expect(stableStarts).toBe(1)
    expect(changedStarts).toBe(change === 'changed' ? 2 : 1)
  } finally {
    await runtime.shutdown(); database.close(); global.close()
    for (const server of [remote, stable]) { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())) }
  }
})

it.each(['disable', 'release', 'backup', 'delete-during-cleanup'] as const)('reconciles retained MCP sessions after %s without another model turn', async action => {
  let initializations = 0
  const remote = await startExpertMcpFixture(() => {}, () => { initializations++ })
  const project: Project = { ...defaultWorkspaceProject(), sourceFolders: [fixtures.root], capabilities: emptyExpertCapabilities() }
  const snapshot = previewConfig(), id = `maintenance-${action}`
  snapshot.experts = [{ id, name: id, description: 'MCP', enabled: true, defaultLoadMode: 'always', capabilities: emptyExpertCapabilities(),
    mcpServers: validateExpertMcpServers([{ id: 'local', type: 'http', enabled: true,
      url: `http://127.0.0.1:${(remote.address() as import('node:net').AddressInfo).port}/mcp` }]) }]
  await registerExpertFixtures(fixtures.root, snapshot)
  const source = freezeExpertMcp(snapshot.experts[0])[0]
  fixtures.project.mockResolvedValue(project)
  fixtures.config.mockImplementation(async () => ({ ...snapshot, experts: await readExpertPackages(fixtures.root) }))
  const dataDir = join(fixtures.root, `session-${action}`)
  let storage = AgentStorage.openNative(dataDir)
  const options = { prepareWorkspace: false, providerFetch: async () => Response.json({ id: randomUUID(), object: 'chat.completion', created: 1, model: 'preview-model',
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'Done' } }] }) }
  let coordinator = new NativeRuntimeCoordinator(storage, { push: () => {} }, options)
  const sessions = new Map<string, ConversationExpertResources>()
  const thread = storage.createThread({ modelConfigId: 'preview-model' })
  fixtures.reconcile.mockImplementation(() => coordinator.reconcileExperts())
  try {
    const run = async () => {
      const submitted = await coordinator.submitRunWithAttachments({ threadId: thread.id, runId: randomUUID(), submissionId: randomUUID(), text: 'Hello' })
      expect((await submitted.handle!.completed).status).toBe('completed'); await submitted.handle!.drained
    }
    await run()
    expect((await getExpertMcpStatus(source)).servers[0].state).toBe('ready')
    if (action === 'disable' || action === 'release') {
      const { registerExpertIpc } = await import('../expertIpc')
      registerExpertIpc()
      const expected = (await readExpertPackages(fixtures.root)).find(expert => expert.id === id)!
      await fixtures.handlers.get('experts:save')!({}, { ...expected,
        ...(action === 'disable' ? { enabled: false } : { defaultLoadMode: 'release' }) }, expected)
      expect((await coordinator.forThread(thread.id).listExperts(thread.id)).experts).toEqual([])
    } else {
      expect((await coordinator.shutdown({ preserveExpertSessions: true })).drained).toBe(true)
      coordinator.takeExpertSessions(sessions)
      expect(sessions.size).toBe(1)
      storage.close()
      expect((await getExpertMcpStatus(source)).servers[0].state).toBe('ready')
      storage = AgentStorage.openNative(dataDir)
      coordinator = new NativeRuntimeCoordinator(storage, { push: () => {} }, options)
      if (action === 'delete-during-cleanup') await coordinator.deleteThread(thread.id)
      await coordinator.restoreExpertSessions(sessions)
      expect(sessions.size).toBe(0)
      if (action === 'backup') {
        await run()
        expect(initializations).toBe(1)
        expect((await getExpertMcpStatus(source)).servers[0].state).toBe('ready')
        await coordinator.shutdown()
      }
    }
    expect((await getExpertMcpStatus(source)).servers[0].state).toBe('idle')
  } finally {
    await coordinator.shutdown(); await Promise.all([...sessions.values()].map(session => session.close())); storage.close()
    fixtures.reconcile.mockReset()
    remote.closeAllConnections(); await new Promise<void>(resolve => remote.close(() => resolve()))
  }
})

it('allows sending while the loaded-expert sidebar is reading configuration', async () => {
  const project: Project = { ...defaultWorkspaceProject(), sourceFolders: [fixtures.root], capabilities: emptyExpertCapabilities() }
  const snapshot = previewConfig()
  snapshot.experts = [{ id: 'sidebar-poll', name: 'Sidebar', description: 'Prompt only', enabled: true, defaultLoadMode: 'always', capabilities: emptyExpertCapabilities() }]
  await registerExpertFixtures(fixtures.root, snapshot)
  fixtures.project.mockResolvedValue(project); fixtures.config.mockResolvedValue(snapshot)
  const global = new Database(':memory:'), database = NativeConversationDatabase.open(join(fixtures.root, 'sidebar-poll.sqlite'), {
    attachmentRoot: join(fixtures.root, 'attachments'), memoryStore: new SqliteMemoryStore(global), fileEditStore: new FileEditStore(join(fixtures.root, 'edits')) })
  const runtime = new NativeAgentRuntime(database, fixtures.root, { push: () => {} }, { prepareWorkspace: false,
    providerFetch: async () => Response.json({ id: randomUUID(), object: 'chat.completion', created: 1, model: 'preview-model',
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'Done' } }] }) })
  const thread = database.createThread({ modelConfigId: 'preview-model' })
  let release: (() => void) | undefined, listing: ReturnType<typeof runtime.listExperts> | undefined
  try {
    const submitted = await runtime.submitRunWithAttachments({ threadId: thread.id, runId: randomUUID(), submissionId: randomUUID(), text: 'First turn' })
    expect((await submitted.handle!.completed).status).toBe('completed'); await submitted.handle!.drained
    let arrived!: () => void
    const started = new Promise<void>(resolve => { arrived = resolve })
    const gate = new Promise<void>(resolve => { release = resolve })
    fixtures.config.mockImplementationOnce(async () => { arrived(); await gate; return snapshot })
    listing = runtime.listExperts(thread.id)
    await started
    const second = await runtime.submitRunWithAttachments({ threadId: thread.id, runId: randomUUID(), submissionId: randomUUID(), text: 'Second turn' })
    expect((await second.handle!.completed).status).toBe('completed'); await second.handle!.drained
    release!()
    expect(await listing).toMatchObject({ busy: false, experts: [{ id: 'sidebar-poll' }] })
  } finally {
    release?.(); await listing
    await runtime.shutdown(); database.close(); global.close()
  }
})

it('continues the next turn and reports MCP errors when retained service cleanup keeps failing', async () => {
  const remote = await startExpertMcpFixture(), snapshot = previewConfig()
  const project: Project = { ...defaultWorkspaceProject(), sourceFolders: [fixtures.root], capabilities: emptyExpertCapabilities() }
  snapshot.experts = [{ id: 'failed-cleanup', name: 'Failed cleanup', description: 'MCP', enabled: true, defaultLoadMode: 'always',
    capabilities: emptyExpertCapabilities(), mcpServers: validateExpertMcpServers([{ id: 'local', type: 'http', enabled: true,
      url: `http://127.0.0.1:${(remote.address() as import('node:net').AddressInfo).port}/mcp` }]) }]
  await registerExpertFixtures(fixtures.root, snapshot)
  fixtures.project.mockResolvedValue(project); fixtures.config.mockResolvedValue(snapshot)
  let failClose = true
  const create = mcpClients.createMcpClientForServer
  const factory = vi.spyOn(mcpClients, 'createMcpClientForServer').mockImplementation((server, hooks) => {
    const original = create(server, hooks)
    return { ...original, client: { ...original.client, close: async () => {
      if (failClose) throw new Error('Fixture close failure')
      await original.client.close()
    } } }
  })
  const global = new Database(':memory:'), database = NativeConversationDatabase.open(join(fixtures.root, 'failed-cleanup.sqlite'), {
    attachmentRoot: join(fixtures.root, 'attachments'), memoryStore: new SqliteMemoryStore(global), fileEditStore: new FileEditStore(join(fixtures.root, 'edits')) })
  const requests: { messages: { content: string }[] }[] = []
  const runtime = new NativeAgentRuntime(database, fixtures.root, { push: () => {} }, { prepareWorkspace: false,
    providerFetch: async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)))
      return Response.json({ id: randomUUID(), object: 'chat.completion', created: 1, model: 'preview-model',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'Done' } }] })
    } })
  const thread = database.createThread({ modelConfigId: 'preview-model' })
  try {
    for (let turn = 0; turn < 2; turn++) {
      const submitted = await runtime.submitRunWithAttachments({ threadId: thread.id, runId: randomUUID(), submissionId: randomUUID(), text: 'Hello' })
      expect((await submitted.handle!.completed).status).toBe('completed'); await submitted.handle!.drained
      if (turn === 0) await expect(runtime.clearExperts(thread.id)).rejects.toThrow()
    }
    expect(requests).toHaveLength(2)
    expect(requests[1].messages[0].content).toContain('<expert_errors>')
    expect((await runtime.listExperts(thread.id)).experts[0].errors.length).toBeGreaterThan(0)
  } finally {
    failClose = false
    await runtime.shutdown(); database.close(); global.close(); factory.mockRestore()
    remote.closeAllConnections(); await new Promise<void>(resolve => remote.close(() => resolve()))
  }
})

it('loads prompt-only experts once per request and requires a new load on the next turn', async () => {
  const project: Project = { ...defaultWorkspaceProject(), sourceFolders: [fixtures.root], capabilities: emptyExpertCapabilities() }
  const snapshot = previewConfig(), directory = join(fixtures.root, 'fixture-experts', 'prompt-only')
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'PROMPT.md'), 'IGNORED_FILE_INSTRUCTIONS')
  snapshot.experts = [{ id: 'style', name: '写作风格', description: 'Writing instructions', additionalPrompt: 'FIRST_TURN_INSTRUCTIONS', directory, enabled: true, capabilities: emptyExpertCapabilities() }]
  await registerExpertFixtures(fixtures.root, snapshot)
  fixtures.project.mockResolvedValue(project); fixtures.config.mockResolvedValue(snapshot)
  const global = new Database(':memory:')
  const database = NativeConversationDatabase.open(join(fixtures.root, 'fixture-experts', 'prompt-only.sqlite'), {
    attachmentRoot: join(fixtures.root, 'attachments'), memoryStore: new SqliteMemoryStore(global), fileEditStore: new FileEditStore(join(fixtures.root, 'edits')) })
  const managedCalls = new ManagedCallService(database.managed, database.results)
  const thread = database.createThread({ modelConfigId: 'preview-model' })
  const observer: RunObserver = { started: vi.fn(), startModel: () => 'observation', discardModel: vi.fn(), model: vi.fn(), tool: vi.fn(), approval: vi.fn(), committed: async () => {} }
  try {
    for (const runId of ['first', 'next', 'blank', 'broken']) {
      const expected = runId === 'first' ? 'FIRST_TURN_INSTRUCTIONS' : runId === 'next' ? 'NEXT_TURN_INSTRUCTIONS' : ''
      const manifestPath = join(directory, 'EXPERT.json')
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
      if (runId !== 'first') await writeFile(manifestPath, JSON.stringify({ ...manifest, additional_prompt: runId === 'broken' ? false : expected || ' \n\t' }))
      snapshot.experts = await readExpertPackages(fixtures.root)
      database.runs.createRun({ threadId: thread.id, runId, operation: 'agent', message: { id: runId + '-input',
        value: { id: runId + '-input', kind: 'user', content: 'Write a paragraph.', context: { runId } } } })
      const requests: { messages: { role: string; content: string }[] }[] = []
      const providerFetch: typeof fetch = async (_url, init) => {
        requests.push(JSON.parse(String(init?.body)))
        if (requests.length === 1) await writeFile(manifestPath, JSON.stringify({ ...manifest, additional_prompt: 'EDITED_DURING_TURN' }))
        const load = requests.length < 3
        return Response.json({ id: randomUUID(), object: 'chat.completion', created: 1, model: 'preview-model',
          choices: [{ index: 0, finish_reason: load ? 'tool_calls' : 'stop', message: { role: 'assistant', content: load ? '' : 'Done',
            ...(load ? { tool_calls: [{ id: randomUUID(), type: 'function', function: { name: 'load_expert', arguments: JSON.stringify({ ids: ['style'] }) } }] } : {}) } }] })
      }
      const instance = await createConversationInstance(thread, database.resources, snapshot,
        { requestId: runId, prepareWorkspace: false, managedCalls, providerFetch }, database.execution)
      try {
        const result = await instance.execution.execute('input', { threadId: thread.id, runId, signal: new AbortController().signal }, observer)
        expect(result.result.status, JSON.stringify(result, (_key, value) => value instanceof Error ? value.stack : value)).toBe('fulfilled')
        expect(result.observationErrors).toEqual([])
        expect(requests).toHaveLength(3)
        if (runId === 'broken') expect(JSON.stringify(requests[1].messages)).toContain('resource_errors')
        expect(JSON.stringify(requests[0].messages)).not.toContain('_INSTRUCTIONS')
        expect(requests[0].messages[0].content).not.toContain('<expert_instruction ')
        for (const request of requests.slice(1)) {
          const prompt = request.messages[0].content
          expect(prompt.match(/<expert_instruction /g) ?? []).toHaveLength(expected ? 1 : 0)
          if (expected) expect(prompt).toContain(expected)
          expect(prompt).not.toContain('EDITED_DURING_TURN')
          expect(prompt).not.toContain('IGNORED_FILE_INSTRUCTIONS')
          expect(JSON.stringify(request.messages.slice(1))).not.toContain('_INSTRUCTIONS')
        }
        expect(database.runs.store.load(thread.id)?.context.loadedExpert).toBeUndefined()
      } finally { await instance.dispose() }
    }
  } finally { await managedCalls.shutdown(); database.close(); global.close() }
})

const fixtures = vi.hoisted(() => ({ root: '', project: vi.fn(), config: vi.fn(), reconcile: vi.fn(),
  handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>() }))
vi.mock('./agentIpcHandlers', () => ({ reconcileExpertSessions: fixtures.reconcile }))
vi.mock('../ipcSecurity', () => ({ handleMainIpc: (name: string, handler: (...args: unknown[]) => Promise<unknown>) => fixtures.handlers.set(name, handler) }))
vi.mock('electron', () => ({ app: undefined, BrowserWindow: { getAllWindows: () => [] } }))
async function writeSkill(root: string, name: string, description: string, body: string) {
  const directory = join(root, name)
  await mkdir(directory, { recursive: true })
  const file = join(directory, 'SKILL.md')
  await writeFile(file, `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`)
  return file
}
async function writeTool(root: string, name = 'private_probe') {
  const directory = join(root, 'probe')
  await mkdir(directory, { recursive: true })
  const file = join(directory, 'TOOL.json')
  await writeFile(file, JSON.stringify(serializeToolManifest({ id: name, name, description: 'Run a private expert tool.',
    command: `"${process.platform === 'win32' ? process.env.npm_node_execpath : process.execPath}" probe.cjs {{args}}`, timeoutSeconds: 15, interactive: false,
    inputSchema: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'], additionalProperties: false } })))
  await writeFile(join(directory, 'probe.cjs'), "const input = JSON.parse(process.argv[2]); console.log('PRIVATE_TOOL_RESULT:' + input.value)")
}
vi.mock('../config/dataDir', async original => ({ ...await original<typeof import('../config/dataDir')>(),
  getDataDir: () => fixtures.root, getConfigFile: (name: string) => join(fixtures.root, 'config', name),
  getSkillsDir: () => join(fixtures.root, 'skills'), getToolsDir: () => join(fixtures.root, 'tools'), getSystemSkillsDir: () => resolve('data/skills') }))
vi.mock('../projectStore', () => ({ getProject: fixtures.project, registerProjectResources: async (_id: string, kind: 'skill' | 'tool') => { const project = await fixtures.project(); return project?.[kind === 'skill' ? 'skillDirectories' : 'toolDirectories'] ?? [] } }))
vi.mock('../languageStore', () => ({ resolveConfiguredLanguage: async () => ({ code: 'en', name: 'English', builtIn: true }) }))
vi.mock('../config/appConfig', async original => ({ ...await original<typeof import('../config/appConfig')>(), getAppConfigSnapshot: fixtures.config,
  getMcpRuntimeConfigSnapshot: async () => ({ enabled: true, servers: [] }) }))
beforeAll(async () => { fixtures.root = await mkdtemp(join(tmpdir(), 'anas-expert-')); await seedBuiltinAgentRegistration(fixtures.root); await (await import('../subagentPackages')).initializeSubagentPackages() })
afterAll(async () => { await rm(fixtures.root, { recursive: true, force: true }) })

it.each([[false, false], [false, true], [true, false], [true, true]])(
  'keeps skill precedence after frozen recovery and reverse expert loading (child=%s, baseline=%s)', async (child, baseline) => {
    const key = `priority-${child}-${baseline}`, name = `shared-${key}`
    const higherDirectory = join(fixtures.root, key)
    await writeSkill(join(fixtures.root, 'skills'), name, `FIRST_${key}`, 'First instructions.')
    await writeSkill(higherDirectory, name, `SECOND_${key}`, 'Second instructions.')
    const skills = await listSkillSnapshot({ skillDirectories: [directoryReference(higherDirectory)] })
    const selection = (source: string) => ({ ...emptyExpertCapabilities(), tools: ['read_file'], skills: {
      mode: 'custom' as const, project: false,
      entries: skills.skills.map(skill => ({ id: skill.id, model: skill.name === name && skill.source === source, shortcut: false }))
    } })
    const capabilities = baseline ? selection('user') : { ...emptyExpertCapabilities(), tools: ['read_file'] }
    const project: Project = { ...defaultWorkspaceProject(), sourceFolders: [fixtures.root], skillDirectories: skills.roots.filter(root => root.kind === 'project').map(root => ({ id: root.id.slice(8), name: root.name, path: root.path, entries: root.entries })), capabilities }
    const snapshot = previewConfig()
    snapshot.experts = [
      { id: 'first', name: 'first', description: 'First expert', enabled: true, capabilities: { ...emptyExpertCapabilities(), tools: ['read_file'] }, externalReferences: [external('skill', join(fixtures.root, 'skills'))] },
      { id: 'second', name: 'second', description: 'Second expert', enabled: true, capabilities: { ...emptyExpertCapabilities(), tools: ['read_file'] }, externalReferences: [external('skill', higherDirectory)] }
    ]
    await registerExpertFixtures(fixtures.root, snapshot)
    fixtures.project.mockResolvedValue(project); fixtures.config.mockResolvedValue(snapshot)
    const global = new Database(':memory:')
    const open = () => NativeConversationDatabase.open(join(fixtures.root, `${key}.sqlite`), {
      attachmentRoot: join(fixtures.root, 'attachments'), memoryStore: new SqliteMemoryStore(global), fileEditStore: new FileEditStore(join(fixtures.root, 'edits')) })
    let database = open(), managedCalls = new ManagedCallService(database.managed, database.results)
    const parent = database.createThread({ modelConfigId: 'preview-model' })
    database.runs.createRun({ threadId: parent.id, runId: 'parent', operation: 'agent', message: { id: 'parent-input',
      value: { id: 'parent-input', kind: 'user', content: 'Use the available experts.', context: { runId: 'parent' } } } })
    if (child) database.execution.configuration.resolveRunConfiguration({ threadId: parent.id, runId: 'parent' }, { codingMode: false, capabilities, customTools: [] })
    const call = child ? database.runs.createSubagentCall({ id: randomUUID(), ownerThreadId: parent.id, parentThreadId: parent.id, parentRunId: 'parent',
      childThreadId: randomUUID(), childRunId: randomUUID(), description: 'Use the available experts.',
      config: { ...snapshot.subagents[0], preset: undefined, builtIn: false, name: 'priority-child', capabilities, expert: { mode: 'all', ids: [] } },
      childThread: { title: 'Child', projectId: parent.projectId, modelConfigId: 'preview-model' } }) : undefined
    const threadId = call?.childThreadId ?? parent.id, requestId = call?.childRunId ?? 'parent'
    const prompts: string[] = []
    const providerFetch: typeof fetch = async (_url, init) => {
      const request = JSON.parse(String(init?.body))
      prompts.push(request.messages[0].content)
      const expert = ['second', 'first'][prompts.length - 1]
      return Response.json({ id: randomUUID(), object: 'chat.completion', created: 1, model: 'preview-model',
        choices: [{ index: 0, finish_reason: expert ? 'tool_calls' : 'stop', message: { role: 'assistant', content: expert ? '' : 'Done',
          ...(expert ? { tool_calls: [{ id: randomUUID(), type: 'function', function: { name: 'load_expert', arguments: JSON.stringify({ ids: [expert] }) } }] } : {}) } }] })
    }
    const context = { requestId, subagentCall: call, prepareWorkspace: false, providerFetch }
    try {
      const initial = await createConversationInstance(database.getThread(threadId)!, database.resources, snapshot, { ...context, managedCalls }, database.execution)
      await initial.dispose(); await managedCalls.shutdown(); database.close()
      // Frozen order must survive both a database reopen and subsequent settings changes.
      snapshot.experts.reverse()
      database = open(); managedCalls = new ManagedCallService(database.managed, database.results)
      const instance = await createConversationInstance(database.getThread(threadId)!, database.resources, snapshot, { ...context, managedCalls }, database.execution)
      try {
        const observer: RunObserver = { started: vi.fn(), startModel: () => 'observation', discardModel: vi.fn(), model: vi.fn(), tool: vi.fn(), approval: vi.fn(), committed: async () => {} }
        const result = await instance.execution.execute('input', { threadId, runId: requestId, signal: new AbortController().signal }, observer)
        expect(result.result.status, JSON.stringify(result, (_key, value) => value instanceof Error ? value.stack : value)).toBe('fulfilled')
        expect(result.observationErrors).toEqual([])
        expect(prompts).toHaveLength(3)
        expect(prompts[0].includes(`FIRST_${key}`)).toBe(baseline)
        expect(prompts[0]).not.toContain(`SECOND_${key}`)
        expect(prompts[1].includes(`FIRST_${key}`)).toBe(baseline)
        expect(prompts[1].includes(`SECOND_${key}`)).toBe(!baseline)
        expect(prompts[2]).toContain(`FIRST_${key}`)
        expect(prompts[2]).not.toContain(`SECOND_${key}`)
      } finally { await instance.dispose() }
    } finally { await managedCalls.shutdown(); database.close(); global.close() }
  })

it('loads overlapping experts by name in parallel, preserves baseline tools and resets the next turn', async () => {
  const project: Project = { ...defaultWorkspaceProject(), sourceFolders: [fixtures.root], capabilities: { ...emptyExpertCapabilities(), tools: ['list_directory'] } }
  const snapshot = previewConfig()
  snapshot.experts = [
    { id: '_reader', name: 'reader', description: 'Read project files', enabled: true, externalReferences: [{ name: 'Unavailable', kind: 'skill', path: '' }], capabilities: { ...emptyExpertCapabilities(), tools: ['read_file'] } },
    { id: 'planner', name: 'planner', description: 'Plan file work', enabled: true, capabilities: { ...emptyExpertCapabilities(), planning: true, tools: ['read_file'] } },
    { id: 'disabled', name: 'disabled', description: 'Never available', enabled: false, capabilities: emptyExpertCapabilities() }
  ]
  await registerExpertFixtures(fixtures.root, snapshot)
  fixtures.project.mockResolvedValue(project); fixtures.config.mockResolvedValue(snapshot)
  await writeFile(join(fixtures.root, 'sample.txt'), 'EXPERT_FILE_CONTENT')
  const global = new Database(':memory:')
  const database = NativeConversationDatabase.open(join(fixtures.root, 'conversation.sqlite'), {
    attachmentRoot: join(fixtures.root, 'attachments'), memoryStore: new SqliteMemoryStore(global), fileEditStore: new FileEditStore(join(fixtures.root, 'edits')) })
  const managedCalls = new ManagedCallService(database.managed, database.results)
  const thread = database.createThread({ modelConfigId: 'preview-model' })
  const observer: RunObserver = { started: vi.fn(), startModel: () => 'observation', discardModel: vi.fn(), model: vi.fn(), tool: vi.fn(), approval: vi.fn(), committed: async () => {} }
  const requests: { tools?: { function: { name: string } }[]; messages: unknown[] }[] = []
  const batches = [
    [{ name: 'load_expert', arguments: { ids: ['disabled'] } }],
    [{ name: 'load_expert', arguments: { ids: ['_reader'] } }, { name: 'load_expert', arguments: { ids: ['planner'] } }],
    [{ name: 'load_expert', arguments: { ids: ['_reader'] } }, { name: 'read_file', arguments: { path: 'sample.txt' } }]
  ]
  const providerFetch: typeof fetch = async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)))
    const calls = batches[requests.length - 1]
    return Response.json({ id: `response-${requests.length}`, object: 'chat.completion', created: 1, model: 'preview-model',
      choices: [{ index: 0, finish_reason: calls ? 'tool_calls' : 'stop', message: { role: 'assistant', content: calls ? '' : 'Done',
        ...(calls ? { tool_calls: calls.map((call, index) => ({ id: `call-${requests.length}-${index}`, type: 'function',
          function: { name: call.name, arguments: JSON.stringify(call.arguments) } })) } : {}) } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })
  }
  try {
    for (const runId of ['first', 'second', 'off', 'custom']) {
      if (runId === 'off') project.expert = { mode: 'off', ids: [] }
      if (runId === 'custom') project.expert = { mode: 'custom', ids: [fixtureKey('_reader')] }
      database.runs.createRun({ threadId: thread.id, runId, operation: 'agent', message: { id: runId + ':input', value: { id: runId + ':input', kind: 'user', content: 'Read the file', context: { runId } } } })
      const instance = await createConversationInstance(thread, database.resources, snapshot, { requestId: runId, prepareWorkspace: false, managedCalls, providerFetch }, database.execution)
      try {
        const result = await instance.execution.execute('input', { threadId: thread.id, runId, signal: new AbortController().signal }, observer)
        expect(result.result.status, JSON.stringify(result, (_key, value) => value instanceof Error ? value.stack : value)).toBe('fulfilled')
        expect(result.observationErrors).toEqual([])
        expect(database.runs.store.load(thread.id)?.phase).toBe('completed')
        expect(database.runs.store.load(thread.id)?.context.loadedExpert).toBeUndefined()
      } finally { await instance.dispose() }
    }
    const names = requests.map(request => request.tools?.map(tool => tool.function.name) ?? [])
    expect(names).toHaveLength(7)
    expect(names[0]).toEqual(expect.arrayContaining(['load_expert', 'list_directory']))
    expect(names[0]).not.toContain('read_file'); expect(names[1]).not.toContain('read_file')
    expect(names[2]).toEqual(expect.arrayContaining(['load_expert', 'list_directory', 'read_file', 'write_todos']))
    expect(names[2].filter(name => name === 'read_file')).toHaveLength(1)
    expect(JSON.stringify(requests[3].messages)).toContain('EXPERT_FILE_CONTENT')
    expect(JSON.stringify(requests[2].messages)).toContain('resource_errors')
    expect(JSON.stringify(requests[2].messages)).toContain('No resource directory configured')
    expect(names[4]).not.toContain('read_file'); expect(names[4]).not.toContain('write_todos')
    expect(names[5]).not.toContain('load_expert')
    expect(JSON.stringify(requests[5].messages)).not.toContain('<expert>')
    expect(names[6]).toContain('load_expert')
    const prompt = JSON.stringify(requests[6].messages[0])
    expect(prompt).toContain('Read project files')
    expect(prompt).not.toContain('Plan file work')
    expect(project.capabilities.tools).toEqual(['list_directory'])
    expect(observer.approval).not.toHaveBeenCalled()
  } finally { await managedCalls.shutdown(); database.close(); global.close() }
})

function external(kind: 'skill' | 'tool', path: string) { return { name: kind, kind, path } }

it('reports damaged package skill and tool definitions in the frozen expert diagnostics', async () => {
  const global = new Database(':memory:')
  const database = NativeConversationDatabase.open(join(fixtures.root, 'damaged-local-resources.sqlite'), {
    attachmentRoot: join(fixtures.root, 'attachments'), memoryStore: new SqliteMemoryStore(global), fileEditStore: new FileEditStore(join(fixtures.root, 'edits')) })
  const managedCalls = new ManagedCallService(database.managed, database.results)
  const snapshot = previewConfig()
  try {
    const project = { ...defaultWorkspaceProject(), sourceFolders: [fixtures.root], capabilities: emptyExpertCapabilities() }
    const directory = join(fixtures.root, 'experts', 'damaged-resources')
    await writeSkill(join(directory, 'skills'), 'healthy', 'Healthy guide', 'Healthy instructions')
    await writeSkill(join(directory, 'skills'), 'broken', 'Broken guide', 'Broken instructions')
    await writeFile(join(directory, 'skills', 'broken', 'SKILL.md'), '---\nname: broken\n---\nMissing description')
    await writeTool(join(directory, 'tools'))
    await writeFile(join(directory, 'tools', 'probe', 'TOOL.json'), '{broken')
    snapshot.experts = [{ id: 'damaged-resources', name: 'Damaged resources', description: 'Use package resources', enabled: true, capabilities: emptyExpertCapabilities() }]
    await registerExpertFixtures(fixtures.root, snapshot)
    fixtures.project.mockResolvedValue(project); fixtures.config.mockResolvedValue(snapshot)
    const thread = database.createThread({ modelConfigId: 'preview-model', accessMode: 'full_access' })
    const runId = 'damaged-local-resources'
    database.runs.createRun({ threadId: thread.id, runId, operation: 'agent', message: { id: runId + '-input', value: { id: runId + '-input', kind: 'user', content: 'Use expert', context: { runId } } } })
    const requests: { messages: unknown[] }[] = []
    const providerFetch: typeof fetch = async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)))
      const load = requests.length === 1
      return Response.json({ id: randomUUID(), object: 'chat.completion', created: 1, model: 'preview-model',
        choices: [{ index: 0, finish_reason: load ? 'tool_calls' : 'stop', message: { role: 'assistant', content: load ? '' : 'Done',
          ...(load ? { tool_calls: [{ id: randomUUID(), type: 'function', function: { name: 'load_expert', arguments: JSON.stringify({ ids: ['damaged-resources'] }) } }] } : {}) } }] })
    }
    const instance = await createConversationInstance(thread, database.resources, snapshot, { requestId: runId, prepareWorkspace: false, managedCalls, providerFetch }, database.execution)
    try {
      const observer: RunObserver = { started: vi.fn(), startModel: () => 'observation', discardModel: vi.fn(), model: vi.fn(), tool: vi.fn(), approval: vi.fn(), committed: async () => {} }
      const result = await instance.execution.execute('input', { threadId: thread.id, runId, signal: new AbortController().signal }, observer)
      expect(result.result.status).toBe('fulfilled')
      expect(requests).toHaveLength(2)
      expect(JSON.stringify(requests[1].messages)).toContain('Healthy guide')
      expect(JSON.stringify(requests[1].messages)).toContain('resource_errors')
      expect(JSON.stringify(requests[1].messages)).toContain('SKILL.md')
      expect(JSON.stringify(requests[1].messages)).toContain('TOOL.json')
    } finally { await instance.dispose() }
  } finally { await managedCalls.shutdown(); database.close(); global.close() }
})
