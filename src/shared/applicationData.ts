export const applicationDataBusyMessage = 'Application data is busy.'

// Electron preserves error messages across IPC, but not custom error properties.
export function applicationDataBusyReason(error: unknown): 'busy' | undefined {
  const message = error instanceof Error ? error.message : String(error)
  if (message.includes(applicationDataBusyMessage)) return 'busy'
}
