import { Bot, Code2, Earth, GitFork, Plug, Puzzle, Settings, SlidersHorizontal, Wand2 } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { MemoryIcon } from '../MemoryIcon'
import { ToolsIcon } from '../ToolsIcon'
import { ExpertIcon } from '../ExpertIcon'

export type SettingsTab = 'expert' | 'general' | 'chatMode' | 'environment' | 'subagents' | 'memory' | 'dev' | 'model' | 'mcp' | 'tools' | 'skills' | 'plugins'

export const settingsTabs: Array<{
  id: SettingsTab
  labelKey: string
  descriptionKey: string
  Icon: LucideIcon
}> = [
  { id: 'general', labelKey: 'settings.tabs.general', descriptionKey: 'settings.tab_descriptions.general', Icon: Settings },
  { id: 'model', labelKey: 'settings.tabs.model', descriptionKey: 'settings.tab_descriptions.model', Icon: Bot },
  { id: 'chatMode', labelKey: 'settings.tabs.chat_mode', descriptionKey: 'settings.tab_descriptions.chat_mode', Icon: SlidersHorizontal },
  { id: 'environment', labelKey: 'settings.tabs.environment', descriptionKey: 'settings.tab_descriptions.environment', Icon: Earth },
  { id: 'subagents', labelKey: 'settings.tabs.subagents', descriptionKey: 'settings.tab_descriptions.subagents', Icon: GitFork },
  { id: 'expert', labelKey: 'expert.title', descriptionKey: 'expert.subtitle', Icon: ExpertIcon },
  { id: 'skills', labelKey: 'settings.tabs.skills', descriptionKey: 'settings.tab_descriptions.skills', Icon: Wand2 },
  { id: 'mcp', labelKey: 'settings.tabs.mcp', descriptionKey: 'settings.tab_descriptions.mcp', Icon: Plug },
  { id: 'tools', labelKey: 'settings.tools_page', descriptionKey: 'settings.tab_descriptions.tools', Icon: ToolsIcon },
  { id: 'plugins', labelKey: 'plugins.title', descriptionKey: 'plugins.description', Icon: Puzzle },
  { id: 'memory', labelKey: 'settings.tabs.memory', descriptionKey: 'settings.tab_descriptions.memory', Icon: MemoryIcon },
  { id: 'dev', labelKey: 'settings.tabs.dev', descriptionKey: 'settings.tab_descriptions.dev', Icon: Code2 }
]
