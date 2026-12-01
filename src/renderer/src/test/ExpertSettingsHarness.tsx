import { useRef, type ComponentProps } from 'react'
import type { AppConfigSnapshot } from '@shared/types'
import { ExpertSettings } from '../ui/settings/ExpertSettings'
import { useExpertSettingsState } from '../ui/settings/useExpertSettingsState'

export function ExpertSettingsHarness({ onConfigChange, ...props }: Omit<ComponentProps<typeof ExpertSettings>, 'state'> & {
  onConfigChange(config: AppConfigSnapshot): void
}) {
  const current = useRef(props.config)
  current.current = props.config
  const state = useExpertSettingsState({ config: props.config, active: true, setConfig: update => {
    const next = typeof update === 'function' ? update(current.current) : update
    if (next) { current.current = next; onConfigChange(next) }
  } })
  return <ExpertSettings {...props} state={state} />
}
