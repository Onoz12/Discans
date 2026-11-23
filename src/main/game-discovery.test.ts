import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readVdfStringPairs, readVdfStringValues } from './game-discovery.ts'

test('Steam VDF string reader preserves quoted values and decodes escaped Windows paths', () => {
  const contents = String.raw`
"libraryfolders"
{
  "0"
  {
    "path" "C:\\Program Files (x86)\\Steam"
    "apps"
    {
      "570" "123456"
    }
  }
  "1"
  {
    "path" "D:\\Steam Library"
  }
}`
  const values = readVdfStringValues(contents)

  assert.equal(values.get('path'), 'D:\\Steam Library')
  assert.equal(values.get('570'), '123456')
  assert.deepEqual(
    readVdfStringPairs(contents).filter(([key]) => key === 'path').map(([, value]) => value),
    ['C:\\Program Files (x86)\\Steam', 'D:\\Steam Library']
  )
})

test('Steam VDF string reader unescapes embedded quotes', () => {
  const values = readVdfStringValues('"name" "Game \\"Deluxe\\" Edition"')
  assert.equal(values.get('name'), 'Game "Deluxe" Edition')
})
