import { useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { AppConfigSnapshot, ModelProviderConfigDetail } from '@shared/types'
import { ModelEditor } from './ModelEditor'
import { ModelListPane } from './ModelListPane'
import type { ModelDraft } from './modelDraft'

interface ModelSettingsProps {
  candidates: string[]
  config: AppConfigSnapshot | undefined
  editingModelIndex?: number
  editingProvider?: ModelProviderConfigDetail
  editingProviderModelIndex?: number
  listLoading: boolean
  listRef: RefObject<HTMLDivElement | null>
  modelDraft: ModelDraft
  sectionClass: string
  onCreateModel: (templateId?: string) => void | Promise<void>
  onAddProviderModels: (models: string[]) => boolean | void | Promise<boolean | void>
  onDeleteProviderModel: () => boolean | void | Promise<boolean | void>
  onDeleteModel: () => void | Promise<void>
  onEditModel: (index: number) => void | Promise<void>
  onMoveModel: (direction: -1 | 1) => void | Promise<void>
  onMoveProviderModel: (direction: -1 | 1) => void | Promise<void>
  onSelectProviderModel: (index: number) => boolean | void | Promise<boolean | void>
  onRefreshCandidates: () => void | Promise<void>
  onRefresh: () => Promise<void>
  onUpdateDraft: (update: Partial<ModelDraft>) => void
  onSaveDetails: (draft: ModelDraft) => Promise<void>
}

export function ModelSettings({
  candidates,
  config,
  editingModelIndex,
  editingProvider,
  editingProviderModelIndex,
  listLoading,
  listRef,
  modelDraft,
  sectionClass,
  onCreateModel,
  onAddProviderModels,
  onDeleteProviderModel,
  onDeleteModel,
  onEditModel,
  onMoveModel,
  onMoveProviderModel,
  onSelectProviderModel,
  onRefreshCandidates,
  onRefresh,
  onUpdateDraft,
  onSaveDetails
}: ModelSettingsProps) {
  const { t } = useTranslation()
  const [refreshing, setRefreshing] = useState(false)
  const refreshPending = useRef(false)
  async function refresh() {
    if (refreshPending.current) return
    refreshPending.current = true; setRefreshing(true)
    try { await onRefresh() }
    finally { refreshPending.current = false; setRefreshing(false) }
  }

  return (
    <section className={sectionClass} inert={refreshing} aria-busy={refreshing}>
      <ModelListPane
        config={config}
        disabled={refreshing}
        onRefresh={refresh}
        editingModelIndex={editingModelIndex}
        listRef={listRef}
        onCreateModel={onCreateModel}
        onDeleteModel={onDeleteModel}
        onEditModel={onEditModel}
        onMoveModel={onMoveModel}
      />
      {editingProvider
        ? (
            <ModelEditor
              key={editingProvider.id}
              candidates={candidates}
              provider={editingProvider}
              selectedModelIndex={editingProviderModelIndex}
              listLoading={listLoading}
              modelDraft={modelDraft}
              onAddProviderModels={onAddProviderModels}
              onDeleteProviderModel={onDeleteProviderModel}
              onMoveProviderModel={onMoveProviderModel}
              onSelectProviderModel={onSelectProviderModel}
              onRefreshCandidates={onRefreshCandidates}
              onUpdateDraft={onUpdateDraft}
              onSaveDetails={onSaveDetails}
            />
          )
        : (
            <div className="ui-editor-empty ui-editor">
              {config && <div className="ui-empty-state">{t('settings.add_provider_to_configure')}</div>}
            </div>
          )}
    </section>
  )
}
