import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { normalizeUsageSettings } from '@shared/usageMeter'
import { UsageSettingsField } from './UsageSettingsField'
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
it.each([
  ['https://api.minimax.cn/v1', false],
  ['https://api.minimax.io/anthropic', true],
  ['https://api.deepseek.com', true]
] as const)('uses the same display switch for %s and honors the saved choice', (baseUrl, enabled) => {
  const onChange = vi.fn()
  render(<UsageSettingsField baseUrl={baseUrl} value={normalizeUsageSettings({ enabled }, baseUrl)} onChange={onChange} />)
  const checkbox = screen.getByRole('checkbox', { name: 'usage.show' })
  expect(checkbox).toBeEnabled()
  fireEvent.click(checkbox)
  expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ enabled: !enabled }))
})
it('disables and unchecks unsupported addresses while hiding extra settings', () => {
  render(<UsageSettingsField baseUrl="https://unsupported.test/v1" value={normalizeUsageSettings(undefined, 'https://api.deepseek.com')} onChange={vi.fn()} />)
  const checkbox = screen.getByRole('checkbox', { name: 'usage.show' })
  expect(checkbox).toBeDisabled()
  expect(checkbox).not.toBeChecked()
  expect(checkbox.closest('label')).toHaveAttribute('data-tooltip', 'usage.unsupported')
  expect(screen.queryByRole('button', { name: 'usage.settings' })).toBeNull()
})
it.each(['v1', 'anthropic'])('selects the GLM reading for shared %s addresses without changing the display switch', path => {
  const url = 'https://open.bigmodel.cn/api/' + path, onChange = vi.fn()
  render(<UsageSettingsField baseUrl={url} value={normalizeUsageSettings({ enabled: false }, url)} onChange={onChange} />)
  fireEvent.click(screen.getByRole('button', { name: 'usage.settings' }))
  expect(screen.getByRole('radio', { name: 'usage.account_balance' })).toBeChecked()
  expect(screen.queryByRole('textbox')).toBeNull()
  fireEvent.click(screen.getByRole('radio', { name: 'Coding Plan' }))
  expect(onChange).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'common.save' }))
  expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ enabled: false, glmQuery: 'plan' }))
})
it('keeps Volcengine credentials isolated, masks the secret on blur and saves the balance choice', () => {
  const onChange = vi.fn(), baseUrl = 'https://ark.cn-beijing.volces.com/api/plan'
  const value = normalizeUsageSettings({ enabled: false, bailianAccessKeyId: 'other', tencentSecretKey: 'other' }, baseUrl)
  render(<UsageSettingsField baseUrl={baseUrl} value={value} onChange={onChange} />)
  fireEvent.click(screen.getByRole('button', { name: 'usage.settings' }))
  expect(screen.getByText('usage.volcengine_help')).toBeVisible()
  const id = screen.getByLabelText('AccessKeyID'), secret = screen.getByLabelText('SecretAccessKey')
  expect(id).toHaveValue('')
  expect(secret).toHaveValue('')
  fireEvent.change(id, { target: { value: 'fixture-id' } })
  fireEvent.focus(secret)
  expect(secret).toHaveAttribute('type', 'text')
  fireEvent.change(secret, { target: { value: 'fixture-secret' } })
  fireEvent.blur(secret)
  expect(secret).toHaveAttribute('type', 'password')
  fireEvent.click(screen.getByRole('checkbox', { name: 'usage.show_balance' }))
  expect(onChange).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'common.save' }))
  expect(onChange).toHaveBeenCalledWith({ ...value, volcengineAccessKeyId: 'fixture-id', volcengineSecretAccessKey: 'fixture-secret', volcengineShowBalance: false })
})
it('allows credentials to be edited while off and only commits on save', async () => {
  const onChange = vi.fn(), url = 'https://tokenhub.tencentmaas.com/v1'
  render(<UsageSettingsField baseUrl={url} value={normalizeUsageSettings({ enabled: false }, url)} onChange={onChange} />)
  fireEvent.click(screen.getByRole('button', { name: 'usage.settings' }))
  expect(screen.getByRole('checkbox', { name: 'usage.show_balance' })).toBeChecked()
  fireEvent.change(screen.getByLabelText('SecretId'), { target: { value: 'fixture' } })
  fireEvent.click(screen.getByRole('checkbox', { name: 'usage.show_balance' }))
  fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }))
  expect(onChange).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'usage.settings' }))
  expect(screen.getByLabelText('SecretId')).toHaveValue('')
  expect(screen.getByRole('checkbox', { name: 'usage.show_balance' })).toBeChecked()
  fireEvent.click(screen.getByRole('checkbox', { name: 'usage.show_balance' }))
  fireEvent.change(screen.getByLabelText('SecretKey'), { target: { value: 'secret-fixture' } })
  fireEvent.click(screen.getByRole('button', { name: 'common.save' }))
  await waitFor(() => expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ enabled: false, tencentSecretKey: 'secret-fixture', tencentShowBalance: false })))
})
it.each([
  'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
  'https://token-plan.maas.qianwenaiapi.com/apps/anthropic',
  'https://maas.qianwenaiapi.com/compatible-mode/v1'
])('shows only RAM credentials for %s and reveals secrets only during input focus', url => {
  render(<UsageSettingsField baseUrl={url} value={normalizeUsageSettings(undefined, url)} onChange={vi.fn()} />)
  expect(screen.getByRole('checkbox')).toBeChecked()
  fireEvent.click(screen.getByRole('button', { name: 'usage.settings' }))
  expect(screen.queryByLabelText('SecretId')).toBeNull()
  const secret = screen.getByLabelText('AccessKey Secret')
  expect(secret).toHaveAttribute('type', 'password')
  fireEvent.mouseEnter(secret)
  expect(secret).toHaveAttribute('type', 'password')
  fireEvent.focus(secret)
  fireEvent.mouseLeave(secret)
  expect(secret).toHaveAttribute('type', 'text')
  fireEvent.mouseEnter(secret)
  fireEvent.blur(secret)
  expect(secret).toHaveAttribute('type', 'password')
})
it('defaults balance off, discards cancelled edits and saves it with the provider credentials', () => {
  const url = 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1', onChange = vi.fn()
  render(<UsageSettingsField baseUrl={url} value={normalizeUsageSettings({ enabled: false }, url)} onChange={onChange} />)
  fireEvent.click(screen.getByRole('button', { name: 'usage.settings' }))
  const balance = screen.getByRole('checkbox', { name: 'usage.show_balance' })
  expect(balance).not.toBeChecked()
  fireEvent.click(balance)
  fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }))
  expect(onChange).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'usage.settings' }))
  expect(screen.getByRole('checkbox', { name: 'usage.show_balance' })).not.toBeChecked()
  fireEvent.click(screen.getByRole('checkbox', { name: 'usage.show_balance' }))
  fireEvent.click(screen.getByRole('button', { name: 'common.save' }))
  expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ enabled: false, bailianShowBalance: true }))
})
