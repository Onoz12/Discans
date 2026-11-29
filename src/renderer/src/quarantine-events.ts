export const QUARANTINE_CHANGED_EVENT = 'discans:quarantine-changed'

export function announceQuarantineChanged(): void {
  window.dispatchEvent(new Event(QUARANTINE_CHANGED_EVENT))
}

export function formatQuarantineBytes(
  bytes: number,
  preferredUnit: 'auto' | 'gb' | 'mb'
): string {
  if (preferredUnit === 'mb') return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  if (preferredUnit === 'gb') return `${(bytes / 1024 ** 3).toFixed(2)} GB`
  const useGigabytes = bytes >= 1024 ** 3
  const divisor = useGigabytes ? 1024 ** 3 : 1024 ** 2
  return `${(bytes / divisor).toFixed(useGigabytes ? 2 : 1)} ${useGigabytes ? 'GB' : 'MB'}`
}
