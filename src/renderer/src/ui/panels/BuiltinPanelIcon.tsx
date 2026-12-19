import { AppWindow, BookMarked, BookOpen, Bot, FileDiff, type LucideIcon } from 'lucide-react'
import type { BuiltinPanel } from '@shared/panels'
import { MemoryIcon } from '../MemoryIcon'
import { ExpertIcon } from '../ExpertIcon'

type PanelKind = Exclude<BuiltinPanel['kind'], 'subagent'>

const icons = {
  memory: MemoryIcon,
  modelInput: Bot,
  projectMemory: BookMarked,
  processes: AppWindow,
  experts: ExpertIcon,
  document: BookOpen,
  files: FileDiff
} satisfies Record<PanelKind, LucideIcon>

export function BuiltinPanelIcon({ kind, size = 16 }: { kind: PanelKind; size?: number }) {
  const Icon = icons[kind]
  return <Icon size={size} />
}
