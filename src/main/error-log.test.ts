import assert from 'node:assert/strict'
import test from 'node:test'
import { ErrorLogRingBuffer } from './error-log.ts'

test('error log keeps only the newest 200 events', () => {
  const log = new ErrorLogRingBuffer()
  for (let index = 0; index < 205; index += 1) {
    log.add('error', 'test', `event ${index}`, new Date(index).toISOString())
  }

  const events = log.getRecent()
  assert.equal(events.length, 200)
  assert.equal(events[0].message, 'event 5')
  assert.equal(events.at(-1)?.message, 'event 204')
})
