import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ProviderIconField } from './ProviderIconField'
import { modelTemplates } from '@shared/modelTemplates'
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

const resetButton = () => screen.queryByRole('button', { name: 'settings.provider_icon_remove' })

describe('provider appearance', () => {
  it('hides reset for the original artwork, including named servers sharing a local port', () => {
    const onChange = vi.fn()
    const view = render(<ProviderIconField value={{}} onChange={onChange} />)
    for (const template of modelTemplates) {
      view.rerender(<ProviderIconField value={template} baseUrl={template.baseUrl} onChange={onChange} />)
      expect(resetButton(), template.templateId).not.toBeInTheDocument()
    }
    expect(onChange).not.toHaveBeenCalled()
  })

  it('keeps the same default icon when the host case, default port or fragment changes', async () => {
    const user = userEvent.setup()
    const template = modelTemplates.find(item => item.templateId === 'china/deepseek/anthropic')!
    const props = { baseUrl: 'https://API.DEEPSEEK.COM:443/anthropic///#settings', onChange: vi.fn() }
    const view = render(<ProviderIconField {...props} value={template} />)
    expect(resetButton()).not.toBeInTheDocument()
    view.rerender(<ProviderIconField {...props} value={{ iconEmoji: '🍍' }} />)
    await user.click(screen.getByRole('button', { name: 'settings.provider_icon_remove' }))
    expect(props.onChange).toHaveBeenCalledWith(expect.objectContaining({ iconData: template.iconData }))
  })

  it('can reset an edited SVG even when its source data has not changed', async () => {
    const user = userEvent.setup()
    const template = modelTemplates.find(item => item.name === 'DeepSeek')!, onChange = vi.fn()
    const iconSvgTransform = { crop: { x: 0, y: 8, width: 80, height: 80 }, rotation: 90 }
    const view = render(<ProviderIconField value={{ ...template, iconSvgTransform }} baseUrl={template.baseUrl} onChange={onChange} />)
    await user.click(screen.getByRole('button', { name: 'settings.provider_icon_remove' }))
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ iconData: template.iconData, iconSvgTransform: undefined }))
    view.rerender(<ProviderIconField value={onChange.mock.calls[0][0]} baseUrl={template.baseUrl} onChange={onChange} />)
    expect(resetButton()).not.toBeInTheDocument()
  })

  it('hides reset for an empty custom endpoint and clears custom artwork there', async () => {
    const user = userEvent.setup()
    const props = { baseUrl: 'https://example.com/v1', onChange: vi.fn() }
    const view = render(<ProviderIconField {...props} value={{}} />)
    expect(resetButton()).not.toBeInTheDocument()
    view.rerender(<ProviderIconField {...props} value={{ icon: 'heart', iconColor: 'blue' }} />)
    await user.click(screen.getByRole('button', { name: 'settings.provider_icon_remove' }))
    expect(props.onChange).toHaveBeenCalledWith(expect.objectContaining({ iconData: '', icon: undefined, iconColor: undefined }))
  })

  it('updates the reset target when the provider endpoint changes', async () => {
    const user = userEvent.setup()
    const [old, next] = ['DeepSeek', 'GLM'].map(name => modelTemplates.find(item => item.name === name)!)
    const props = { value: old, onChange: vi.fn() }
    const view = render(<ProviderIconField {...props} baseUrl={old.baseUrl} />)
    expect(resetButton()).not.toBeInTheDocument()
    view.rerender(<ProviderIconField {...props} baseUrl={next.baseUrl} />)
    await user.click(screen.getByRole('button', { name: 'settings.provider_icon_remove' }))
    expect(props.onChange).toHaveBeenCalledWith(expect.objectContaining({ iconData: next.iconData }))
  })

  it('resets all selection fields to the template artwork', async () => {
    const user = userEvent.setup()
    const template = modelTemplates.find(item => item.name === 'DeepSeek')!, onChange = vi.fn()
    render(<ProviderIconField value={{ iconEmoji: '🍍' }} baseUrl={template.baseUrl} onChange={onChange} />)
    expect(screen.getByText('🍍')).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'settings.provider_icon_remove' }))
    expect(onChange).toHaveBeenCalledWith({ iconData: template.iconData, iconImageEdit: undefined, iconSvgTransform: undefined, iconEmoji: undefined, icon: undefined, iconColor: undefined })
  })
  it('opens the shared three-page picker', async () => {
    const user = userEvent.setup()
    render(<ProviderIconField value={{}} onChange={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: 'settings.provider_icon_edit' }))
    expect(screen.getAllByRole('radio')).toHaveLength(3)
  })
  it('restores the selected local server icon even when another server uses the same port', async () => {
    const user = userEvent.setup()
    const template = modelTemplates.find(item => item.name === 'Strata')!, onChange = vi.fn()
    render(<ProviderIconField value={{ name: 'Strata', iconEmoji: '🍍' }} baseUrl={template.baseUrl} onChange={onChange} />)
    await user.click(screen.getByRole('button', { name: 'settings.provider_icon_remove' }))
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ iconData: template.iconData }))
  })
})
