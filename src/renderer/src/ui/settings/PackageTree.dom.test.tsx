import { render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { PackageFileTree, packageNodeKey } from './PackageTree'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

it('marks every collapsed ancestor of a failed file with path boundaries and mixed Windows separators', () => {
  const children = { [packageNodeKey('owner')]: ['skills', 'skills-other'].map(name => ({
    name, path: `C:\\owner\\${name}`, relativePath: name, kind: 'directory' as const, size: 0
  })), [packageNodeKey('owner', 'skills')]: [{ name: 'guide', path: 'C:/owner/skills/guide', relativePath: 'skills/guide', kind: 'directory' as const, size: 0 }] }
  const props = { packageId: 'owner', childrenByKey: children, expanded: new Set<string>(), onSelect: vi.fn(), errorPaths: ['C:/owner/skills/guide/SKILL.md'] }
  const view = render(<PackageFileTree {...props} />)
  expect(screen.getByRole('button', { name: /^skillssettings.error/ })).toBeVisible()
  expect(screen.getByRole('button', { name: 'skills-other' })).not.toHaveTextContent('settings.error')
  view.rerender(<PackageFileTree {...props} expanded={new Set([`files:${packageNodeKey('owner', 'skills')}`])} />)
  expect(screen.getByRole('button', { name: /^guidesettings.error/ })).toBeVisible()
  view.rerender(<PackageFileTree {...props} errorPaths={[]} />)
  expect(screen.queryByText('settings.error')).not.toBeInTheDocument()
})
