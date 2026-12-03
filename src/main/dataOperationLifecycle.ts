export interface DataOperationLifecycle {
  assertIdle?(): void
  deactivate(): Promise<void>
  activate(): Promise<void>
  /** Reopen admission; return nonfatal plugin restart warnings afterward. */
  finish?(): void | string[] | Promise<void | string[]>
}

/** Admission checks must not close services or reactivate them when rejected. */
export async function withInactiveApplicationData<T extends object>(
  lifecycle: DataOperationLifecycle | undefined,
  operation: () => Promise<T>
): Promise<T & { warnings?: string[] }> {
  lifecycle?.assertIdle?.()
  let result!: T
  const errors: unknown[] = []
  let warnings: void | string[] = undefined
  try {
    await lifecycle?.deactivate()
    result = await operation()
  } catch (error) { errors.push(error) }
  // An unsuccessful close may have closed only some services.
  try {
    await lifecycle?.activate()
    warnings = await lifecycle?.finish?.()
  } catch (error) { errors.push(error) }
  if (errors.length && warnings?.length) errors.push(...warnings.map(message => new Error(message)))
  if (errors.length === 1) throw errors[0]
  if (errors.length > 1) throw new AggregateError(errors, 'Data operation failed and the application could not be reopened.')
  return warnings?.length ? { ...result, warnings } : result
}
