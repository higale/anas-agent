import type { AgentThread } from '../shared/agentTypes'
import { DEFAULT_WORKSPACE_PROJECT_ID, type AppConfigSnapshot, type ModelProviderConfigDetail, type Project } from '../shared/types'
import { resolveProviderModelConfig } from '../shared/modelConfig'
import { defaultCapabilities } from '../shared/agentCapabilities'
import { environmentContextFixture } from './environmentContextFixture'
import { diffViewSettingsFixture } from './diffViewSettingsFixture'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** The synthetic config below and the real resource catalog share one isolated identity. */
export async function seedBuiltinAgentRegistration(root: string): Promise<void> {
  await mkdir(join(root, 'config'), { recursive: true })
  await writeFile(join(root, 'config/subagents.json'), JSON.stringify({ version: 1, order: [], disabled: [], external_directories: [],
    packages: [{ key: '111111111111', source_id: 'system', relative_path: 'general-purpose', skill_sources: [], tool_sources: [] }] }))
}

export function config(settings: Partial<AppConfigSnapshot['settings']> = {}): AppConfigSnapshot {
  return { customTools: [],
    providers: [],
    subagents: [{
 capabilities: { ...structuredClone(defaultCapabilities), profile: false, workspace: true,
        memory: true, toolMode: 'all', tools: [], skills: { mode: 'default', project: false, entries: [] } },
      index: 0,
      key: '111111111111', id: 'general-purpose', name: 'general-purpose',
      enabled: true,
      preset: 'general-purpose',
      builtIn: true,
      description: 'Handle complex delegated tasks.',
      systemPrompt: 'Complete the delegated task.',
    }],
    mcpServers: [],
    settings: {
      profile: {
        assistant: {
          name: 'Ananas',
          role: 'AI assistant',
          newAvatarPath: ''
        },
        user: {
          preferredName: '',
          personalInfo: ''
        }
      },
      speechReply: {
        enabled: false,
        voice: '',
        speed: 1
      },
      language: 'en',
      theme: 'dark',
      showThemeInTitlebar: true,
      fontSize: 14,
      chatContentWidth: 'narrow',
      attachmentTextMaxChars: 1000,
      attachmentTextOverflow: 'truncate',
      logLevel: 'info',
      logRetentionDays: 14,
      maxModelCallsPerRun: 0,
      runningProcessDisplay: 'expanded', showModelRounds: true,
      environmentContext: environmentContextFixture(),
      sidebarVisible: true,
      sidebarWidth: 260,
      workspacePanelWidth: 480, memoryMode: 'background', showMemoryActivityInTitlebar: true, ...diffViewSettingsFixture,
      sidebarCollapsedSections: {
        pinnedProjects: false,
        projects: false,
      },
      projectDefaultDirectory: '', backupDir: '',
      ...settings
    }
  }
}

export function thread(projectId = DEFAULT_WORKSPACE_PROJECT_ID): AgentThread {
  return {
    id: 'thread-1',
    title: 'Thread',
    projectId,
    pinned: false,
    accessMode: 'smart_approval',
    status: 'idle',
    userTurnCount: 0,
    createdAt: '2026-07-29T00:00:00.000Z',
    updatedAt: '2026-07-29T00:00:00.000Z'
  }
}

export function defaultWorkspaceProject(): Project {
  return {
 capabilities: structuredClone(defaultCapabilities), codingMode: false, prompt: '',
    id: DEFAULT_WORKSPACE_PROJECT_ID,
    name: 'Default Workspace',
    pinned: false,
    collapsed: false,
    sourceFolders: ['/workspace/default'],
    createdAt: '2026-07-29T00:00:00.000Z',
    updatedAt: '2026-07-29T00:00:00.000Z'
  }
}

export function previewProvider(): ModelProviderConfigDetail {
  return {
    index: 0,
    id: 'preview-provider',
    name: 'Preview model',
    protocol: 'openai_chat_completions',
    baseUrl: 'http://127.0.0.1:1',
    modelListUrl: '',
    apiKey: 'test',
    parameters: {},
    models: [{
      index: 0,
      id: 'preview-model',
      displayName: '',
      model: 'preview-model',
      parameters: {},
      parameterPresetMode: 'none',
      capabilities: { vision: true, toolUse: true },
      stream: false,
      maxContextTokens: 100_000,
      maxOutputTokens: 4_000,
      contextCompressionThreshold: 0.8,
      contextCompressionEnabled: false
    }]
  }
}

export function previewConfig(toolUse = true): AppConfigSnapshot {
  const base = previewProvider()
  const provider: ModelProviderConfigDetail = {
    ...base,
    models: [{
      ...base.models[0],
      capabilities: { ...base.models[0].capabilities, toolUse }
    }]
  }
  const defaultModel = resolveProviderModelConfig(provider, provider.models[0])
  return {
    ...config(),
    providers: [provider],
    defaultModelId: defaultModel.id,
    defaultModel
  }
}
