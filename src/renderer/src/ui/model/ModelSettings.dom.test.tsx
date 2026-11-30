import { diffViewSettingsFixture } from '../../../../test/diffViewSettingsFixture'
import { environmentContextFixture } from '../../../../test/environmentContextFixture'
import { createRef } from 'react'
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { AppConfigSnapshot } from '@shared/types'
import { ModelSettings } from './ModelSettings'
import { emptyModelDraft } from './modelDraft'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

const emptyConfig = { customTools: [],
  providers: [],
  subagents: [],
  mcpServers: [],
  settings: {
    profile: {
      assistant: { name: 'Ananas', role: '', newAvatarPath: '' },
      user: { preferredName: '', personalInfo: '' }
    },
    speechReply: { enabled: false, voice: '', speed: 1 },
    language: 'en',
    theme: 'dark',
    showThemeInTitlebar: true,
    fontSize: 14,
    chatContentWidth: 'narrow',
    attachmentTextMaxChars: 200_000,
    attachmentTextOverflow: 'truncate',
    logLevel: 'info',
    logRetentionDays: 14,
    maxModelCallsPerRun: 100,
      runningProcessDisplay: 'expanded', showModelRounds: true,
    environmentContext: environmentContextFixture(),
    sidebarVisible: true,
    sidebarWidth: 260,
      workspacePanelWidth: 480, memoryMode: 'background', showMemoryActivityInTitlebar: true, ...diffViewSettingsFixture,
    sidebarCollapsedSections: { pinnedProjects: false, projects: false },
    projectDefaultDirectory: '', backupDir: ''
  }
} satisfies AppConfigSnapshot

describe('empty model settings', () => {
  it('hides the unbound editor until a provider exists', () => {
    render(
      <ModelSettings
        candidates={[]}
        config={emptyConfig}
        listLoading={false}
        listRef={createRef<HTMLDivElement>()}
        modelDraft={emptyModelDraft()}
        sectionClass="settings-workbench ui-workbench ui-grid-sidebar"
        onCreateModel={vi.fn()}
        onAddProviderModels={vi.fn()}
        onDeleteProviderModel={vi.fn()}
        onDeleteModel={vi.fn()}
        onEditModel={vi.fn()}
        onMoveModel={vi.fn()}
        onMoveProviderModel={vi.fn()}
        onSelectProviderModel={vi.fn()}
        onRefreshCandidates={vi.fn()}
        onRefresh={vi.fn()}
        onUpdateDraft={vi.fn()}
        onSaveDetails={vi.fn()}
      />
    )

    expect(screen.queryByLabelText('settings.name')).not.toBeInTheDocument()
    const emptyState = screen.getByText('settings.add_provider_to_configure')
    expect(emptyState).toBeInTheDocument()
    expect(emptyState).toBeVisible()
    expect(screen.queryByRole('heading', { name: 'settings.model' })).not.toBeInTheDocument()
  })
})
