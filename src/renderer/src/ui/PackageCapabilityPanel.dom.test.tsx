import { render, screen, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { SkillSummary } from '@shared/types'
import { PackageCapabilityPanel } from './PackageCapabilityPanel'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { emptyExpertCapabilities } from '@shared/expert'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

it('keeps package defaults independent of external off modes and preserves explicit choices across all, custom and off modes', async () => {
  const skill: SkillSummary = { id: 'package:guide', rootId: 'package', name: 'guide', description: 'Private guide', source: 'subagent',
    rootName: 'Owner', dirPath: '/owner/skills/guide', relativePath: 'guide', linked: false, modelAvailable: true, userAvailable: false }
  const changed = vi.fn()
  function Harness() {
    const [value, setValue] = useState(emptyExpertCapabilities())
    return <PackageCapabilityPanel value={value} skillSources={['package']} onChange={next => { setValue(next); changed(next) }} resources={{ skills: { roots: [], skills: [skill,
    { ...skill, id: 'package:broken', name: 'broken', loadError: { code: 'missing_frontmatter' } }] },
    tools: [{ id: 'tools:query', rootId: 'tools', source: 'subagent', name: 'query', description: 'Private query', directory: '/owner/tools/query',
      rootName: 'Owner', error: { code: 'invalid_json', path: '/owner/tools/query/TOOL.json', detail: 'Broken tool JSON' } }] }} />
  }
  render(<Harness />)
  const skills = screen.getByRole('group', { name: 'settings.subagent_package_skills' })
  const tools = screen.getByRole('group', { name: 'settings.subagent_package_tools' })
  expect(skills).not.toHaveAttribute('open')
  expect(tools).not.toHaveAttribute('open')
  await userEvent.click(within(skills).getByText('settings.subagent_package_skills'))
  await userEvent.click(within(tools).getByText('settings.subagent_package_tools'))
  expect(skills).toHaveAttribute('open')
  expect(tools).toHaveAttribute('open')
  expect(within(skills).getByRole('checkbox', { name: 'guide' })).toBeChecked()
  expect(within(skills).getByRole('checkbox', { name: 'guide' })).toBeDisabled()
  expect(within(skills).getByRole('checkbox', { name: 'guide' }).closest('label')).not.toHaveAttribute('data-tooltip')
  expect(within(skills).getByRole('checkbox', { name: 'broken' }).closest('label')).toHaveAttribute('data-tooltip', 'settings.skill_issue_missing_frontmatter')
  expect(within(skills).getByText('broken')).toBeVisible()
  expect(within(tools).getByText('query')).toBeVisible()
  expect(within(tools).getByRole('checkbox', { name: 'query' })).toHaveAccessibleDescription(/Broken tool JSON/)
  expect(within(tools).getByRole('checkbox', { name: 'query' }).closest('label')).toHaveAttribute('data-tooltip', 'custom_tools.load_error_invalid_json\nBroken tool JSON')
  await userEvent.click(within(skills).getByRole('radio', { name: 'capabilities.custom' }))
  expect(within(skills).getByRole('checkbox', { name: 'guide' })).not.toBeChecked()
  expect(within(skills).getByRole('checkbox', { name: 'guide' })).toBeEnabled()
  await userEvent.click(within(skills).getByRole('checkbox', { name: 'guide' }))
  expect(changed.mock.lastCall![0].skills).toMatchObject({ mode: 'off', sourceModes: { package: 'custom' }, entries: [{ id: skill.id, model: true, shortcut: false }] })
  await userEvent.click(within(skills).getByRole('radio', { name: 'capabilities.all' }))
  expect(within(skills).getByRole('checkbox', { name: 'guide' })).toBeChecked()
  expect(within(skills).getByRole('checkbox', { name: 'guide' })).toBeDisabled()
  await userEvent.click(within(skills).getByRole('radio', { name: 'capabilities.off' }))
  expect(within(skills).getByRole('checkbox', { name: 'guide' })).not.toBeChecked()
  expect(within(skills).getByRole('checkbox', { name: 'guide' })).toBeDisabled()
  await userEvent.click(within(skills).getByRole('radio', { name: 'capabilities.custom' }))
  expect(within(skills).getByRole('checkbox', { name: 'guide' })).toBeChecked()
  expect(within(skills).getByRole('checkbox', { name: 'guide' })).toBeEnabled()
  expect(changed.mock.lastCall![0].customTools.mode).toBe('off')
})
