import { useState } from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import type { PlatformValue } from '@shared/platformValue'
import { PlatformTextField, PlatformValueEditor } from './PlatformValueEditor'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, values?: Record<string, string>) => values?.name ? `${key}:${values.name}` : key }) }))
afterEach(() => vi.unstubAllGlobals())

function setup() {
  const getResourcePlatform = vi.fn(async () => ({ platform: 'win32', arch: 'arm64' }))
  vi.stubGlobal('gale', { app: { getResourcePlatform } })
  return getResourcePlatform
}

it('keeps edits in the shared platform dialog until save and preserves other branches', async () => {
  setup()
  const saved = vi.fn()
  function Harness() {
    const [value, setValue] = useState<PlatformValue<string>>({ $platform: { darwin: '~/mac', win32: '~/win' } })
    return <PlatformTextField label="Path" value={value} onCommit={next => { setValue(next); saved(next) }} />
  }
  render(<Harness />)
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Path' })).toHaveValue('~/win'))
  expect(screen.getByRole('textbox', { name: 'Path' })).toBeDisabled()
  const platformButton = screen.getByRole('button', { name: 'platform_value.edit_field:Path' })
  expect(platformButton.parentElement).toBe(screen.getByRole('textbox', { name: 'Path' }).parentElement)
  expect(screen.getByText('Path', { selector: 'label' }).parentElement).toContainElement(screen.getByText('platform_value.effective'))
  expect(platformButton).toBeEnabled()
  await userEvent.click(screen.getByRole('button', { name: 'platform_value.edit_field:Path' }))
  const dialog = screen.getByRole('dialog')
  const mac = within(dialog).getByRole('textbox', { name: 'platform_value.darwin' })
  fireEvent.change(mac, { target: { value: '~/new-mac' } }); fireEvent.blur(mac)
  expect(saved).not.toHaveBeenCalled()
  await userEvent.click(within(dialog).getByRole('button', { name: 'common.cancel' }))
  expect(saved).not.toHaveBeenCalled()
  await waitFor(() => expect(platformButton).toHaveFocus())
  await userEvent.click(screen.getByRole('button', { name: 'platform_value.edit_field:Path' }))
  expect(screen.getByRole('textbox', { name: 'platform_value.darwin' })).toHaveValue('~/mac')
  await userEvent.clear(screen.getByRole('textbox', { name: 'platform_value.win32' }))
  await userEvent.type(screen.getByRole('textbox', { name: 'platform_value.win32' }), '~/new-win')
  await userEvent.click(screen.getByRole('button', { name: 'common.save' }))
  expect(saved).toHaveBeenCalledExactlyOnceWith({ $platform: { darwin: '~/mac', win32: '~/new-win' } })
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.getByRole('textbox', { name: 'Path' })).toHaveValue('~/new-win')
  await waitFor(() => expect(platformButton).toHaveFocus())
})

it('adds an exact architecture and edits an unconfigured platform without changing the original field', async () => {
  setup()
  const onCommit = vi.fn()
  render(<PlatformTextField label="Command" value={{ $platform: { 'darwin-x64': 'mac-tool' } }} onCommit={onCommit} />)
  await screen.findByText('platform_value.unconfigured')
  expect(screen.getByRole('textbox', { name: 'Command' })).toBeDisabled()
  await userEvent.click(screen.getByRole('button', { name: 'platform_value.edit_field:Command' }))
  await userEvent.click(screen.getByRole('button', { name: 'platform_value.add' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'platform_value.win32-arm64' }))
  const windows = screen.getByRole('textbox', { name: 'platform_value.win32-arm64' })
  await waitFor(() => expect(windows).toHaveFocus())
  await userEvent.keyboard('windows-tool.exe')
  await userEvent.click(screen.getByRole('button', { name: 'common.save' }))
  expect(onCommit).toHaveBeenCalledWith({ $platform: { 'darwin-x64': 'mac-tool', 'win32-arm64': 'windows-tool.exe' } })
})

