import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ProviderIconField } from './ProviderIconField'
import { modelTemplates } from '@shared/modelTemplates'
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
describe('provider appearance', () => {
  it('resets all selection fields to the template artwork', () => {
    const template = modelTemplates.find(item => item.name === 'DeepSeek')!, onChange = vi.fn()
    render(<ProviderIconField value={{ iconEmoji: '🍍' }} baseUrl={template.baseUrl} onChange={onChange} />)
    expect(screen.getByText('🍍')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'settings.provider_icon_remove' }))
    expect(onChange).toHaveBeenCalledWith({ iconData: template.iconData, iconImageEdit: undefined, iconSvgTransform: undefined, iconEmoji: undefined, icon: undefined, iconColor: undefined })
  })
  it('opens the shared three-page picker', () => {
    render(<ProviderIconField value={{}} onChange={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'settings.provider_icon_edit' }))
    expect(screen.getAllByRole('radio')).toHaveLength(3)
  })
  it('restores the selected local server icon even when another server uses the same port', () => {
    const template = modelTemplates.find(item => item.name === 'Strata')!, onChange = vi.fn()
    render(<ProviderIconField value={{ name: 'Strata', iconEmoji: '🍍' }} baseUrl={template.baseUrl} onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: 'settings.provider_icon_remove' }))
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ iconData: template.iconData }))
  })
})
