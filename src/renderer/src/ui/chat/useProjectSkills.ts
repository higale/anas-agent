import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Project, SkillSnapshot } from '@shared/types'
import { notice } from '../notice'

export function useProjectSkills(project: Pick<Project, 'id' | 'skillDirectories' | 'capabilities'> | undefined, globalSkills: SkillSnapshot | undefined): SkillSnapshot | undefined {
  const { t } = useTranslation()
  const [loaded, setLoaded] = useState<{ project: typeof project; globalSkills?: SkillSnapshot; snapshot: SkillSnapshot }>()

  useEffect(() => {
    if (!project) return
    let cancelled = false
    void window.gale.skills.getShortcuts(project.id).then(snapshot => {
      if (!cancelled) setLoaded({ project, globalSkills, snapshot })
    }).catch(() => {
      if (!cancelled) notice.error(t('chat.failed_load_skill'))
    })
    return () => { cancelled = true }
  }, [project, globalSkills, t])

  return loaded && loaded.project === project && loaded.globalSkills === globalSkills ? loaded.snapshot : undefined
}
