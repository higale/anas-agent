import { directoryReference, fixtureKey, registerExpertFixtures } from '../../test/resourceFixtures'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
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
import { listSkillSnapshot } from '../skillsStore'
import type { RunObserver } from '../../runtime/runExecution'
import type { Project } from '@shared/types'

it('lets each child load its own expert independently of the project and releases it at child completion', async () => {
  const project: Project = { ...defaultWorkspaceProject(), sourceFolders: [fixtures.root], expert: { mode: 'off', ids: [] }, capabilities: emptyExpertCapabilities() }
  const snapshot = previewConfig()
  const skillDirectory = join(fixtures.root, 'child-skills')
  await writeSkill(skillDirectory, 'child-guide', 'CHILD_PRIVATE_SKILL', 'Child skill instructions.')
  const toolDirectory = join(fixtures.root, 'child-tools')
  await writeTool(toolDirectory)
  const directory = join(fixtures.root, 'fixture-experts', 'child-expert')
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'PROMPT.md'), 'CHILD_EXPERT_INSTRUCTIONS')
  snapshot.experts = [
    { id: 'reader-id', name: 'reader', description: 'Read delegated files', enabled: true, directory, skillDirectories: [directoryReference(skillDirectory)], toolDirectories: [directoryReference(toolDirectory)],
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
        expect(result.result.status).toBe('fulfilled')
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
  await writeFile(join(packageDirectory, 'PROMPT.md'), 'FROZEN_EXPERT_INSTRUCTIONS')
  snapshot.experts = [{ id: publicId, name: 'read-files', description: 'Read frozen project files',
    enabled: true, directory: packageDirectory, ...(!packaged ? { skillDirectories: [directoryReference(skillsDirectory)], toolDirectories: [directoryReference(toolsDirectory)] } : {}), capabilities: { ...emptyExpertCapabilities(), tools: ['read_file'], customTools: { mode: 'all', project: false, entries: [] },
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
    [{ name: 'read_file', arguments: { path: skillFile } }, { name: 'private_probe', arguments: { value: 'executed' } }]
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
    snapshot.experts[0] = { ...snapshot.experts[0], name: 'renamed-reader', skillDirectories: [directoryReference(replacementDirectory)], toolDirectories: [directoryReference(replacementTools)], capabilities: emptyExpertCapabilities() }
    await writeFile(join(packageDirectory, 'PROMPT.md'), 'LATE_EXPERT_INSTRUCTIONS')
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
        expect(result.result.status).toBe('fulfilled')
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
    expect(requests[2].tools?.map(tool => tool.function.name)).toContain('private_probe')
    expect(requests[2].tools?.map(tool => tool.function.name)).not.toContain('changed_probe')
    expect(requests[2].tools?.map(tool => tool.function.name)).not.toContain('replacement_probe')
    const loadedPrompt = JSON.stringify(requests[2].messages[0])
    expect(loadedPrompt).toContain('FROZEN_PRIVATE_SKILL')
    expect(loadedPrompt).toContain('FROZEN_EXPERT_INSTRUCTIONS')
    expect(loadedPrompt).not.toContain('LATE_EXPERT_INSTRUCTIONS')
    expect(loadedPrompt).not.toContain('REPLACEMENT_PRIVATE_SKILL')
    expect(loadedPrompt).not.toContain('ADDED_AFTER_FREEZE')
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

it('loads prompt-only experts once per request and requires a new load on the next turn', async () => {
  const project: Project = { ...defaultWorkspaceProject(), sourceFolders: [fixtures.root], capabilities: emptyExpertCapabilities() }
  const snapshot = previewConfig(), directory = join(fixtures.root, 'fixture-experts', 'prompt-only')
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'PROMPT.md'), 'FIRST_TURN_INSTRUCTIONS')
  snapshot.experts = [{ id: 'style', name: '写作风格', description: 'Writing instructions', directory, enabled: true, capabilities: emptyExpertCapabilities() }]
  await registerExpertFixtures(fixtures.root, snapshot)
  fixtures.project.mockResolvedValue(project); fixtures.config.mockResolvedValue(snapshot)
  const global = new Database(':memory:')
  const database = NativeConversationDatabase.open(join(fixtures.root, 'fixture-experts', 'prompt-only.sqlite'), {
    attachmentRoot: join(fixtures.root, 'attachments'), memoryStore: new SqliteMemoryStore(global), fileEditStore: new FileEditStore(join(fixtures.root, 'edits')) })
  const managedCalls = new ManagedCallService(database.managed, database.results)
  const thread = database.createThread({ modelConfigId: 'preview-model' })
  const observer: RunObserver = { started: vi.fn(), startModel: () => 'observation', discardModel: vi.fn(), model: vi.fn(), tool: vi.fn(), approval: vi.fn(), committed: async () => {} }
  try {
    for (const runId of ['first', 'next', 'blank']) {
      const expected = runId === 'first' ? 'FIRST_TURN_INSTRUCTIONS' : runId === 'next' ? 'NEXT_TURN_INSTRUCTIONS' : ''
      if (runId !== 'first') await writeFile(join(directory, 'PROMPT.md'), expected || ' \n\t')
      database.runs.createRun({ threadId: thread.id, runId, operation: 'agent', message: { id: runId + '-input',
        value: { id: runId + '-input', kind: 'user', content: 'Write a paragraph.', context: { runId } } } })
      const requests: { messages: { role: string; content: string }[] }[] = []
      const providerFetch: typeof fetch = async (_url, init) => {
        requests.push(JSON.parse(String(init?.body)))
        if (requests.length === 1) await writeFile(join(directory, 'PROMPT.md'), 'EDITED_DURING_TURN')
        const load = requests.length < 3
        return Response.json({ id: randomUUID(), object: 'chat.completion', created: 1, model: 'preview-model',
          choices: [{ index: 0, finish_reason: load ? 'tool_calls' : 'stop', message: { role: 'assistant', content: load ? '' : 'Done',
            ...(load ? { tool_calls: [{ id: randomUUID(), type: 'function', function: { name: 'load_expert', arguments: JSON.stringify({ ids: ['style'] }) } }] } : {}) } }] })
      }
      const instance = await createConversationInstance(thread, database.resources, snapshot,
        { requestId: runId, prepareWorkspace: false, managedCalls, providerFetch }, database.execution)
      try {
        const result = await instance.execution.execute('input', { threadId: thread.id, runId, signal: new AbortController().signal }, observer)
        expect(result.result.status).toBe('fulfilled')
        expect(result.observationErrors).toEqual([])
        expect(requests).toHaveLength(3)
        expect(JSON.stringify(requests[0].messages)).not.toContain('_INSTRUCTIONS')
        expect(requests[0].messages[0].content).not.toContain('<expert_instruction ')
        for (const request of requests.slice(1)) {
          const prompt = request.messages[0].content
          expect(prompt.match(/<expert_instruction /g) ?? []).toHaveLength(expected ? 1 : 0)
          if (expected) expect(prompt).toContain(expected)
          expect(prompt).not.toContain('EDITED_DURING_TURN')
          expect(JSON.stringify(request.messages.slice(1))).not.toContain('_INSTRUCTIONS')
        }
        expect(database.runs.store.load(thread.id)?.context.loadedExpert).toBeUndefined()
      } finally { await instance.dispose() }
    }
  } finally { await managedCalls.shutdown(); database.close(); global.close() }
})

const fixtures = vi.hoisted(() => ({ root: '', project: vi.fn(), config: vi.fn() }))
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
vi.mock('../config/appConfig', async original => ({ ...await original<typeof import('../config/appConfig')>(), getAppConfigSnapshot: fixtures.config }))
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
      { id: 'first', name: 'first', description: 'First expert', enabled: true, capabilities: selection('user') },
      { id: 'second', name: 'second', description: 'Second expert', enabled: true, capabilities: selection('project') }
    ]
    // Subagents select project skills through the existing project switch.
    if (child) snapshot.experts[1].capabilities.skills.project = true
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
        expect(result.result.status).toBe('fulfilled')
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
    { id: '_reader', name: 'reader', description: 'Read project files', enabled: true, capabilities: { ...emptyExpertCapabilities(), tools: ['read_file'] } },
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
        expect(result.result.status).toBe('fulfilled')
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
