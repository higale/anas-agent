import { useCallback, useEffect, useRef, useState } from 'react'
import type { TFunction } from 'i18next'
import type { SkillAvailabilityUpdate, SkillFilePreview, SkillImportError, SkillRootSummary, SkillRootUpdate, SkillSnapshot, SkillSummary } from '@shared/types'
import type { PackageFileUpdate } from '@shared/packageFiles'
import { errorDetail } from '@shared/recovery'
import type { ConfirmDialogRequest } from '../dialogs/AppDialogs'
import { notice } from '../notice'
import { useQueuedResourceSave } from '../useQueuedAutosave'
import type { SettingsTab } from './settingsTabs'

interface Options {
  openConfirmDialog: (request: ConfirmDialogRequest) => void
  settingsOpen: boolean
  settingsTab: SettingsTab
  t: TFunction
}

function skillImportErrorText(t: TFunction, error: SkillImportError): string {
  if (error.code === 'already_exists') return t('settings.skill_import_error_already_exists', { name: error.name })
  if (error.code === 'invalid_directory') return t('settings.skill_import_error_invalid_directory')
  if (error.code === 'invalid_skill') {
    const reason = t(`settings.skill_issue_${error.issue.code}`, {
      name: error.issue.name ?? '',
      expected: error.issue.expected ?? ''
    })
    return t('settings.skill_import_error_invalid_skill', {
      reason: error.issue.detail ? `${reason} ${error.issue.detail}` : reason
    })
  }
  return error.detail || t('settings.failed_import_skill')
}

