import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { Plus } from 'lucide-react'
import type { ReactNode } from 'react'
import { DropdownMenuContent, DropdownMenuRoot, DropdownMenuTrigger } from './DropdownMenuShell'
import { UI_ICON_SIZE_SMALL } from './uiConstants'

export function FieldTemplateMenu({ label, open, onOpenChange, onCloseAutoFocus, portalContainer, disabled, children }: {
  label: string
  open: boolean
  onOpenChange(open: boolean): void
  onCloseAutoFocus?(event: Event): void
  portalContainer?: HTMLElement | null
  disabled?: boolean
  children: ReactNode
}) {
  return <DropdownMenuRoot open={open} onOpenChange={onOpenChange}>
    <DropdownMenuTrigger asChild>
      <button className="ui-tool-button ui-tool-button-small" type="button" disabled={disabled} aria-label={label} data-tooltip={label}>
        <Plus size={UI_ICON_SIZE_SMALL} />
      </button>
    </DropdownMenuTrigger>
    <DropdownMenu.Portal container={portalContainer ?? undefined}>
      <DropdownMenuContent className="ui-menu ui-menu-list ui-menu-detailed" align="start" collisionPadding={10} sideOffset={5} onCloseAutoFocus={onCloseAutoFocus}>
        {children}
      </DropdownMenuContent>
    </DropdownMenu.Portal>
  </DropdownMenuRoot>
}
