import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { SkillSnapshot, SkillSummary } from '@shared/types'
import { ProjectResourceGroup, type ProjectDirectoryControls } from './ProjectResourceGroup'

export function ProjectSkillGroup({ skills, source = 'project', renderSkill, ...controls }: Omit<ProjectDirectoryControls, 'onAddDirectories'> & {
  skills?: SkillSnapshot
  source?: 'project' | 'expert'
  renderSkill(skill: SkillSummary): ReactNode
  onSelectionChange?(skills: SkillSummary[], checked: boolean): void
  isAllSelected?(skills: SkillSummary[]): boolean
  selectionDisabled?: boolean
  sourceSelection?: import('@shared/resourceSelection').ResourceSourceSelection
  onSourceModeChange?(ids: readonly string[], mode: import('@shared/resourceSelection').ResourceSelectionMode): void
}) {
  const { t } = useTranslation()
  return <ProjectResourceGroup kind="skill" source={source} {...controls}
    roots={(skills?.roots ?? []).filter(root => root.kind === source).map(root => ({ ...root,
      error: root.issue ? t(`settings.skill_root_${root.issue}`) : undefined
    }))}
    items={(skills?.skills ?? []).filter(skill => skill.source === source)} renderItem={renderSkill} />
}