export function useSkillsSettingsState({ openConfirmDialog, settingsOpen, settingsTab, t }: Options) {
  const [savedSkills, setSavedSkills] = useState<SkillSnapshot>()
  const [deletingSkill, setDeletingSkill] = useState(false)
  const deletingSkillRef = useRef(false)
  const snapshotRevision = useRef(0)
  const noticeId = 'settings-skill-status'
  const edits = useQueuedResourceSave<SkillAvailabilityUpdate, SkillAvailabilityUpdate>({
    merge: (_previous, update) => update,
    persist: (id, availability) => window.gale.skills.updateAvailability(undefined, id, availability),
    onSaved: (id, availability) => {
      snapshotRevision.current++
      setSavedSkills(current => current ? { ...current, skills: current.skills.map(skill => skill.id !== id ? skill
        : skill.configuredEnabled !== undefined ? { ...skill, configuredEnabled: availability.enabled } : { ...skill, enabled: availability.enabled }) } : current)
    },
    onSettled: (remaining, retry) => {
      if (remaining) notice.error(t('settings.failed_save_skill'), {
        id: noticeId, duration: Infinity, action: { label: t('common.retry'), onClick: retry }
      })
      else notice.dismiss(noticeId)
      void refreshSkills()
    }
  })
  const skills = savedSkills && edits.draft ? {
    ...savedSkills,
    skills: savedSkills.skills.map(skill => {
      const update = edits.draft?.[skill.id]
      if (!update) return skill
      return skill.configuredEnabled !== undefined ? { ...skill, configuredEnabled: update.enabled } : { ...skill, enabled: update.enabled }
    })
  } : savedSkills
  const readSkills = useCallback(async (): Promise<SkillSnapshot | undefined> => {
    await edits.waitForIdle()
    const revision = ++snapshotRevision.current
    try {
      const snapshot = await window.gale.skills.get()
      if (revision !== snapshotRevision.current) return undefined
      setSavedSkills(snapshot)
      return snapshot
    } catch {
      if (revision === snapshotRevision.current) {
        notice.error(t('chat.failed_load_skill'), { id: 'settings-skill-load' })
      }
      return undefined
    }
  }, [edits.waitForIdle, t])
  const refreshSkills = useCallback(async (): Promise<void> => { await readSkills() }, [readSkills])

  useEffect(() => {
    void refreshSkills()
    return window.gale.plugins.onChanged(() => { void refreshSkills() })
  }, [refreshSkills])

  useEffect(() => {
    if (settingsOpen && (settingsTab === 'skills' || settingsTab === 'plugins')) void refreshSkills()
  }, [refreshSkills, settingsOpen, settingsTab])

  async function addDirectory(): Promise<void> {
    try {
      await edits.waitForIdle()
      const result = await window.gale.skills.addDirectory()
      if (result.status === 'added') await refreshSkills()
    } catch {
      notice.error(t('settings.failed_add_skill_directory'), { id: noticeId })
    }
  }

  async function importDirectories(rootId: string, expectedDirectory: string): Promise<string | undefined> {
    try {
      await edits.waitForIdle()
      const result = await window.gale.skills.importDirectories(rootId, expectedDirectory)
      if (result.status === 'cancelled') return
      if (result.status === 'error') {
        notice.error(skillImportErrorText(t, result.error), { id: noticeId })
        return
      }
      const resultId = 'settings-skill-import-result'
      if (result.failures.length) {
        const lines = result.names.length ? [t('settings.skill_import_saved_names', { names: result.names.join(', ') })] : []
        for (const failed of result.failures) {
          lines.push(`${failed.name} — ${skillImportErrorText(t, failed.error)}`)
          if (failed.stagingPath) lines.push(t('settings.skill_import_check_path', { path: failed.stagingPath }))
        }
        notice.error(t('settings.skill_import_result', { saved: result.names.length, failed: result.failures.length }), {
          id: resultId, description: lines.join('\n'), duration: Infinity
        })
      } else {
        notice.success(t('settings.skills_imported', { count: result.names.length }), { id: resultId })
      }
      const snapshot = await readSkills()
      const first = result.names[0]
      return first ? snapshot?.skills.find(skill => skill.rootId === rootId && skill.name === first)?.id : undefined
    } catch {
      notice.error(t('settings.failed_import_skill'), { id: noticeId })
    }
  }

  function discardUsageEdits(shouldDiscard: (id: string) => boolean): void {
    const hasPendingEdits = edits.discardPending((draft) => {
      const retained = Object.fromEntries(Object.entries(draft).filter(([id]) => !shouldDiscard(id)))
      return Object.keys(retained).length === 0 ? undefined : retained
    })
    if (!hasPendingEdits) notice.dismiss(noticeId)
  }

  function deleteSkill(skill: SkillSummary): void {
    if (skill.source !== 'user' && skill.source !== 'external') return
    const root = savedSkills?.roots.find(root => root.id === skill.rootId)
    if (!root) return
    const rootPath = root.resolvedPath ?? root.path
    const original = savedSkills?.skills.find(item => item.id === skill.id)
    openConfirmDialog({
      title: t('settings.delete_skill_title', { name: skill.name }),
      description: t(skill.linked ? 'settings.delete_skill_link_description' : 'settings.delete_skill_description', { path: skill.dirPath }),
      confirmText: t('common.delete'),
      variant: 'danger',
      onConfirm: async () => {
        if (deletingSkillRef.current) return
        deletingSkillRef.current = true
        setDeletingSkill(true)
        try {
          await edits.waitForIdle()
          await window.gale.skills.delete(skill.id, { dirPath: skill.dirPath, linked: skill.linked, linkTarget: skill.linkTarget, resolvedDirPath: skill.resolvedDirPath, rootPath })
          discardUsageEdits(id => id === skill.id)
          setSavedSkills(current => {
            const currentSkill = current?.skills.find(item => item.id === skill.id)
            const currentRoot = current?.roots.find(item => item.id === skill.rootId)
            if (!current || (currentRoot?.resolvedPath ?? currentRoot?.path) !== rootPath
              || JSON.stringify(currentSkill) !== JSON.stringify(original)) return current
            return { ...current, skills: current.skills.filter(item => item.id !== skill.id) }
          })
          await refreshSkills()
        } catch (reason) {
          notice.error(t('settings.failed_delete_skill'), { id: noticeId, description: errorDetail(reason) })
        } finally {
          deletingSkillRef.current = false
          setDeletingSkill(false)
        }
      }
    })
  }

  function removeDirectory(root: SkillRootSummary): void {
    if (!root.removable) return
    openConfirmDialog({
      title: t('settings.remove_skill_directory_title', { name: root.name }),
      description: t('settings.remove_skill_directory_description'),
      confirmText: t('common.remove'),
      variant: 'danger',
      onConfirm: async () => {
        try {
          await edits.waitForIdle()
          await window.gale.skills.removeDirectory(root.id)
          discardUsageEdits(id => id.startsWith(`${root.id}:`))
          snapshotRevision.current++
          setSavedSkills(current => {
            if (current?.roots.find(item => item.id === root.id)?.path !== root.path) return current
            return { roots: current.roots.filter(item => item.id !== root.id), skills: current.skills.filter(skill => skill.rootId !== root.id) }
          })
          await refreshSkills()
        } catch {
          notice.error(t('settings.failed_remove_skill_directory'), { id: noticeId })
        }
      }
    })
  }

  async function moveDirectory(rootId: string, direction: -1 | 1): Promise<void> {
    try {
      await edits.waitForIdle()
      const directories = await window.gale.skills.moveDirectory(rootId, direction)
      snapshotRevision.current++
      setSavedSkills(current => {
        if (!current) return current
        const order = new Map(directories.map((directory, index) => [directory.id, index]))
        const roots = current.roots.filter(root => root.kind === 'external').sort((a, b) =>
          (order.get(a.id) ?? directories.length) - (order.get(b.id) ?? directories.length))
        let index = 0
        return { ...current, roots: current.roots.map(root => root.kind === 'external' ? roots[index++] : root) }
      })
      await refreshSkills()
    } catch {
      notice.error(t('settings.failed_move_skill_directory'), { id: noticeId })
    }
  }

  async function updateDirectory(rootId: string, update: SkillRootUpdate): Promise<void> {
    await edits.waitForIdle()
    const previous = savedSkills?.roots.find(root => root.id === rootId && root.kind === 'external')
    const acknowledged = await window.gale.skills.updateDirectory(rootId, update)
    if (update.id !== rootId) discardUsageEdits(id => id.startsWith(`${rootId}:`))
    if (!await readSkills()) {
      setSavedSkills(current => {
        const actual = current?.roots.find(root => root.id === rootId)
        if (!current || !actual || actual.path !== acknowledged.path || JSON.stringify(actual) !== JSON.stringify(previous)) return current
        return { roots: current.roots.map(root => root.id === rootId ? { ...root, ...acknowledged } : root),
          skills: acknowledged.id === rootId ? current.skills : current.skills.filter(skill => skill.rootId !== rootId) }
      })
    }
  }

  async function updateAvailability(skillIds: string | string[], update: SkillAvailabilityUpdate): Promise<void> {
    if (deletingSkillRef.current) return
    const ids = Array.isArray(skillIds) ? skillIds : [skillIds]
    await edits.save(Object.fromEntries(ids.map(id => [id, update])))
  }

  async function saveFile(preview: SkillFilePreview, update: PackageFileUpdate): Promise<SkillFilePreview> {
    await edits.waitForIdle()
    const saved = await window.gale.skills.saveFile(undefined, preview.skillId, preview.relativePath, { ...update, rootPath: preview.rootPath })
    if (saved.skillId !== preview.skillId) discardUsageEdits(id => id === preview.skillId)
    await refreshSkills()
    return saved
  }

  return {
    addDirectory,
    deleteSkill,
    deletingSkill,
    importDirectories,
    moveDirectory,
    refreshSkills,
    removeDirectory,
    saveFile,
    savedSkills,
    skills,
    updateDirectory,
    updateAvailability
  }
}
