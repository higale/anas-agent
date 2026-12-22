import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { ModelListUrlPopover } from './ModelListUrlPopover'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, options?: { url?: string }) => options?.url ?? key })
}))

const trigger = () => screen.getByLabelText('settings.edit_model_list_settings')
const input = () => screen.getByLabelText('settings.model_list_url')
const clearButton = () => screen.getByRole('button', { name: 'settings.clear_model_list_url' })

describe('model list URL settings', () => {
  it('locks the Agent Plan catalog and restores custom editing when leaving the plan', async () => {
    const user = userEvent.setup()
    const props = { protocol: 'anthropic_messages' as const, modelListUrl: 'https://example.com/catalog', onChange: vi.fn() }
    const { rerender } = render(<ModelListUrlPopover {...props} baseUrl="https://ark.cn-beijing.volces.com/api/plan/" />)
    await user.click(trigger())
    expect(trigger()).toHaveAttribute('data-custom', 'false')
    expect(input()).toHaveAttribute('readonly')
    expect(input()).toHaveValue('https://ark.cn-beijing.volcengineapi.com/?Action=ListArkAgentPlanModel&Version=2024-01-01')
    expect(screen.getByText('settings.model_list_volcengine_fixed')).toBeVisible()
    expect(screen.queryByText('settings.clear_model_list_url')).toBeNull()
    await user.type(input(), 'test')
    await user.tab()
    expect(props.onChange).not.toHaveBeenCalled()
    rerender(<ModelListUrlPopover {...props} baseUrl="https://ark.cn-beijing.volces.com/api/coding" />)
    expect(input()).not.toHaveAttribute('readonly')
    expect(input()).toHaveValue(props.modelListUrl)
    expect(trigger()).toHaveAttribute('data-custom', 'true')
    await user.click(clearButton())
    expect(props.onChange).toHaveBeenCalledWith({ modelListUrl: '' })
  })

  it('shows the current automatic rule and address when the protocol or Base URL changes', async () => {
    const user = userEvent.setup()
    const props = { baseUrl: 'https://open.bigmodel.cn/api/v1', modelListUrl: '', onChange: vi.fn() }
    const { rerender } = render(<ModelListUrlPopover {...props} protocol="openai_responses" />)
    await user.click(trigger())
    expect(input()).toHaveValue('')
    expect(clearButton()).toBeDisabled()
    expect(trigger()).toHaveAttribute('data-custom', 'false')
    const rule = screen.getByText('settings.model_list_url_rule_template')
    expect(rule).toHaveAttribute('data-tooltip', 'GLM · OpenAI Responses\n{origin}/api/paas/v4/models')
    expect(rule).toHaveAttribute('tabindex', '0')
    expect(screen.getByText('https://open.bigmodel.cn/api/paas/v4/models')).toBeVisible()

    rerender(<ModelListUrlPopover {...props} protocol="openai_chat_completions" />)
    expect(screen.getByText('settings.model_list_url_rule_default')).not.toHaveAttribute('data-tooltip')
    expect(screen.getByText('https://open.bigmodel.cn/api/v1/models')).toBeVisible()

    rerender(<ModelListUrlPopover {...props} protocol="anthropic_messages" baseUrl="https://api.deepseek.com/anthropic" />)
    expect(screen.getByText('settings.model_list_url_rule_template'))
      .toHaveAttribute('data-tooltip', 'DeepSeek · Anthropic Messages\n{origin}/models')
    expect(screen.getByText('https://api.deepseek.com/models')).toBeVisible()
    expect(props.onChange).not.toHaveBeenCalled()
  })

  it('reveals the Tencent template expression only while the automatic rule applies', async () => {
    const user = userEvent.setup()
    render(
      <ModelListUrlPopover
        baseUrl="https://tokenhub.tencentmaas.com/plan/v3"
        modelListUrl=""
        onChange={vi.fn()}
        protocol="openai_chat_completions"
      />
    )
    await user.click(trigger())
    const rule = () => screen.getByText('settings.model_list_url_rule_template')
    const hint = 'Tencent Token Plan (Guangzhou) · OpenAI Chat Completions\n{origin}/v1/models'
    expect(rule()).toHaveAttribute('data-tooltip', hint)
    expect(screen.getByText('https://tokenhub.tencentmaas.com/v1/models')).toBeVisible()
    await user.type(input(), 'https://example.com/models')
    expect(screen.getByText('settings.model_list_url_rule_custom')).not.toHaveAttribute('data-tooltip')
    await user.click(clearButton())
    expect(rule()).toHaveAttribute('data-tooltip', hint)
  })

  it('preserves an explicit URL equal to the template address when the Base URL changes or an edit is cancelled', async () => {
    const user = userEvent.setup()
    const props = {
      protocol: 'anthropic_messages' as const,
      modelListUrl: 'https://api.deepseek.com/models',
      onChange: vi.fn()
    }
    const { rerender } = render(<ModelListUrlPopover {...props} baseUrl="https://api.deepseek.com/anthropic" />)
    expect(trigger()).toHaveAttribute('data-custom', 'true')
    rerender(<ModelListUrlPopover {...props} baseUrl="https://example.com/anthropic" />)
    await user.click(trigger())
    expect(screen.getByText('settings.model_list_url_rule_custom')).toBeVisible()
    expect(screen.getByText(props.modelListUrl)).toBeVisible()
    await user.clear(input())
    expect(screen.getByText('https://example.com/v1/models')).toBeVisible()
    await user.keyboard('{Escape}')
    expect(props.onChange).not.toHaveBeenCalled()
    expect(trigger()).toHaveAttribute('data-custom', 'true')
    expect(trigger()).toHaveAttribute('data-tooltip', props.modelListUrl)
  })

  it('previews edits and clears both pending and committed overrides without saving discarded input', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn()
    function Editor() {
      const [url, setUrl] = useState('')
      return (
        <ModelListUrlPopover
          baseUrl="https://example.com/v1"
          protocol="openai_chat_completions"
          modelListUrl={url}
          onChange={({ modelListUrl }) => {
            onSave(modelListUrl)
            setUrl(modelListUrl)
          }}
        />
      )
    }
    render(<Editor />)
    await user.click(trigger())
    await user.type(input(), '/invalid')
    expect(trigger()).toHaveAttribute('data-custom', 'true')
    expect(screen.getByText('settings.model_list_url_rule_custom')).toBeVisible()
    expect(screen.getByText('settings.model_list_url_invalid')).toBeVisible()
    expect(screen.queryByText('https://example.com/v1/models')).toBeNull()
    await user.click(clearButton())
    expect(onSave).not.toHaveBeenCalled()
    expect(input()).toHaveValue('')
    expect(screen.getByText('settings.model_list_url_rule_default')).toBeVisible()
    expect(screen.getByText('https://example.com/v1/models')).toBeVisible()

    await user.type(input(), '{{base_url}/models{Enter}')
    expect(onSave).toHaveBeenCalledWith('{base_url}/models')
    expect(trigger()).toHaveAttribute('data-custom', 'true')
    expect(screen.getByText('https://example.com/v1/models')).toBeVisible()
    await user.type(input(), '/more')
    await user.click(clearButton())
    expect(onSave.mock.calls).toEqual([['{base_url}/models'], ['']])
    expect(trigger()).toHaveAttribute('data-custom', 'false')
    expect(input()).toHaveValue('')
    expect(clearButton()).toBeDisabled()
  })
})
