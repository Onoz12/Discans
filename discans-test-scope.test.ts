import { getDiscansTestRoot, setDiscansTestScopeEnabled } from './src/main/discans-test-scope.ts'

describe('discans test scope', () => {
  beforeEach(() => {
    // Reset to default before each test
    setDiscansTestScopeEnabled(true)
  })

  describe('when enabled is true', () => {
    it('should return the test root when DISCANS_TEST_ROOT is set', () => {
      process.env.DISCANS_TEST_ROOT = 'C:\test\'
      expect(getDiscansTestRoot()).not.toBeUndefined()
    })

    it('should return null when DISCANS_TEST_ROOT is not set', () => {
      delete process.env.DISCANS_TEST_ROOT
      expect(getDiscansTestRoot()).toBeNull()
    })
  })

  describe('when enabled is false', () => {
    it('should return undefined even if DISCANS_TEST_ROOT is set', () => {
      setDiscansTestScopeEnabled(false)
      process.env.DISCANS_TEST_ROOT = 'C:\test\'
      expect(getDiscansTestRoot()).toBeUndefined()
    })

    it('should return null when DISCANS_TEST_ROOT is not set', () => {
      setDiscansTestScopeEnabled(false)
      delete process.env.DISCANS_TEST_ROOT
      expect(getDiscansTestRoot()).toBeNull()
    })
  })
})