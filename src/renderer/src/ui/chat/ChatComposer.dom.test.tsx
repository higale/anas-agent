import { createRef, useState, type ComponentProps } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { TFunction } from 'i18next'
import { useComposerSuggestions } from './useComposerSuggestions'
import { ActivityPreferences } from '../agent/ActivityPreferences'
import { ChatComposer } from './ChatComposer'
import { useComposerKeyDown } from './useComposerKeyDown'
import { defaultModelConfig, resolveProviderModelConfig } from '@shared/modelConfig'
import type { AppConfigSnapshot, ModelProviderConfig } from '@shared/types'

vi.mock('react-i18next', () => ({ useTranslation: () => ({
  t: (key: string) => key,
  i18n: { language: 'en', resolvedLanguage: 'en' }
}) }))

function composerProps(): ComponentProps<typeof ChatComposer> {
  return {
    attachments: [], config: undefined,
    contextCompressionBusy: false, contextCompressionDisabled: true,
    generationBusy: false, locked: false, dragActive: false,
    accessMode: 'smart_approval', formRef: createRef(), inputRef: createRef(),
    input: 'draft', assistantName: 'Anas', projects: [], queuedMessages: [],
    submissionBusy: false, selectedProjectId: 'project',
    projectSelectionDisabled: false, showProjectPicker: false, showSuggestions: false,
    suggestions: [], todos: [],
    onApplySuggestion: vi.fn(), onAttachFiles: vi.fn(), onAutosizeInput: vi.fn(),
    onCancelGeneration: vi.fn(), onChangeAccessMode: vi.fn(), onChangeInput: vi.fn(),
    onChangeSpeechReplyEnabled: vi.fn(), onCompressContext: vi.fn(),
    onDragEnter: vi.fn(), onDragLeave: vi.fn(), onDragOver: vi.fn(), onDrop: vi.fn(),
    onKeyDown: vi.fn(), onCreateProject: vi.fn(),
    onOpenModelSettings: vi.fn(), onOpenSubagent: vi.fn(), onRemoveAttachment: vi.fn(), onConvertAttachmentToPath: vi.fn(),
    onRemoveQueuedMessage: vi.fn(), onRetryQueuedMessage: vi.fn(),
    onToggleAttachmentContextPolicy: vi.fn(), onRemoveSuggestion: vi.fn(),
    onSelectProject: vi.fn(), onSelectMainModel: vi.fn(),
    onSelectModelParameterPreset: vi.fn(), onSetDefaultModel: vi.fn(),
    onSteerQueuedMessage: vi.fn(), onSubmit: vi.fn(), onToggleSuggestionPinned: vi.fn()
  }
}

