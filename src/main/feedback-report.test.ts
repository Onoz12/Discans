import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildFeedbackReport,
  MAX_GITHUB_ISSUE_URL_LENGTH,
  maskWindowsUsernames
} from '../shared/feedback-report.ts'
import type { FeedbackReportInput } from '../shared/feedback'

const headings: FeedbackReportInput['headings'] = {
  type: 'Type',
  description: 'Description',
  environment: 'Environment',
  appVersion: 'App version',
  windowsVersion: 'Windows version',
  language: 'Language',
  diagnostics: 'Diagnostics',
  diagnosticsNotIncluded: 'Not included',
  truncated: '[{count} earlier characters omitted]'
}

function createInput(diagnostics: string): FeedbackReportInput {
  return {
    typeLabel: 'Bug',
    title: 'Test issue',
    description: 'Example',
    appVersion: '1.2.3',
    windowsVersion: 'Windows 11',
    locale: 'en',
    diagnostics,
    includeDiagnostics: true,
    labels: 'bug',
    headings
  }
}

test('masks Windows account names in diagnostic paths', () => {
  assert.equal(
    maskWindowsUsernames('Failed at C:\\Users\\Alice\\Documents\\game.log'),
    'Failed at C:\\Users\\<user>\\Documents\\game.log'
  )
})

test('shortens diagnostics to keep the GitHub issue URL under the limit', () => {
  const report = buildFeedbackReport(createInput('event '.repeat(4000)))
  const issueUrl = report.issueUrl

  assert.ok(issueUrl)
  assert.ok(issueUrl.length <= MAX_GITHUB_ISSUE_URL_LENGTH)
  assert.equal(report.diagnosticsTruncated, true)
  assert.ok(report.fullDiagnostics.length > report.body.length)
  const parsedUrl = new URL(issueUrl)
  assert.equal(parsedUrl.protocol, 'https:')
  assert.equal(parsedUrl.hostname, 'github.com')
  assert.equal(parsedUrl.pathname, '/Onoz12/Discans/issues/new')
})

test('masks account names in the report diagnostics before previewing or copying', () => {
  const report = buildFeedbackReport(
    createInput('Could not read C:\\Users\\Alice\\Documents\\game.log')
  )

  assert.match(report.fullBody, /C:\\Users\\<user>\\Documents\\game\.log/)
  assert.doesNotMatch(report.fullBody, /C:\\Users\\Alice/)
})