it('places the caret after the copied multiline value when adding a platform', async () => {
  setup()
  const user = userEvent.setup()
  const onCommit = vi.fn()
  render(<PlatformTextField label="Headers" value={'X-First=one\nX-Last=two'} multiline onCommit={onCommit} />)
  await user.click(screen.getByRole('button', { name: 'platform_value.edit_field:Headers' }))
  await user.click(screen.getByRole('button', { name: 'platform_value.add' }))
  await user.click(screen.getByRole('menuitem', { name: 'platform_value.win32' }))
  const input = screen.getByRole('textbox', { name: 'platform_value.win32' }) as HTMLTextAreaElement
  await waitFor(() => expect(input).toHaveFocus())
  expect(input.selectionStart).toBe(input.value.length)
  expect(input.selectionEnd).toBe(input.value.length)
  await user.paste('-extra')
  await user.click(screen.getByRole('button', { name: 'common.save' }))
  expect(onCommit).toHaveBeenCalledWith({ $platform: { default: 'X-First=one\nX-Last=two', win32: 'X-First=one\nX-Last=two-extra' } })
})

it('retains the dialog and edited values on validation or persistence failure', async () => {
  setup()
  const save = vi.fn(async () => { throw new Error('Write failed') })
  render(<PlatformTextField label="Path" value="~/original" onCommit={save} validate={value => { if (!value.startsWith('~/')) throw new Error('Invalid path') }} />)
  await userEvent.click(screen.getByRole('button', { name: 'platform_value.edit_field:Path' }))
  const input = screen.getByRole('textbox', { name: 'platform_value.default' })
  await userEvent.clear(input)
  await userEvent.type(input, 'invalid')
  await userEvent.click(screen.getByRole('button', { name: 'common.save' }))
  expect(save).not.toHaveBeenCalled()
  expect(screen.getByRole('alert')).toHaveTextContent('Invalid path')
  await userEvent.clear(input)
  await userEvent.type(input, '~/edited')
  await userEvent.click(screen.getByRole('button', { name: 'common.save' }))
  expect(screen.getByRole('alert')).toHaveTextContent('Write failed')
  expect(input).toHaveValue('~/edited')
})

it('supports typed arrays through a caller-supplied field without flattening platform branches', async () => {
  setup()
  const onChange = vi.fn()
  render(<PlatformValueEditor label="Arguments" emptyValue={[] as string[]} value={{ $platform: { win32: ['a b', ''], darwin: ['--mac'] } }} onChange={onChange}
    renderField={({ label, value, onChange, actions, inputActions, disabled }) => <div><label>{label}<input disabled={disabled} value={JSON.stringify(value)} onChange={event => onChange(JSON.parse(event.target.value))} /></label>{actions}{inputActions}</div>} />)
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Arguments' })).toHaveValue('["a b",""]'))
  expect(screen.getByRole('textbox', { name: 'Arguments' })).toBeDisabled()
  fireEvent.change(screen.getByRole('textbox', { name: 'Arguments' }), { target: { value: '["--win","new value",""]' } })
  expect(onChange).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'platform_value.edit_field:Arguments' }))
  fireEvent.change(screen.getByRole('textbox', { name: 'platform_value.win32' }), { target: { value: '["--win","new value",""]' } })
  await userEvent.click(screen.getByRole('button', { name: 'common.save' }))
  expect(onChange).toHaveBeenCalledWith({ $platform: { win32: ['--win', 'new value', ''], darwin: ['--mac'] } })
})

it('prevents an open platform draft from overwriting an externally changed field', async () => {
  setup()
  const onCommit = vi.fn()
  const { rerender } = render(<PlatformTextField label="Path" value="~/original" onCommit={onCommit} />)
  await userEvent.click(screen.getByRole('button', { name: 'platform_value.edit_field:Path' }))
  await act(async () => rerender(<PlatformTextField label="Path" value="~/external" onCommit={onCommit} />))
  await userEvent.click(screen.getByRole('button', { name: 'common.save' }))
  expect(onCommit).not.toHaveBeenCalled()
  expect(screen.getByRole('alert')).toHaveTextContent('platform_value.changed')
})