describe('session turn statistics', () => {
  it('shows a first-turn status or dimmed previous readings and closes pinned details until replacement', () => {
    const props = composerProps()
    const stats = { runId: 'first', modelCalls: 1, modelMs: 910, toolCalls: 0, toolMs: 0, usageCalls: 1,
      usage: { inputTokens: 123, outputTokens: 10, totalTokens: 133 } }
    const { rerender } = render(<ChatComposer {...props} />)
    expect(screen.queryByText('chat.turn_pending')).toBeNull()
    rerender(<ChatComposer {...props} turnStatsPending />)
    expect(screen.getByText('chat.turn_pending')).toBeVisible()
    expect(screen.queryByRole('button', { name: /chat.turn_/ })).toBeNull()
    rerender(<ChatComposer {...props} turnStats={stats} />)
    expect(screen.queryByText('chat.turn_pending')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /chat.turn_usage/ }))
    expect(screen.getByRole('dialog')).toBeVisible()
    rerender(<ChatComposer {...props} turnStats={stats} turnStatsPending />)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByText('133 tok')).toBeVisible()
    expect(screen.queryByText('chat.turn_pending')).toBeNull()
    const next = { ...stats, runId: 'second', usage: { inputTokens: 45, outputTokens: 10, totalTokens: 55 } }
    rerender(<ChatComposer {...props} turnStats={next} />)
    expect(screen.queryByText('133 tok')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /chat.turn_usage/ }))
    expect(screen.getByRole('dialog')).toHaveTextContent('55 tok')
  })

  it('keeps a pinned statistic unobstructed while hovering its neighbor', () => {
    vi.useFakeTimers()
    try {
      const stats = { runId: 'r', modelCalls: 1, modelMs: 910, toolCalls: 0, toolMs: 0, usageCalls: 1,
        usage: { inputTokens: 123, outputTokens: 10, totalTokens: 133 } }
      render(<ChatComposer {...composerProps()} turnStats={stats} />)
      const performance = screen.getByRole('button', { name: /chat.turn_performance/ })
      const usage = screen.getByRole('button', { name: /chat.turn_usage/ })
      for (const [pin, other] of [[performance, usage], [usage, performance]]) {
        fireEvent.click(pin)
        fireEvent.pointerOver(other, { pointerType: 'mouse' })
        act(() => vi.advanceTimersByTime(600))
        expect(screen.getByRole('dialog')).toBeVisible()
        expect(screen.queryByRole('tooltip')).toBeNull()
        fireEvent.click(pin)
      }
    } finally { vi.useRealTimers() }
  })

  it('hides both task counters and pinned details with model rounds while keeping the context ring', () => {
    const props = composerProps()
    const stats = { runId: 'r', modelCalls: 1, modelMs: 910, toolCalls: 0, toolMs: 0, usageCalls: 1,
      usage: { inputTokens: 123, outputTokens: 10, totalTokens: 133 } }
    const budget = { maxContextTokens: 10000, maxOutputTokens: 1000, inputCapacityTokens: 9000,
      compressionEnabled: true, compressionThreshold: 0.8, compressionThresholdTokens: 7200 }
    const content = (showModelRounds: boolean) =>
      <ActivityPreferences value={{ runningProcessDisplay: 'expanded', showModelRounds }}>
        <ChatComposer {...props} turnStats={stats} contextBudget={budget} />
      </ActivityPreferences>
    const { rerender } = render(content(true))
    fireEvent.click(screen.getByRole('button', { name: /chat.turn_usage/ }))
    expect(screen.getByRole('dialog')).toBeVisible()
    rerender(content(false))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('button', { name: /chat.turn_(usage|performance)/ })).toBeNull()
    expect(screen.getByRole('button', { name: /chat.context_window_title/ })).toBeVisible()
    rerender(content(true))
    expect(screen.getByRole('button', { name: /chat.turn_usage/ })).toHaveTextContent('133 tok')
    expect(screen.getByRole('button', { name: /chat.turn_performance/ })).toBeVisible()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('shows committed totals and opens precise performance and token details without submitting', async () => {
    const props = composerProps()
    const stats = { runId: 'r', modelCalls: 2, modelMs: 9800, toolCalls: 6, toolMs: 11600, usageCalls: 2,
      averageFirstTokenMs: 400, tokensPerSecond: 246,
      usage: { inputTokens: 113676, outputTokens: 1883, totalTokens: 115559,
        inputTokenDetails: { cacheReadTokens: 86912, cacheCreationTokens: 0 }, outputTokenDetails: { reasoningTokens: 600 } } }
    const { rerender } = render(<ChatComposer {...props} turnStats={stats} />)
    const performance = screen.getByRole('button', { name: /chat.turn_performance/ })
    expect(performance).toHaveTextContent('0.4 s · 246 tok/s')
    fireEvent.click(performance)
    expect(await screen.findByRole('dialog')).toHaveTextContent('9.8 s')
    fireEvent.click(performance)
    const usage = screen.getByRole('button', { name: /chat.turn_usage/ })
    expect(usage).toHaveTextContent('116K tok')
    fireEvent.click(usage)
    const card = await screen.findByRole('dialog')
    expect(card).toHaveTextContent('115,559 tok')
    expect(card).toHaveTextContent('76.5%')
    expect(card).toHaveTextContent('86,912')
    expect(card).not.toHaveTextContent('chat.context_cache_creation')
    expect(card).toHaveTextContent('1,883')
    expect(card).toHaveTextContent('600')
    expect(props.onSubmit).not.toHaveBeenCalled()
    rerender(<ChatComposer {...props} turnStats={{ ...stats, usageCalls: 1 }} />)
    expect(usage).toHaveTextContent('≥115,559 tok')
    expect(card).toHaveTextContent('chat.turn_partial')
    expect(card).not.toHaveTextContent('76.5%')
    rerender(<ChatComposer {...props} generationBusy />)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('button', { name: /chat.turn_(usage|performance)/ })).toBeNull()
    expect(screen.queryByText(/115,559/)).toBeNull()
  })
})

