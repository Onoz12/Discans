import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sortListItems, type SortableListItem } from '../shared/list-sorting.ts'

const items: Array<SortableListItem & { id: string }> = [
  { id: 'small', name: 'çanta', sizeBytes: 2 },
  { id: 'unknown', name: 'Ankara', sizeBytes: null },
  { id: 'large', name: 'İzmir', sizeBytes: 10 }
]

test('sorts by size in either direction and keeps unknown sizes last', () => {
  assert.deepEqual(
    sortListItems(items, 'size-desc').map(({ id }) => id),
    ['large', 'small', 'unknown']
  )
  assert.deepEqual(
    sortListItems(items, 'size-asc').map(({ id }) => id),
    ['small', 'large', 'unknown']
  )
})

test('sorts names with Turkish collation, case-insensitively, without mutating input', () => {
  const named = [
    { id: 'z', name: 'zeytin', sizeBytes: 1 },
    { id: 'i', name: 'İzmir', sizeBytes: 1 },
    { id: 'c', name: 'Çanta', sizeBytes: 1 },
    { id: 'a', name: 'ankara', sizeBytes: 1 }
  ]

  assert.deepEqual(
    sortListItems(named, 'name-asc').map(({ id }) => id),
    ['a', 'c', 'i', 'z']
  )
  assert.deepEqual(
    sortListItems(named, 'name-desc').map(({ id }) => id),
    ['z', 'i', 'c', 'a']
  )
  assert.equal(named[0]?.id, 'z')
})

test('keeps unknown sizes last even when sorting by name', () => {
  const withUnknown = [
    { id: 'unknown', name: 'Ankara', sizeBytes: null },
    { id: 'small', name: 'çanta', sizeBytes: 2 },
    { id: 'zero', name: 'Bursa', sizeBytes: 0 }
  ]

  assert.deepEqual(
    sortListItems(withUnknown, 'name-asc').map(({ id }) => id),
    ['small', 'unknown', 'zero']
  )

  const sameNameDifferentCase = [
    { id: 'lower', name: 'ankara', sizeBytes: 1 },
    { id: 'upper', name: 'ANKARA', sizeBytes: 1 }
  ]
  assert.deepEqual(
    sortListItems(sameNameDifferentCase, 'name-asc').map(({ id }) => id),
    ['lower', 'upper']
  )
})
