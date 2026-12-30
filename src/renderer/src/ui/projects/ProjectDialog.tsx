import { acceptDirectoryDiscovery, mergeResourceDirectories, updateResourceDirectory, type ResourceDirectory, type ResourceDirectoryUpdate } from '@shared/resourceIdentity'
import { ExpertSelectionEditor } from '../ExpertSelectionEditor'
import { expertSelection } from '@shared/expert'
import * as Tabs from '@radix-ui/react-tabs'
import * as Dialog from '@radix-ui/react-dialog'
import { Folder, FolderPlus, Plus, Save, X } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { DragEvent, FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import {
  isDefaultWorkspaceProject,
  type AppConfigSnapshot,
  type Project,
  type ProjectCreateRequest,
  type IconColor,
  type IconName,
  type ProjectModelSelection
} from '@shared/types'
import { findProviderModelConfig } from '@shared/modelConfig'
import { unwrapProjectResult } from '@shared/projectOperation'
import { getAvailableProjectName, getProjectFolderName } from '@shared/projectName'
import { projectErrorDescription } from './projectErrorDescription'
import { defaultCapabilities, defaultProjectSettings, removeEmptyMissingMcpSelections } from '@shared/agentCapabilities'
import type { SkillSnapshot, McpToolStatus, RuntimeToolStatus } from '@shared/types'
import { CapabilityEditor } from '../CapabilityEditor'
import { notice } from '../notice'
import { CheckboxField } from '../CheckboxField'
import type { AgentAccessMode } from '@shared/agentTypes'
import { ComposerAccessPicker } from '../chat/ComposerAccessPicker'
import { ModelPicker } from '../model/ModelPicker'
import { ModelParameterPresetPicker } from '../model/ModelParameterPresetPicker'
import { projectDraftModelSelection } from '@shared/draftModelSelection'
import { dataTransferHasFiles } from '../dragDrop'
import { IconPicker } from '../icons/IconPicker'
import { DEFAULT_ICON_NAME, iconChoiceFromFields, iconFieldsFromChoice } from '@shared/iconAppearance'
import { ProjectPromptPreviews } from './ProjectPromptPreviews'
import { compressionPromptError, COMPRESSION_PROMPT_MAX_LENGTH, summaryPromptForLanguage } from '@shared/summaryPrompt'
import { getLanguageOptions, resolveLanguagePreference } from '../../i18n'
import type { ToolSnapshot } from '@shared/toolPackages'
import { useResourceCatalog } from '../useResourceCatalog'
import { removeResourceSources } from '@shared/resourceSelection'

interface ProjectDialogProps {
  open: boolean
  suspended?: boolean
  project?: Project
  projects?: Project[]
  config?: AppConfigSnapshot
  currentModelSelection?: ProjectModelSelection
  onClose: () => void
  onSave: (request: ProjectCreateRequest) => Promise<Project>
}

export function ProjectDialog({ open, suspended = false, project, projects = [], config, currentModelSelection, onClose, onSave }: ProjectDialogProps) {
  const { t } = useTranslation()
  const nameInputId = useId()
  const [name, setName] = useState('')
  const [expert, setExpert] = useState(() => expertSelection(undefined))
  const [icon, setIcon] = useState<IconName>()
  const [iconData, setIconData] = useState<string>()
  const [iconSvgTransform, setIconSvgTransform] = useState<import('@shared/iconImageEdit').IconImageTransform>()
  const [iconImageEdit, setIconImageEdit] = useState<import('@shared/iconImageEdit').IconImageEdit>()
  const [iconEmoji, setIconEmoji] = useState<string>()
  const [iconColor, setIconColor] = useState<IconColor>()
  const [sourceFolders, setSourceFolders] = useState<string[]>([])
  const [defaultDirectory, setDefaultDirectory] = useState('')
  const [skillDirectories, setSkillDirectories] = useState<ResourceDirectory[]>([])
  const [toolDirectories, setToolDirectories] = useState<ResourceDirectory[]>([])
  const [choosingTools, setChoosingTools] = useState(false)
  const [choosingSkills, setChoosingSkills] = useState(false)
  const [prompt, setPrompt] = useState('')
  const [compressionPrompt, setCompressionPrompt] = useState('')
  const [promptTab, setPromptTab] = useState('project')
  const compressionError = compressionPromptError(compressionPrompt)
  const [codingMode, setCodingMode] = useState(defaultProjectSettings.codingMode)
  const [capabilities, setCapabilities] = useState(() => structuredClone(defaultCapabilities))
  const [mcpStatus, setMcpStatus] = useState<McpToolStatus>()
  const [runtimeToolStatus, setRuntimeToolStatus] = useState<RuntimeToolStatus>()
  const [accessMode, setAccessMode] = useState<AgentAccessMode>('smart_approval')
  const [modelConfigId, setModelConfigId] = useState<string>()
  const [modelParameterPresetId, setModelParameterPresetId] = useState<string | null>()
  const [iconPending, setIconPending] = useState(false)
  const [busy, setBusy] = useState(false)
  const [dragActive, setDragActive] = useState(false)
  const nameInputRef = useRef<HTMLInputElement | null>(null)
  const searchSettingsRef = useRef<HTMLButtonElement>(null)
  const resumeNetwork = useRef(false)
  const dragDepthRef = useRef(0)
  const sessionRef = useRef(0)
  // Hide only the modal while the full tools page is active. The project draft stays in this session.
  useLayoutEffect(() => {
    if (!open || suspended) resumeNetwork.current = open && suspended
  }, [open, suspended])
  const editing = Boolean(project)
  const defaultWorkspace = project ? isDefaultWorkspaceProject(project) : false
  const selection = projectDraftModelSelection(config?.providers, { modelConfigId, modelParameterPresetId })
  const selectedModel = findProviderModelConfig(config?.providers ?? [], selection?.modelConfigId)
  const draft = useMemo<ProjectCreateRequest>(() => {
    const preferences = {
      name: name.trim(),
      ...(icon ? { icon } : {}),
      ...(iconData ? { iconData, iconSvgTransform, iconImageEdit } : {}),
      ...(iconEmoji ? { iconEmoji } : {}),
      ...(iconColor ? { iconColor } : {}),
      ...(modelConfigId ? { modelConfigId, modelParameterPresetId } : {})
    }
    return { ...preferences, expert, sourceFolders, skillDirectories, toolDirectories,
        capabilities: config ? removeEmptyMissingMcpSelections(capabilities, new Set(config.mcpServers.map((server) => server.key!))) : capabilities,
        prompt, codingMode, ...(accessMode !== 'smart_approval' ? { accessMode } : {}), ...(compressionPrompt.trim() ? { compressionPrompt } : {}) }
  }, [expert, accessMode, capabilities, codingMode, compressionPrompt, config, icon, iconColor, iconData, iconSvgTransform, iconImageEdit, iconEmoji, modelConfigId,
    modelParameterPresetId, name, prompt, sourceFolders, skillDirectories, toolDirectories])

  useLayoutEffect(() => {
    sessionRef.current += 1
    return () => { sessionRef.current += 1 }
  }, [open, project])

  function closeSession(): void {
    sessionRef.current += 1
    onClose()
  }

  useEffect(() => {
    if (!open) return
    const selectedCodingMode = project?.codingMode ?? defaultProjectSettings.codingMode
    setExpert(expertSelection(project?.expert))
    setName(project?.name ?? '')
    setIcon(project?.icon)
    setIconData(project?.iconData)
    setIconSvgTransform(project?.iconSvgTransform)
    setIconImageEdit(project?.iconImageEdit)
    setIconEmoji(project?.iconEmoji)
    setIconColor(project?.iconColor)
    setSourceFolders(project ? project.sourceFolders : [])
    setSkillDirectories(project ? project.skillDirectories ?? [] : [])
    setToolDirectories(project ? project.toolDirectories ?? [] : [])
    setPrompt(project?.prompt ?? defaultProjectSettings.prompt)
    setCodingMode(selectedCodingMode)
    setCapabilities(structuredClone(project ? project.capabilities : defaultCapabilities))
    setAccessMode(project ? project.accessMode ?? 'smart_approval' : 'smart_approval')
    setModelConfigId(project?.modelConfigId)
    setModelParameterPresetId(project?.modelParameterPresetId)
    setCompressionPrompt(project ? project.compressionPrompt ?? '' : '')
    setPromptTab('project')
    setBusy(false)
    setChoosingSkills(false)
    setChoosingTools(false)
    setIconPending(false)
    dragDepthRef.current = 0
    setDragActive(false)
  }, [open, project])

  // Saving can acknowledge an optimistic setting without changing its value.
  // Re-read the effective path when that settings snapshot is replaced.
  useEffect(() => {
    if (!open) return
    let disposed = false
    void window.gale.projects.getDefaultDirectory().then(directory => {
      if (!disposed) setDefaultDirectory(directory)
    }).catch(reason => {
      if (!disposed) notice.error(t('chat.failed_load_app'), { description: projectErrorDescription(reason, t) })
    })
    return () => { disposed = true }
  }, [open, config?.settings, t])

  function loadDefaultCompressionPrompt(): void {
    const code = resolveLanguagePreference(config?.settings.language)
    const name = getLanguageOptions().find(language => language.code === code)?.name ?? code
    setCompressionPrompt(summaryPromptForLanguage({ code, name }, codingMode))
  }

  useEffect(() => {
    if (!open) return
    let disposed = false
    let receivedMcpStatus = false
    setMcpStatus(undefined)
    setRuntimeToolStatus(undefined)
    const unsubscribe = window.gale.mcp.onStatus((status) => {
      receivedMcpStatus = true
      if (!disposed) setMcpStatus(status)
    })
    void Promise.all([window.gale.mcp.status(), window.gale.app.getRuntimeTools()])
      .then(([mcp, tools]) => {
        if (disposed) return
        if (!receivedMcpStatus) setMcpStatus(mcp ?? undefined)
        setRuntimeToolStatus(tools)
      }).catch((reason) => { if (!disposed) notice.error(t('chat.failed_load_app'), { description: projectErrorDescription(reason, t) }) })
    return () => { disposed = true; unsubscribe() }
  }, [open, project?.id, t])

  const catalogScope = open ? project?.id ?? 'new-project' : ''
  const skillCatalog = useResourceCatalog<SkillSnapshot>(catalogScope, JSON.stringify(skillDirectories),
    () => window.gale.skills.get({ projectId: project?.id, skillDirectories }),
    reason => notice.error(t('chat.failed_load_app'), { description: projectErrorDescription(reason, t) }))
  const toolCatalog = useResourceCatalog<ToolSnapshot>(catalogScope, JSON.stringify([toolDirectories, config?.customTools]),
    () => window.gale.tools.get({ projectId: project?.id, toolDirectories }),
    reason => notice.error(t('custom_tools.update_failed'), { description: String(reason) }))
  const skills = skillCatalog.value, projectTools = toolCatalog.value
  const catalogPending = Boolean((skills && skillCatalog.stale) || (projectTools && toolCatalog.stale))
  useEffect(() => { if (skills && !skillCatalog.stale) setSkillDirectories(current => acceptDirectoryDiscovery(current, skills.roots)) }, [skills, skillCatalog.stale])
  useEffect(() => { if (projectTools && !toolCatalog.stale) setToolDirectories(current => acceptDirectoryDiscovery(current, projectTools.roots)) }, [projectTools, toolCatalog.stale])

  function editDirectory(kind: 'skill' | 'tool', path: string, update: ResourceDirectoryUpdate): void {
    const directories = kind === 'skill' ? skillDirectories : toolDirectories
    const before = directories.find(directory => directory.path === path)
    if (!before) return
    const next = updateResourceDirectory(directories, path, update)
    if (kind === 'skill') setSkillDirectories(next)
    else setToolDirectories(next)
  }

  function appendSourceFolders(folders: string[]): void {
    setSourceFolders((current) => Array.from(new Set([...current, ...folders])))
  }

  function setPrimarySourceFolder(folder: string): void {
    setSourceFolders((current) => [folder, ...current.filter((item) => item !== folder)])
  }

  async function chooseDirectories(kind: 'skill' | 'tool'): Promise<void> {
    const session = sessionRef.current
    const setChoosing = kind === 'skill' ? setChoosingSkills : setChoosingTools
    const setDirectories = kind === 'skill' ? setSkillDirectories : setToolDirectories
    setChoosing(true)
    try {
      const result = await (kind === 'skill'
        ? window.gale.projects.chooseSkillDirectories() : window.gale.projects.chooseToolDirectories())
      if (session !== sessionRef.current) return
      const selected = unwrapProjectResult(result)
      if (selected.length) setDirectories(current => mergeResourceDirectories(current, selected))
    } catch (reason) {
      if (session !== sessionRef.current) return
      notice.error(t(`project.failed_choose_${kind}_directories`), { description: projectErrorDescription(reason, t) })
    } finally { if (session === sessionRef.current) setChoosing(false) }
  }

  async function chooseSourceFolders(): Promise<void> {
    const session = sessionRef.current
    try {
      const result = await window.gale.projects.chooseSourceFolders()
      if (session !== sessionRef.current) return
      const selected = unwrapProjectResult(result)
      if (selected.length === 0) return
      appendSourceFolders(selected)
    } catch (reason) {
      if (session !== sessionRef.current) return
      notice.error(t('project.failed_choose_folders'), { description: projectErrorDescription(reason, t) })
    }
  }

  function handleDragEnter(event: DragEvent<HTMLDivElement>): void {
    if (busy || !dataTransferHasFiles(event.dataTransfer)) return
    event.preventDefault()
    dragDepthRef.current += 1
    setDragActive(true)
  }

  function handleDragOver(event: DragEvent<HTMLDivElement>): void {
    if (busy || !dataTransferHasFiles(event.dataTransfer)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    setDragActive(true)
  }

  function handleDragLeave(event: DragEvent<HTMLDivElement>): void {
    if (!dataTransferHasFiles(event.dataTransfer)) return
    event.preventDefault()
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) setDragActive(false)
  }

  async function handleDrop(event: DragEvent<HTMLDivElement>): Promise<void> {
    if (!dataTransferHasFiles(event.dataTransfer)) return
    event.preventDefault()
    dragDepthRef.current = 0
    setDragActive(false)
    if (busy) return
    const droppedFiles = Array.from(event.dataTransfer.files)
    if (droppedFiles.length === 0) return
    const session = sessionRef.current
    try {
      const result = await window.gale.projects.fromDroppedFiles(droppedFiles)
      if (session !== sessionRef.current) return
      const selected = unwrapProjectResult(result)
      appendSourceFolders(selected)
    } catch (reason) {
      if (session !== sessionRef.current) return
      notice.error(t('project.failed_drop_folders'), { description: projectErrorDescription(reason, t) })
    }
  }

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (compressionError || iconPending) return
    if (busy) return
    const session = sessionRef.current
    setBusy(true)
    try {
      await onSave(draft)
      if (session === sessionRef.current) closeSession()
    } catch (reason) {
      if (session !== sessionRef.current) return
      notice.error(t(editing ? 'project.failed_update' : 'project.failed_create'), { description: projectErrorDescription(reason, t) })
      setBusy(false)
    }
  }

  return (
    <Dialog.Root open={open && !suspended} onOpenChange={(nextOpen) => { if (!nextOpen && !busy) closeSession() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="ui-backdrop" />
        <Dialog.Content
          asChild
          className="ui-dialog ui-dialog-medium ui-dialog-font-scaled ui-dialog-centered ui-dialog-safe-area ui-dialog-fixed-footer ui-popover project-dialog ui-dialog-split"
          onPointerDownOutside={(event) => event.preventDefault()}
          onEscapeKeyDown={event => {
            // Let the inline name editor cancel its draft before dismissing the project dialog.
            if (event.target instanceof Element && event.target.closest('.ui-resource-name-editor')) event.preventDefault()
          }}
          onOpenAutoFocus={(event) => {
            if (resumeNetwork.current && searchSettingsRef.current) {
              resumeNetwork.current = false
              event.preventDefault()
              const details = searchSettingsRef.current.closest('details')
              if (details) details.open = true
              searchSettingsRef.current.focus()
            } else if (!defaultWorkspace) {
              event.preventDefault()
              nameInputRef.current?.focus({ preventScroll: true })
            }
          }}
        >
          <form onSubmit={(event) => void handleSubmit(event)}>
            <div className="ui-dialog-body ui-dialog-panes">
              <div className="ui-dialog-pane ui-dialog-pane-fill">
                <div className="ui-form-section ui-form-section-fill">
                  <header className="ui-dialog-header project-dialog-header">
                    <IconPicker key={project?.id ?? 'new'} disabled={busy} onPendingChange={setIconPending}
                      label={t('icon_picker.choose_icon')} maxImageSize={128}
                      value={iconChoiceFromFields({ iconData, iconSvgTransform, iconImageEdit, iconEmoji, iconColor, icon }, DEFAULT_ICON_NAME)}
                      onChange={choice => { const fields = iconFieldsFromChoice(choice); setIconData(fields.iconData); setIconImageEdit(fields.iconImageEdit); setIconSvgTransform(fields.iconSvgTransform); setIconEmoji(fields.iconEmoji); setIconColor(fields.iconColor); setIcon(fields.icon ?? DEFAULT_ICON_NAME) }} />
                    <div>
                      <div className="project-dialog-title-row">
                        <Dialog.Title asChild>
                          <h2 className="ui-dialog-title">{t(editing ? 'project.edit_title' : 'project.create_title')}</h2>
                        </Dialog.Title>
                        {defaultWorkspace && <span className="project-default-badge">{t('common.default')}</span>}
                      </div>
                      <Dialog.Description asChild>
                        <p className="ui-dialog-description">
                          {t(defaultWorkspace ? 'project.edit_default_description' : editing ? 'project.edit_description' : 'project.create_description')}
                        </p>
                      </Dialog.Description>
                    </div>
                    {open && <ProjectPromptPreviews project={draft} projectId={project?.id} settings={config?.settings}
                      currentModelSelection={currentModelSelection} disabled={busy} />}
                  </header>

                  <div className="ui-field-stack">
                    <label className="ui-field-label" htmlFor={nameInputId}>{t('project.name')}</label>
                    <input
                      className="ui-input"
                      id={nameInputId}
                      ref={nameInputRef}
                      value={name}
                      readOnly={defaultWorkspace}
                      maxLength={80}
                      onChange={(event) => setName(event.target.value)}
                      placeholder={(!editing && getProjectFolderName(sourceFolders[0], document.documentElement.dataset.platform === 'win32'))
                        || getAvailableProjectName(projects, t('project.untitled_name_prefix'), project?.id)}
                    />
                  </div>

                  <Tabs.Root value={promptTab} onValueChange={setPromptTab}
                    className="ui-field-stack ui-field-stack-fill project-prompt-tabs">
                    <div className="ui-toolbar ui-toolbar-between">
                      <Tabs.List className="ui-tab-list" aria-label={t('project.prompt_tabs')}>
                        {(['project', 'compression'] as const).map(tab => <div key={tab} className="ui-tab-item" data-active={promptTab === tab}>
                          <Tabs.Trigger className="ui-tab-trigger" value={tab} disabled={busy}>
                            {t(tab === 'project' ? 'project.project_prompt' : 'settings.view_context_compression_prompt')}
                          </Tabs.Trigger>
                        </div>)}
                      </Tabs.List>
                      {promptTab === 'compression' && <button type="button" className="ui-button ui-button-compact"
                        disabled={busy} onClick={loadDefaultCompressionPrompt}>{t('project.load_default_prompt')}</button>}
                    </div>
                    <Tabs.Content value="project" tabIndex={-1} className="ui-tab-content ui-field-stack ui-field-stack-fill">
                      <textarea aria-label={t('project.project_prompt')} className="ui-textarea ui-textarea-fixed ui-code-textarea ui-textarea-wrap" value={prompt}
                        maxLength={50_000} rows={2} disabled={busy} onChange={(event) => setPrompt(event.target.value)} />
                    </Tabs.Content>
                    <Tabs.Content value="compression" tabIndex={-1} className="ui-tab-content ui-field-stack ui-field-stack-fill">
                      <textarea aria-label={t('settings.view_context_compression_prompt')} className="ui-textarea ui-textarea-fixed ui-code-textarea ui-textarea-wrap"
                        value={compressionPrompt} maxLength={COMPRESSION_PROMPT_MAX_LENGTH} rows={2} disabled={busy}
                        placeholder={t('project.compression_prompt_placeholder')} aria-invalid={Boolean(compressionError)}
                        onChange={event => setCompressionPrompt(event.target.value)} />
                      <div className={compressionError ? 'ui-field-hint ui-status-danger' : 'ui-field-hint'}>
                        {t(compressionError ? 'project.compression_prompt_invalid' : 'project.compression_prompt_hint')}
                      </div>
                    </Tabs.Content>
                  </Tabs.Root>

                  <section className="ui-field-stack">
                    <div className="ui-row-between">
                      <span className="ui-field-label">{t('project.source_folders')}</span>
                    </div>

                    <div
                      className={dragActive ? 'project-folders drag-active' : 'project-folders'}
                      data-empty={sourceFolders.length === 0 ? true : undefined}
                      onDragEnter={handleDragEnter}
                      onDragOver={handleDragOver}
                      onDragLeave={handleDragLeave}
                      onDrop={(event) => void handleDrop(event)}
                    >
                      {sourceFolders.length > 0 && <div className="project-folder-list">
                        {sourceFolders.map((folder, index) => (
                          <div
                            className="project-folder-item"
                            data-multiple={sourceFolders.length > 1 ? true : undefined}
                            key={folder}
                          >
                            <Folder size={15} />
                            <span className="ui-truncate" title={folder}>{folder}</span>
                            {sourceFolders.length > 1 && (index === 0 ? (
                              <span className="project-folder-primary-badge">{t('project.primary_folder')}</span>
                            ) : (
                              <button
                                className="project-folder-set-primary"
                                type="button"
                                disabled={busy}
                                onClick={() => setPrimarySourceFolder(folder)}
                              >
                                {t('project.set_primary_folder')}
                              </button>
                            ))}
                            <button
                              className="ui-icon-button"
                              type="button"
                              disabled={busy}
                              aria-label={t('project.remove_folder', { folder })}
                              onClick={() => setSourceFolders((folders) => folders.filter((item) => item !== folder))}
                            >
                              <X size={14} />
                            </button>
                          </div>
                        ))}
                      </div>}
                      <button
                        className="project-folder-add"
                        type="button"
                        aria-label={t(dragActive ? 'project.drop_folders' : 'project.add_folders')}
                        onClick={() => void chooseSourceFolders()}
                        disabled={busy}
                      >
                        <span className="project-folder-add-label">
                          <FolderPlus size={18} />
                          <span>{t(dragActive ? 'project.drop_folders' : 'project.add_folders')}</span>
                        </span>
                        {sourceFolders.length === 0 && <span className="project-folder-item" data-default>
                          <span className="ui-truncate" title={defaultDirectory}>{t('project.default_directory_hint', {
                            directory: defaultDirectory || t('settings.project_default_directory')
                          })}</span>
                        </span>}
                      </button>
                    </div>
                  </section>
                  <div className="ui-row">
                    <ComposerAccessPicker modal disabled={busy} accessMode={accessMode} onChange={setAccessMode} />
                    <div className="composer-model-selection-group ui-push-end">
                      <ModelPicker
                        modal
                        providers={config?.providers}
                        selectedId={selection?.modelConfigId}
                        defaultModelId={config?.defaultModelId}
                        disabled={busy || !config}
                        onClear={() => {
                          setModelConfigId(undefined)
                          setModelParameterPresetId(undefined)
                        }}
                        onSelect={(id) => {
                          setModelConfigId(id)
                          setModelParameterPresetId(findProviderModelConfig(config?.providers ?? [], id)?.defaultParameterPresetId ?? null)
                        }}
                      />
                      <ModelParameterPresetPicker
                        modal
                        disabled={busy}
                        model={selectedModel}
                        selectedId={selection?.modelParameterPresetId ?? undefined}
                        onSelect={setModelParameterPresetId}
                      />
                    </div>
                  </div>
                </div>
              </div>
              <section className="ui-dialog-pane ui-form-section" aria-label={t('settings.capabilities')}>
                <h3 className="ui-dialog-title">{t('settings.capabilities')}</h3>
                {(skillCatalog.failed || toolCatalog.failed) && <div role="alert" className="ui-row">
                  <span>{t('chat.failed_load_app')}</span><button type="button" className="ui-button" onClick={() => {
                    if (skillCatalog.failed) skillCatalog.retry()
                    if (toolCatalog.failed) toolCatalog.retry()
                  }}>{t('common.retry')}</button>
                </div>}
                <CapabilityEditor customTools={projectTools?.tools} customToolRoots={projectTools?.roots} value={capabilities} skills={skills} mcpStatus={mcpStatus} mcpServers={config?.mcpServers} runtimeToolStatus={runtimeToolStatus} disabled={busy} pending={catalogPending}
                  searchSettingsRef={searchSettingsRef}
                  subagents={config?.subagents ?? []}
                  onChange={setCapabilities}
                  additionalSections={<div className="ui-form-section ui-form-section-divided"><ExpertSelectionEditor entries={config?.experts ?? []} value={expert} disabled={busy} onChange={setExpert} /></div>}
                  projectTools={{
                    disabled: choosingTools,
                    onAddDirectories: () => void chooseDirectories('tool'),
                    onUpdateDirectory: (path, update) => editDirectory('tool', path, update),
                    onRemoveDirectory: path => {
                      const ids = toolDirectories.filter(directory => directory.path === path).map(directory => `project:${directory.id}`)
                      setToolDirectories(current => current.filter(directory => directory.path !== path))
                      setCapabilities(current => ({ ...current, customTools: removeResourceSources(current.customTools, ids) }))
                    }
                  }}
                  projectSkills={{
                    disabled: choosingSkills,
                    onAddDirectories: () => void chooseDirectories('skill'),
                    onUpdateDirectory: (path, update) => editDirectory('skill', path, update),
                    onRemoveDirectory: path => {
                      const ids = skillDirectories.filter(directory => directory.path === path).map(directory => `project:${directory.id}`)
                      setSkillDirectories(current => current.filter(directory => directory.path !== path))
                      setCapabilities(current => ({ ...current, skills: removeResourceSources(current.skills, ids) }))
                    }
                  }}
                  onSetAll={(capabilities, checked) => { setCapabilities(capabilities); setExpert(current => ({ ...current, mode: checked ? 'all' : 'off' })) }} />
              </section>
            </div>

            <footer className="ui-dialog-footer">
              <div className="ui-row ui-row-lg ui-dialog-footer-start">
                <CheckboxField className="ui-checkbox-field-inline" checked={codingMode} disabled={busy}
                  label={t('project.coding_mode')} onChange={setCodingMode} />
              </div>
              <Dialog.Close asChild>
                <button className="ui-button ui-button-compact" type="button" disabled={busy}>
                  <X size={14} />
                  <span>{t('common.cancel')}</span>
                </button>
              </Dialog.Close>
              <button
                className="ui-button ui-button-compact ui-button-primary"
                type="submit"
                disabled={busy || iconPending || Boolean(compressionError)}
              >
                {editing ? <Save size={14} /> : <Plus size={14} />}
                <span>{t(editing ? 'common.save' : 'project.create')}</span>
              </button>
            </footer>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