describe('composer draft locking', () => {
  it('sends the typed draft on Enter until keyboard focus enters the suggestions', async () => {
    const user = userEvent.setup()
    const send = vi.fn()
    const dismiss = vi.fn()
    const props = composerProps()
    function Harness() {
      const [input, setInput] = useState('duck')
      const onKeyDown = useComposerKeyDown({ showComposerSuggestions: true,
        dismissComposerSuggestions: dismiss, handleInputChange: setInput,
        sendCurrentMessage: () => { send(input) } })
      return <ChatComposer {...props} input={input} onChangeInput={setInput} onKeyDown={onKeyDown}
        showSuggestions suggestions={[{ id: 'history:duckduckgo', kind: 'history', text: 'duckduckgo' }]}
        onApplySuggestion={(suggestion) => setInput(suggestion.text)} />
    }
    render(<Harness />)
    const input = screen.getByRole('textbox')
    await user.click(input)
    await user.keyboard('{Enter}')
    expect(send).toHaveBeenCalledExactlyOnceWith('duck')
    expect(input).toHaveValue('duck')
    await user.tab()
    expect(input).toHaveValue('duck')
    await user.click(input)
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(send).toHaveBeenCalledTimes(1)
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(input).toHaveValue('duck\n')
    expect(send).toHaveBeenCalledTimes(1)
    await user.keyboard('{Escape}')
    expect(dismiss).toHaveBeenCalledOnce()
    await user.click(screen.getByRole('option', { name: 'duckduckgo' }))
    expect(input).toHaveValue('duckduckgo')
    expect(send).toHaveBeenCalledTimes(1)
  })

  it.each(['regular', 'manual'])('requires a new keyboard selection when a %s shortcut changes source', async mode => {
    const props = composerProps()
    const user = userEvent.setup()
    const prefix = mode === 'manual' ? '/!' : '/'
    const input = `${prefix}rev`
    const command = `${prefix}review`
    const select = vi.fn()
    function Harness({ source }: { source?: string }) {
      const skill = {
        id: source ?? '', rootId: 'root', name: 'review', description: 'Review skill', relativePath: 'review',
        dirPath: '/review', linked: false, source: 'user' as const, rootName: source ?? '',
        ...(mode === 'manual' ? { enabled: false, manualShortcut: command } : { enabled: true, shortcut: command })
      }
      const suggestions = useComposerSuggestions({
        input, setInput: select, skills: source ? { roots: [], skills: [skill] } : undefined,
        skillShortcutsEnabled: true, inputHistory: { items: [], maxHistory: 50 }, t: ((key: string) => key) as TFunction
      })
      return <ChatComposer {...props} input={input} suggestions={suggestions.composerSuggestions}
        showSuggestions={suggestions.showComposerSuggestions} onApplySuggestion={suggestions.applyComposerSuggestion} />
    }
    const view = render(<Harness source="first" />)
    await user.click(screen.getByRole('textbox'))
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('option')).toHaveAttribute('aria-selected', 'true')
    view.rerender(<Harness />)
    view.rerender(<Harness source="second" />)
    expect(screen.getByRole('option')).toHaveAttribute('aria-selected', 'false')
    await user.keyboard('{Enter>3/}')
    expect(select).not.toHaveBeenCalled()
    expect(props.onKeyDown).not.toHaveBeenCalled()
    await user.keyboard('{ArrowDown}{Enter}')
    expect(select).toHaveBeenCalledExactlyOnceWith(`${command} `, { id: 'second' })
  })

  it('selects suggestions with arrows while retaining native text focus', async () => {
    const user = userEvent.setup()
    const props = composerProps()
    const send = vi.fn()
    const dismiss = vi.fn()
    function Harness() {
      const [input, setInput] = useState('duck')
      const onKeyDown = useComposerKeyDown({ showComposerSuggestions: true,
        dismissComposerSuggestions: dismiss, handleInputChange: setInput,
        sendCurrentMessage: () => { send(input) } })
      return <ChatComposer {...props} input={input} onChangeInput={setInput} onKeyDown={onKeyDown}
        showSuggestions suggestions={['duck one', 'duck two', 'duck three'].map((text) => ({
          id: text, kind: 'history', text
        }))} onApplySuggestion={(suggestion) => setInput(suggestion.text)} />
    }
    render(<Harness />)
    const input = screen.getByRole('textbox')
    const first = screen.getByRole('option', { name: 'duck one' })
    const second = screen.getByRole('option', { name: 'duck two' })
    const last = screen.getByRole('option', { name: 'duck three' })
    await user.click(input)
    await user.keyboard('{ArrowDown}')
    expect(first).toHaveAttribute('aria-selected', 'true')
    expect(input).toHaveFocus()
    expect(input).toHaveAttribute('aria-activedescendant', first.id)
    expect(input).toHaveValue('duck')
    await user.keyboard('{ArrowDown}')
    expect(second).toHaveAttribute('aria-selected', 'true')
    expect(input).toHaveFocus()
    expect(input).toHaveAttribute('aria-activedescendant', second.id)
    await user.keyboard('{ArrowUp}')
    expect(first).toHaveAttribute('aria-selected', 'true')
    expect(input).toHaveFocus()
    expect(input).toHaveAttribute('aria-activedescendant', first.id)
    await user.keyboard('{ArrowUp}')
    expect(last).toHaveAttribute('aria-selected', 'true')
    expect(input).toHaveFocus()
    expect(input).toHaveAttribute('aria-activedescendant', last.id)
    await user.keyboard('{ArrowDown}')
    expect(first).toHaveAttribute('aria-selected', 'true')
    expect(input).toHaveFocus()
    expect(input).toHaveAttribute('aria-activedescendant', first.id)
    await user.keyboard('{Escape}')
    expect(input).toHaveFocus()
    expect(dismiss).not.toHaveBeenCalled()
    await user.keyboard('{ArrowUp}')
    expect(last).toHaveAttribute('aria-selected', 'true')
    expect(input).toHaveFocus()
    expect(input).toHaveAttribute('aria-activedescendant', last.id)
    await user.click(input)
    expect(input).toHaveFocus()
    await user.keyboard('x')
    expect(input).toHaveValue('duckx')
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}')
    expect(input).toHaveValue('duck two')
    expect(input).toHaveFocus()
    expect(send).not.toHaveBeenCalled()
    await user.keyboard('{Enter}')
    expect(send).toHaveBeenCalledExactlyOnceWith('duck two')
  })

  it.each([
    ['letters', 'xy', 'duckxy'],
    ['space', ' ', 'duck '],
    ['uppercase', '{Shift>}A{/Shift}', 'duckA'],
    ['backspace', '{Backspace}', 'duc'],
    ['caret movement', '{ArrowLeft}x', 'ducxk'],
    ['select all', '{Control>}a{/Control}x', 'x'],
    ['newline', '{Shift>}{Enter}{/Shift}x', 'duck\nx']
  ])('resumes native editing for %s without applying or sending a suggestion', async (_name, keys, expected) => {
    const user = userEvent.setup()
    const props = composerProps()
    const send = vi.fn()
    function Harness() {
      const [input, setInput] = useState('duck')
      const onKeyDown = useComposerKeyDown({ showComposerSuggestions: true,
        dismissComposerSuggestions: vi.fn(), handleInputChange: setInput, sendCurrentMessage: send })
      return <ChatComposer {...props} input={input} onChangeInput={setInput} onKeyDown={onKeyDown}
        showSuggestions suggestions={[{ id: 'one', kind: 'history', text: 'duck one' }]} />
    }
    render(<Harness />)
    const input = screen.getByRole('textbox')
    await user.click(input)
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('option')).toHaveAttribute('aria-selected', 'true')
    await user.keyboard(keys)
    expect(input).toHaveValue(expected)
    expect(input).toHaveFocus()
    expect(input).not.toHaveAttribute('aria-activedescendant')
    expect(screen.getByRole('option')).toHaveAttribute('aria-selected', 'false')
    expect(props.onApplySuggestion).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it('preserves the caret and selection when pasting or starting IME composition from suggestion selection', async () => {
    const user = userEvent.setup()
    const props = composerProps()
    const send = vi.fn()
    function Harness() {
      const [input, setInput] = useState('duck')
      const onKeyDown = useComposerKeyDown({ showComposerSuggestions: true,
        dismissComposerSuggestions: vi.fn(), handleInputChange: setInput, sendCurrentMessage: send })
      return <ChatComposer {...props} input={input} onChangeInput={setInput} onKeyDown={onKeyDown}
        showSuggestions suggestions={[{ id: 'one', kind: 'history', text: 'duck one' }]} />
    }
    render(<Harness />)
    const input = screen.getByRole<HTMLTextAreaElement>('textbox')
    await user.click(input)
    input.setSelectionRange(1, 3)
    await user.keyboard('{ArrowDown}')
    expect(input.selectionStart).toBe(1)
    expect(input.selectionEnd).toBe(3)
    await user.paste('中文')
    expect(input).toHaveValue('d中文k')
    expect(input).not.toHaveAttribute('aria-activedescendant')
    await user.keyboard('{ArrowDown}')
    fireEvent.compositionStart(input)
    expect(input).not.toHaveAttribute('aria-activedescendant')
    fireEvent.keyDown(input, { key: 'ArrowDown', isComposing: true })
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
    fireEvent.input(input, { target: { value: 'd中文输入k' }, inputType: 'insertCompositionText', isComposing: true })
    fireEvent.compositionEnd(input, { data: '输入' })
    expect(input).toHaveValue('d中文输入k')
    expect(input).toHaveFocus()
    expect(props.onApplySuggestion).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it('keeps arrow keys in the input during composition, modified navigation, locking or absent suggestions', async () => {
    const user = userEvent.setup()
    const props = composerProps()
    props.showSuggestions = true
    props.suggestions = [{ id: 'one', kind: 'history', text: 'one' }]
    const { rerender } = render(<ChatComposer {...props} />)
    const input = screen.getByRole('textbox')
    await user.click(input)
    fireEvent.keyDown(input, { key: 'ArrowDown', isComposing: true })
    expect(input).toHaveFocus()
    await user.keyboard('{Shift>}{ArrowUp}{/Shift}{Control>}{ArrowDown}{/Control}')
    expect(input).toHaveFocus()
    expect(input).not.toHaveAttribute('aria-activedescendant')
    rerender(<ChatComposer {...props} submissionBusy />)
    await user.keyboard('{ArrowDown}{ArrowUp}')
    expect(input).toHaveFocus()
    expect(input).not.toHaveAttribute('aria-activedescendant')
    rerender(<ChatComposer {...props} showSuggestions={false} />)
    await user.keyboard('{ArrowDown}{ArrowUp}')
    expect(input).toHaveFocus()
    expect(input).not.toHaveAttribute('aria-activedescendant')
    rerender(<ChatComposer {...props} suggestions={[]} />)
    await user.keyboard('{ArrowDown}{ArrowUp}')
    expect(input).toHaveFocus()
    expect(input).not.toHaveAttribute('aria-activedescendant')
  })

  it.each(['model', 'preset'] as const)('locks the %s menu during submission then allows changes while the conversation runs', async (menu) => {
    const user = userEvent.setup()
    const props = composerProps()
    const provider: ModelProviderConfig = {
      id: 'provider', name: 'Provider', protocol: 'openai_chat_completions',
      baseUrl: 'https://example.test/v1', modelListUrl: '', parameters: {},
      models: ['one', 'two'].map((id, index) => ({ ...defaultModelConfig, id, index,
        model: id, displayName: `Model ${id}`, parameterPresetMode: 'custom',
        parameterPresets: [{ id: 'balanced', name: 'Balanced', parameters: {} }] }))
    }
    props.config = { providers: [provider],
      defaultModel: resolveProviderModelConfig(provider, provider.models[0]),
      settings: { speechReply: { enabled: false } }
    } as AppConfigSnapshot
    const { rerender } = render(<ChatComposer {...props} />)
    const modelButton = screen.getByRole('button', { name: 'chat.select_model' })
    const presetButton = screen.getByRole('button', { name: 'chat.select_model_parameter_preset' })
    const trigger = menu === 'model' ? modelButton : presetButton
    await user.click(trigger)
    expect(screen.getByRole('menu')).toBeInTheDocument()
    rerender(<ChatComposer {...props} submissionBusy />)
    expect(modelButton).toBeDisabled()
    expect(presetButton).toBeDisabled()
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    for (const generationBusy of [true, false]) {
      rerender(<ChatComposer {...props} generationBusy={generationBusy} locked />)
      expect(modelButton).toBeEnabled()
      expect(presetButton).toBeEnabled()
      await user.click(trigger)
      await user.click(screen.getByRole('menuitemradio', { name: menu === 'model' ? /Model two/ : 'Balanced' }))
      await waitFor(() => expect(menu === 'model' ? props.onSelectMainModel : props.onSelectModelParameterPreset)
        .toHaveBeenCalledWith(menu === 'model' ? 'two' : 'balanced'))
    }
  })

  it('keeps missing selections visible until the user chooses another model or preset', async () => {
    const props = composerProps()
    props.config = { providers: [], defaultModelId: 'deleted-model', settings: { speechReply: { enabled: false } } } as unknown as AppConfigSnapshot
    render(<ChatComposer {...props} generationBusy locked selectedModelParameterPresetId="deleted-preset" />)
    expect(screen.getByRole('button', { name: 'chat.select_model' })).toHaveTextContent('chat.model_unavailable')
    expect(screen.getByRole('button', { name: 'chat.select_model_parameter_preset' })).toHaveTextContent('chat.model_parameter_preset_unavailable')
    expect(props.onSelectMainModel).not.toHaveBeenCalled()
    expect(props.onSelectModelParameterPreset).not.toHaveBeenCalled()
  })

  it('retains focus across submission and a delayed thread unlock', async () => {
    const user = userEvent.setup()
    const props = composerProps()
    const { rerender } = render(<ChatComposer {...props} />)
    const input = screen.getByRole('textbox')
    await user.click(input)
    for (const state of [
      { submissionBusy: true, locked: true, input: 'draft' },
      { submissionBusy: false, locked: true, input: '' }
    ]) {
      rerender(<ChatComposer {...props} {...state} />)
      expect(input).toHaveFocus()
      expect(input).not.toBeDisabled()
      expect(input).toHaveAttribute('readonly')
      await user.keyboard('x{Enter}{ArrowUp}{Tab}')
      expect(props.onChangeInput).not.toHaveBeenCalled()
      expect(props.onKeyDown).not.toHaveBeenCalled()
      expect(props.onSubmit).not.toHaveBeenCalled()
      // Tab may intentionally leave the input; return before the next transition.
      await user.click(input)
    }
    rerender(<ChatComposer {...props} input="" />)
    expect(input).toHaveFocus()
    expect(input).not.toHaveAttribute('readonly')
    await user.keyboard('x')
    expect(props.onChangeInput).toHaveBeenCalledWith('x')
  })

  it('does not take focus from another control when unlocking', async () => {
    const user = userEvent.setup()
    const props = composerProps()
    const { rerender } = render(<><button>Other control</button><ChatComposer {...props} submissionBusy /></>)
    const other = screen.getByRole('button', { name: 'Other control' })
    await user.click(other)
    rerender(<><button>Other control</button><ChatComposer {...props} /></>)
    expect(other).toHaveFocus()
  })
})
