import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ResourceDirectoryUpdate } from '@shared/resourceIdentity'
import { ResourceIdentityFields, ResourceNameEditor } from './ResourceIdentityFields'
import { notice } from './notice'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./notice', () => ({ notice: { error: vi.fn() } }))
afterEach(() => vi.clearAllMocks())

describe('inline directory names', () => {
  it.each([false, true])('handles an external name update while editing (local draft: %s)', async changed => {
    const onCommit = vi.fn()
    const view = render(<ResourceNameEditor value="Library" onCommit={onCommit} />)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'common.edit' }))
    const input = screen.getByRole('textbox', { name: 'resource.name' })
    if (changed) { await user.clear(input); await user.type(input, 'My draft') }
    view.rerender(<ResourceNameEditor value="Refreshed name" onCommit={onCommit} />)
    expect(input).toHaveValue(changed ? 'My draft' : 'Refreshed name')
    await user.tab()
    if (changed) {
      expect(input).toBeInTheDocument()
      expect(onCommit).toHaveBeenCalledExactlyOnceWith('My draft')
    } else {
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
      expect(screen.getByText('Refreshed name')).toBeVisible()
      expect(onCommit).not.toHaveBeenCalled()
    }
  })
})

describe('resource identity acknowledgements', () => {
  it.each(['name', 'id'] as const)('normalizes %s on commit and keeps the value through a queued acknowledgement', async field => {
    const onCommit = vi.fn()
    const value = { id: 'library', name: 'Library' }
    const view = render(<ResourceIdentityFields value={value} onCommit={onCommit} />)
    const user = userEvent.setup()
    const input = screen.getByRole('textbox', { name: `resource.${field}` })
    await user.clear(input); await user.type(input, ' Updated {Enter}')
    await waitFor(() => expect(input).not.toHaveAttribute('readonly'))
    expect(onCommit).toHaveBeenCalledExactlyOnceWith({ ...value, [field]: 'Updated' })
    expect(input).toHaveValue('Updated')
    view.rerender(<ResourceIdentityFields value={{ ...value, [field]: 'Updated' }} onCommit={onCommit} />)
    expect(input).toHaveValue('Updated')
    await user.click(input); await user.keyboard('{Enter}')
    expect(onCommit).toHaveBeenCalledTimes(1)
  })

  it.each(['name', 'id'] as const)('normalizes an unchanged %s without sending another write', async field => {
    const onCommit = vi.fn()
    const value = { id: 'library', name: 'Library' }
    render(<ResourceIdentityFields value={value} onCommit={onCommit} />)
    const input = screen.getByRole('textbox', { name: `resource.${field}` })
    const user = userEvent.setup()
    await user.clear(input); await user.type(input, ` ${value[field]} {Enter}`)
    expect(input).toHaveValue(value[field])
    expect(onCommit).not.toHaveBeenCalled()
  })

  it('preserves a failed name while the ID saves and retries against the acknowledged ID', async () => {
    const value = { id: 'library', name: 'Library' }
    const onCommit = vi.fn<(update: ResourceDirectoryUpdate) => Promise<void>>()
      .mockRejectedValueOnce(new Error('Write failed')).mockResolvedValue(undefined)
    const view = render(<ResourceIdentityFields value={value} onCommit={onCommit} />)
    const user = userEvent.setup()
    const name = screen.getByRole('textbox', { name: 'resource.name' })
    await user.clear(name); await user.type(name, ' Updated {Enter}')
    await waitFor(() => expect(notice.error).toHaveBeenCalled())
    expect(name).toHaveValue('Updated')
    const id = screen.getByRole('textbox', { name: 'resource.id' })
    await user.clear(id); await user.type(id, ' renamed {Enter}')
    await act(async () => {})
    expect(onCommit).toHaveBeenLastCalledWith({ id: 'renamed', name: 'Library' })
    view.rerender(<ResourceIdentityFields value={{ ...value, id: 'renamed' }} onCommit={onCommit} />)
    expect(name).toHaveValue('Updated')
    expect(id).toHaveValue('renamed')
    await user.click(name); await user.keyboard('{Enter}')
    await act(async () => {})
    expect(onCommit).toHaveBeenLastCalledWith({ id: 'renamed', name: 'Updated' })
    view.rerender(<ResourceIdentityFields value={{ id: 'renamed', name: 'Updated' }} onCommit={onCommit} />)
    expect(name).toHaveValue('Updated')
  })
})
