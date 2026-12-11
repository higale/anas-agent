import { packageResourceErrors, type PackageResourceCatalog } from '@shared/packageResources'
import { useResourceCatalogs } from './useResourceCatalogs'

/** Package-local scans run even when the tree is collapsed. External references are never scanned here. */
export function usePackageResourceCatalogs(owners: readonly { id?: string; directory?: string; packageSkillSource?: unknown; packageToolSource?: unknown }[], revision: string | number,
  read: (id: string) => Promise<PackageResourceCatalog>) {
  const packages = owners.filter((item): item is typeof item & { id: string; directory: string } => Boolean(item.id && item.directory))
  const catalog = useResourceCatalogs(packages.map(item => ({ id: item.id, scope: item.directory,
    key: JSON.stringify([revision, item.packageSkillSource, item.packageToolSource]) })), async id => {
    const value = await read(id)
    return { ...value, loadErrors: value.loadErrors ?? packageResourceErrors(value.skills, { roots: [], tools: value.tools }) }
  })
  return {
    get: catalog.get,
    errors: packages.flatMap(item => {
      const result = catalog.get(item.id)
      const errors = result?.error ? [{ path: item.directory, message: result.error }] : result?.value?.loadErrors ?? []
      return errors.map(issue => ({ ...issue, packageId: item.id }))
    })
  }
}
