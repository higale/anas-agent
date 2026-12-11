import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { McpHeadersField } from './McpHeadersField'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

function Field({ initial = '', disabled = false }: { initial?: string; disabled?: boolean }) {
  const [value, setValue] = useState(initial)
  return <McpHeadersField value={value} onCommit={setValue} onAutosizeInput={vi.fn()} disabled={disabled} />
}

describe('MCP header insertion', () => {
  it('appends templates to current uncommitted text and disables names already present regardless of case', async () => {
    const user = userEvent.setup()
    render(<Field />)
    const input = screen.getByRole('textbox')
    const original = 'authorization=Basic token==\nX-Custom=a=b\n'
    await user.click(input)
    await user.paste(original)
    await user.click(screen.getByRole('button', { name: 'settings.mcp_add_header' }))
    const menu = screen.getByRole('menu')
    expect(within(menu).getByRole('menuitem', { name: 'Authorization' })).toHaveAttribute('aria-disabled', 'true')
    await user.click(within(menu).getByRole('menuitem', { name: 'X-API-Key' }))
    expect(input).toHaveValue(`${original}X-API-Key=`)
    await waitFor(() => expect(input).toHaveFocus())
    expect((input as HTMLTextAreaElement).selectionStart).toBe(`${original}X-API-Key=`.length)
    await user.paste('new-token')
    expect(input).toHaveValue(`${original}X-API-Key=new-token`)
    await user.click(screen.getByRole('button', { name: 'settings.mcp_add_header' }))
    expect(screen.getByRole('menuitem', { name: 'X-API-Key' })).toHaveAttribute('aria-disabled', 'true')
  })

  it('adds the authorization prefix without inserting the placeholder credential', async () => {
    const user = userEvent.setup()
    render(<Field />)
    expect(screen.getByRole('textbox')).toHaveValue('')
    expect(screen.getByRole('textbox')).toHaveAttribute('placeholder', 'Authorization=Bearer xxx')
    await user.click(screen.getByRole('button', { name: 'settings.mcp_add_header' }))
    await user.click(screen.getByRole('menuitem', { name: 'Authorization' }))
    expect(screen.getByRole('textbox')).toHaveValue('Authorization=Bearer ')
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveFocus())
    await user.paste('test-token')
    expect(screen.getByRole('textbox')).toHaveValue('Authorization=Bearer test-token')
  })

  it.each(['X-Key=a\nx-key=b', 'unfinished header'])('preserves invalid text and blocks inserting into %j', async initial => {
    const user = userEvent.setup()
    render(<Field initial={initial} />)
    await user.click(screen.getByRole('button', { name: 'settings.mcp_add_header' }))
    expect(screen.getByRole('alert')).toHaveTextContent('settings.mcp_headers_invalid')
    const item = screen.getByRole('menuitem', { name: 'X-API-Key' })
    expect(item).toHaveAttribute('aria-disabled', 'true')
    await user.click(item)
    expect(screen.getByRole('textbox')).toHaveValue(initial)
  })

  it('disables both input and template insertion for a disabled field', () => {
    render(<Field disabled />)
    expect(screen.getByRole('textbox')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'settings.mcp_add_header' })).toBeDisabled()
  })
})
