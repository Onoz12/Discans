export interface ActivityEntry {
  id: string
  label: string
  cancel?: () => void | Promise<void>
}

const EMPTY_ACTIVITIES: ActivityEntry[] = []
const listeners = new Set<() => void>()
let activities = EMPTY_ACTIVITIES
let nextActivityId = 0

function publish(next: ActivityEntry[]): void {
  activities = next
  for (const listener of listeners) listener()
}

export function createActivityId(prefix: string): string {
  return `${prefix}-${Date.now()}-${++nextActivityId}`
}

export function startActivity(
  id: string,
  label: string,
  cancel?: ActivityEntry['cancel']
): void {
  publish([
    ...activities.filter((activity) => activity.id !== id),
    { id, label, ...(cancel ? { cancel } : {}) }
  ])
}

export function updateActivity(id: string, label: string): void {
  const index = activities.findIndex((activity) => activity.id === id)
  if (index === -1 || activities[index]?.label === label) return
  publish(
    activities.map((activity) =>
      activity.id === id ? { ...activity, label } : activity
    )
  )
}

export function endActivity(id: string): void {
  const next = activities.filter((activity) => activity.id !== id)
  if (next.length !== activities.length) publish(next)
}

export function subscribeToActivities(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getActivitiesSnapshot(): ActivityEntry[] {
  return activities
}

export function getEmptyActivitiesSnapshot(): ActivityEntry[] {
  return EMPTY_ACTIVITIES
}
