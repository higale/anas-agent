import { useTranslation } from 'react-i18next'
import type { PackageLoadIssue } from '@shared/packageErrors'
import { notice } from '../notice'
import { PackageTreeItem } from './PackageTree'
import { SettingsAvailabilityBadge } from './SettingsAvailabilityBadge'

export function packageRelativePath(directory: string | undefined, path: string): string | undefined {
  if (!directory) return undefined
  const base = directory.replaceAll('\\', '/').replace(/\/$/, '') + '/', normalized = path.replaceAll('\\', '/')
  if (!normalized.startsWith(base)) return undefined
  const relative = normalized.slice(base.length)
  return relative && !relative.split('/').some(part => !part || part === '.' || part === '..') ? relative : undefined
}

export function PackageLoadErrors({ errors, editablePaths = [], onEdit, manual = false }: {
  errors: readonly PackageLoadIssue[]; editablePaths?: readonly string[]; onEdit?(path: string): void; manual?: boolean
}) {
  const { t } = useTranslation()
  const groups = new Map<string, PackageLoadIssue[]>()
  for (const issue of errors) groups.set(issue.path, [...groups.get(issue.path) ?? [], issue])
  return [...groups].map(([path, issues]) => <div key={path} role="alert" className="ui-note ui-note-danger">
    <div className="ui-toolbar ui-toolbar-between">
      <strong>{path.split(/[\\/]/).pop()}</strong>
      <div className="ui-row">
        {onEdit && editablePaths.includes(path) && <button type="button" className="ui-button" onClick={() => onEdit(path)}>{t('settings.package_edit_file', { name: path.split(/[\\/]/).pop() })}</button>}
        <button type="button" className="ui-button" onClick={() => {
          void window.gale.files.showItemInFolder(path).then(error => { if (error) notice.error(error) }).catch(error => notice.error(String(error)))
        }}>{t('chat.show_in_folder')}</button>
      </div>
    </div>
    {issues.length === 1 ? <p>{issues[0].message}</p> : <details>
      <summary><span className="ui-list-item-badge ui-badge-danger">{t('settings.package_error_count', { count: issues.length })}</span></summary>
      <ul>{issues.map((issue, index) => <li key={index}>{issue.message}</li>)}</ul>
    </details>}
    {manual && <small className="ui-field-hint">{t('settings.package_error_manual_hint')}</small>}
  </div>)
}

/** An unreadable manifest still has a visible package entry and a route to its files. */
export function UnavailablePackageItems({ errors, rootPath, selectedPath, onSelect }: {
  errors: readonly (PackageLoadIssue & { packageId?: string })[]; rootPath: string; selectedPath?: string; onSelect(path: string): void
}) {
  const paths = [...new Set(errors.filter(issue => !issue.packageId && issue.path !== rootPath).map(issue => issue.path))]
  return paths.map(path => <PackageTreeItem key={path} depth={1} name={path.split(/[\\/]/).pop() ?? path}
    status={<SettingsAvailabilityBadge disabled={false} error />} selected={selectedPath === path} onSelect={() => onSelect(path)} />)
}
