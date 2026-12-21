import { createRef } from 'react'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppConfigSnapshot } from '@shared/types'
import { notice } from '../notice'
import { ModelListPane } from './ModelListPane'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))
vi.mock('../notice', () => ({ notice: { error: vi.fn() } }))
afterEach(() => vi.unstubAllGlobals())

function renderModelListPane(onCreateModel: (templateId?: string) => void) {
  render(
    <ModelListPane
      config={{ providers: [] } as unknown as AppConfigSnapshot}
      listRef={createRef<HTMLDivElement>()}
      onCreateModel={onCreateModel}
      onRefresh={vi.fn()}
      onDeleteModel={vi.fn()}
      onEditModel={vi.fn()}
      onMoveModel={vi.fn()}
    />
  )
}

describe('model template menu', () => {
  it.each([
    { path: ['Local', 'Strata'], url: 'https://github.com/Niko1221/Strata' },
    { path: ['China', 'Alibaba Cloud'], url: 'https://www.aliyun.com/' },
    { path: ['China', 'Alibaba Cloud', 'Bailian'], url: 'https://www.aliyun.com/product/bailian' },
    { path: ['China', 'Alibaba Cloud', 'Qianwen AI'], url: 'https://www.qianwenai.com/' },
    { path: ['China', 'SiliconFlow', 'China'], url: 'https://www.siliconflow.cn/' },
    { path: ['China', 'SiliconFlow', 'Global'], url: 'https://www.siliconflow.com/' },
    { path: ['China', 'Baidu Qianfan'], url: 'https://cloud.baidu.com/product/qianfan.html' },
    { path: ['United States', 'Gemini'], url: 'https://ai.google.dev/gemini-api' },
    { path: ['Singapore', 'Agnes AI', 'Global'], url: 'https://platform.agnes-ai.com/' },
    { path: ['Singapore', 'Agnes AI', 'China'], url: 'https://platform.agnes-ai.cn/' }
  ])('opens the $path footer externally without creating a provider', async ({ path, url }) => {
    const user = userEvent.setup()
    const onCreateModel = vi.fn()
    const openExternalUrl = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('gale', { app: { openExternalUrl } })
    renderModelListPane(onCreateModel)
    await user.click(screen.getByLabelText('settings.new_provider'))
    let menu = within(screen.getByRole('menu'))
    for (const [depth, name] of path.entries()) {
      const group = menu.getByRole('menuitem', { name })
      if (depth === 2 && path[1] !== 'Alibaba Cloud') {
        expect(menu.queryByText('settings.provider_website')).toBeNull()
        expect(group.querySelector('img')).toBeNull()
      }
      group.focus()
      await user.keyboard('{ArrowRight}')
      await waitFor(() => expect(screen.getAllByRole('menu')).toHaveLength(depth + 2))
      menu = within(screen.getAllByRole('menu').at(-1)!)
    }
    const website = menu.getByRole('menuitem', { name: 'settings.provider_website' })
    expect(menu.getAllByRole('menuitem').at(-1)).toBe(website)
    expect(website.previousElementSibling).toBe(menu.getByRole('separator'))
    expect(website).toHaveAttribute('data-tooltip', url)
    expect(openExternalUrl).not.toHaveBeenCalled()
    if (path.includes('Gemini')) openExternalUrl.mockRejectedValueOnce(new Error('Browser unavailable'))
    await user.click(website)
    expect(openExternalUrl).toHaveBeenCalledExactlyOnceWith(url)
    expect(onCreateModel).not.toHaveBeenCalled()
    if (path.includes('Gemini')) expect(notice.error).toHaveBeenCalledWith('chat.failed_open_link')
  })

  it.each([
    ['OpenAI Responses', 'responses'],
    ['OpenAI Chat Completions', 'openai'],
  ])('creates the hosted-service %s template from its provider submenu', async (label, templateId) => {
    const user = userEvent.setup()
    const onCreateModel = vi.fn<(templateId?: string) => void>()
    renderModelListPane(onCreateModel)

    await user.click(screen.getByLabelText('settings.new_provider'))
    const unitedStates = screen.getByRole('menuitem', { name: 'United States' })
    expect(unitedStates.querySelector('img')).toBeVisible()
    unitedStates.focus()
    await user.keyboard('{ArrowRight}')

    await waitFor(() => expect(screen.getAllByRole('menu')).toHaveLength(2))
    const unitedStatesMenu = screen.getAllByRole('menu').at(-1)
    const openAi = within(unitedStatesMenu!).getByRole('menuitem', { name: 'OpenAI' })
    expect(openAi).toHaveClass('model-template-group')
    expect(openAi.querySelector('img')).toBeVisible()
    expect(within(unitedStatesMenu!).getByRole('menuitem', { name: 'Gemini' }).querySelector('img')).toBeVisible()
    openAi.focus()
    await user.keyboard('{ArrowRight}')

    await waitFor(() => expect(screen.getAllByRole('menu')).toHaveLength(3))
    const protocolMenu = screen.getAllByRole('menu').at(-1)
    expect(protocolMenu!.querySelector('img')).toBeNull()
    expect(within(protocolMenu!).getAllByRole('menuitem').map(item => item.textContent))
      .toEqual(['OpenAI Responses', 'OpenAI Chat Completions', 'settings.provider_website'])
    await user.click(within(protocolMenu!).getByRole('menuitem', { name: label }))

    expect(onCreateModel).toHaveBeenCalledWith(`united-states/openai/${templateId}`)
  })

  it('creates an official Anthropic protocol template from its provider submenu', async () => {
    const user = userEvent.setup()
    const onCreateModel = vi.fn<(templateId?: string) => void>()
    renderModelListPane(onCreateModel)

    await user.click(screen.getByLabelText('settings.new_provider'))
    const unitedStates = screen.getByRole('menuitem', { name: 'United States' })
    unitedStates.focus()
    await user.keyboard('{ArrowRight}')

    await waitFor(() => expect(screen.getAllByRole('menu')).toHaveLength(2))
    const unitedStatesMenu = screen.getAllByRole('menu').at(-1)
    const anthropic = within(unitedStatesMenu!).getByRole('menuitem', { name: 'Anthropic' })
    expect(anthropic).toHaveClass('model-template-group')
    anthropic.focus()
    await user.keyboard('{ArrowRight}')

    await waitFor(() => expect(screen.getAllByRole('menu')).toHaveLength(3))
    const anthropicMenu = screen.getAllByRole('menu').at(-1)
    const nativeAnthropic = within(anthropicMenu!).getByRole('menuitem', { name: 'Anthropic Messages' })
    await user.click(nativeAnthropic)

    expect(onCreateModel).toHaveBeenCalledWith('united-states/anthropic/anthropic')
  })

  it.each([
    { path: ['Alibaba Cloud', 'Bailian', 'PAYG API'], protocol: 'OpenAI Chat Completions', id: 'china/alibaba-cloud/bailian/payg-api/openai' },
    { path: ['Alibaba Cloud', 'Bailian', 'Token Plan'], protocol: 'OpenAI Responses', id: 'china/alibaba-cloud/bailian/token-plan/responses' },
    { path: ['Alibaba Cloud', 'Bailian', 'Token Plan'], protocol: 'Anthropic Messages', id: 'china/alibaba-cloud/bailian/token-plan/anthropic' },
    { path: ['Alibaba Cloud', 'Qianwen AI', 'PAYG API'], protocol: 'OpenAI Chat Completions', id: 'china/alibaba-cloud/qianwen/payg-api/openai' },
    { path: ['Alibaba Cloud', 'Qianwen AI', 'Token Plan'], protocol: 'Anthropic Messages', id: 'china/alibaba-cloud/qianwen/token-plan/anthropic' },
    { path: ['Tencent', 'TokenHub-Guangzhou'], protocol: 'OpenAI Responses', id: 'china/tencent/tokenhub-guangzhou/responses' },
    { path: ['Tencent', 'TokenHub-Singapore'], protocol: 'OpenAI Chat Completions', id: 'china/tencent/tokenhub-singapore/openai' },
    { path: ['Tencent', 'Token Plan-Guangzhou'], protocol: 'OpenAI Responses', id: 'china/tencent/token-plan-guangzhou/responses' },
    { path: ['Tencent', 'Token Plan-Singapore'], protocol: 'Anthropic Messages', id: 'china/tencent/token-plan-singapore/anthropic' },
    { path: ['Tencent', 'Coding Plan'], protocol: 'OpenAI Chat Completions', id: 'china/tencent/coding-plan/openai' },
    { path: ['MiniMax', 'PAYG API'], protocol: 'OpenAI Chat Completions', id: 'china/minimax/payg-api/openai' },
    { path: ['MiniMax', 'M Plan'], protocol: 'Anthropic Messages', id: 'china/minimax/m-plan/anthropic' },
    { path: ['MIMO', 'Token Plan-Europe'], protocol: 'OpenAI Responses', id: 'china/mimo/token-plan-europe/responses' },
    { path: ['VolcEngine', 'Agent Plan'], protocol: 'OpenAI Chat Completions', id: 'china/volcengine/agent-plan/openai' },
    { path: ['VolcEngine', 'Coding Plan'], protocol: 'Anthropic Messages', id: 'china/volcengine/coding-plan/anthropic' },
    { path: ['Kimi', 'PAYG API'], protocol: 'OpenAI Responses', id: 'china/kimi/payg-api/responses' },
    { path: ['Kimi', 'Kimi Code'], protocol: 'OpenAI Responses', id: 'china/kimi/kimi-code/responses' },
    { path: ['StepFun', 'PAYG API'], protocol: 'Anthropic Messages', id: 'china/stepfun/payg-api/anthropic' },
    { path: ['StepFun', 'Step Plan'], protocol: 'Anthropic Messages', id: 'china/stepfun/step-plan/anthropic' },
  ])('selects $id through its billing submenu', async ({ path, protocol, id }) => {
    const user = userEvent.setup()
    const onCreateModel = vi.fn<(templateId?: string) => void>()
    renderModelListPane(onCreateModel)

    await user.click(screen.getByLabelText('settings.new_provider'))
    let menu = screen.getByRole('menu')
    for (const [depth, name] of ['China', ...path].entries()) {
      const group = within(menu).getByRole('menuitem', { name })
      expect(group).toHaveClass('model-template-group')
      if (depth === path.length) expect(group.querySelector('img')).toBeNull()
      else expect(group.querySelector('img')).toBeVisible()
      group.focus()
      await user.keyboard('{ArrowRight}')
      await waitFor(() => expect(screen.getAllByRole('menu')).toHaveLength(depth + 2))
      menu = screen.getAllByRole('menu').at(-1)!
      if (depth === 1) expect(menu.querySelector('.model-template-option')).toBeNull()
    }
    expect(menu).toHaveClass('model-template-submenu')
    expect(within(menu).queryByText('settings.provider_website')).toBeNull()
    expect(menu.querySelector('img')).toBeNull()
    const option = within(menu).getByRole('menuitem', { name: protocol })
    expect(option).toHaveClass('model-template-option')
    option.focus()
    await user.keyboard('{Enter}')
    expect(onCreateModel).toHaveBeenCalledWith(id)
  })
})
