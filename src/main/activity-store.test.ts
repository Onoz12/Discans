import assert from 'node:assert/strict'
import test from 'node:test'
import {
  endActivity,
  getActivitiesSnapshot,
  startActivity,
  subscribeToActivities,
  updateActivity
} from '../renderer/src/activity-store.ts'

test('activity store publishes starts, label changes, and ends by id', () => {
  const updates: number[] = []
  const unsubscribe = subscribeToActivities(() => {
    updates.push(
      getActivitiesSnapshot().filter((activity) => activity.id === 'activity-store-test').length
    )
  })

  startActivity('activity-store-test', 'Starting')
  assert.equal(
    getActivitiesSnapshot().find((activity) => activity.id === 'activity-store-test')?.label,
    'Starting'
  )

  updateActivity('activity-store-test', 'Working')
  assert.equal(
    getActivitiesSnapshot().find((activity) => activity.id === 'activity-store-test')?.label,
    'Working'
  )

  endActivity('activity-store-test')
  assert.equal(getActivitiesSnapshot().some((activity) => activity.id === 'activity-store-test'), false)
  assert.deepEqual(updates, [1, 1, 0])
  unsubscribe()
})
