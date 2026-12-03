import type { FeedbackReportDraft, FeedbackReportInput, FeedbackReportLabels } from './feedback'

export const MAX_GITHUB_ISSUE_URL_LENGTH = 7000
export const GITHUB_ISSUE_URL = 'https://github.com/Onoz12/Discans/issues/new'

export function maskWindowsUsernames(value: string): string {
  return value.replace(/([a-z]:[\\/]+Users[\\/]+)[^\\/\s"'<>]+/gi, '$1<user>')
}

function createBody(
  input: FeedbackReportInput,
  diagnostics: string,
  headings: FeedbackReportLabels
): string {
  const sections = [
    `## ${headings.type}\n${input.typeLabel}`,
    `## ${headings.description}\n${input.description.trim()}`,
    [
      `## ${headings.environment}`,
      `- ${headings.appVersion}: ${input.appVersion}`,
      `- ${headings.windowsVersion}: ${input.windowsVersion}`,
      `- ${headings.language}: ${input.locale}`
    ].join('\n'),
    `## ${headings.diagnostics}\n${
      diagnostics || headings.diagnosticsNotIncluded
    }`
  ]
  return sections.join('\n\n')
}

export function createGitHubIssueUrl(title: string, body: string, labels: string): string {
  const url = new URL(GITHUB_ISSUE_URL)
  url.searchParams.set('title', title)
  url.searchParams.set('body', body)
  url.searchParams.set('labels', labels)
  return url.href
}

export function buildFeedbackReport(
  input: FeedbackReportInput,
  maxUrlLength = MAX_GITHUB_ISSUE_URL_LENGTH
): FeedbackReportDraft {
  const title = input.title.trim()
  const fullDiagnostics = input.includeDiagnostics
    ? maskWindowsUsernames(input.diagnostics)
    : ''
  const fullBody = createBody(input, fullDiagnostics, input.headings)
  let body = fullBody
  let issueUrl = createGitHubIssueUrl(title, body, input.labels)
  let diagnosticsTruncated = false

  if (issueUrl.length > maxUrlLength && fullDiagnostics) {
    const characters = Array.from(fullDiagnostics)
    const shortenedDiagnostics = input.headings.truncated.replace(
      '{count}',
      String(characters.length)
    )
    body = createBody(input, shortenedDiagnostics, input.headings)
    issueUrl = createGitHubIssueUrl(title, body, input.labels)
    diagnosticsTruncated = true
    let low = 0
    let high = characters.length
    let bestBody: string | undefined
    let bestUrl: string | undefined

    while (low <= high) {
      const keep = Math.floor((low + high) / 2)
      const omitted = characters.length - keep
      const shortenedDiagnostics = [
        input.headings.truncated.replace('{count}', String(omitted)),
        characters.slice(keep === 0 ? characters.length : -keep).join('')
      ]
        .filter(Boolean)
        .join('\n')
      const candidateBody = createBody(input, shortenedDiagnostics, input.headings)
      const candidateUrl = createGitHubIssueUrl(title, candidateBody, input.labels)
      if (candidateUrl.length <= maxUrlLength) {
        bestBody = candidateBody
        bestUrl = candidateUrl
        low = keep + 1
      } else {
        high = keep - 1
      }
    }

    if (bestBody && bestUrl) {
      body = bestBody
      issueUrl = bestUrl
    }
  }

  return {
    title,
    body,
    fullBody,
    fullDiagnostics,
    issueUrl: issueUrl.length <= maxUrlLength ? issueUrl : null,
    diagnosticsTruncated
  }
}
