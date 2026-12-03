export type FeedbackType = 'bug' | 'suggestion' | 'complaint'

export interface DiagnosticLogEvent {
  timestamp: string
  level: 'error' | 'warning'
  source: string
  message: string
}

export interface FeedbackDiagnostics {
  appVersion: string
  windowsVersion: string
  locale: string
  events: DiagnosticLogEvent[]
}

export interface FeedbackIssuePayload {
  title: string
  body: string
  labels: string
}

export interface FeedbackReportLabels {
  type: string
  description: string
  environment: string
  appVersion: string
  windowsVersion: string
  language: string
  diagnostics: string
  diagnosticsNotIncluded: string
  truncated: string
}

export interface FeedbackReportInput {
  typeLabel: string
  title: string
  description: string
  appVersion: string
  windowsVersion: string
  locale: string
  diagnostics: string
  includeDiagnostics: boolean
  labels: string
  headings: FeedbackReportLabels
}

export interface FeedbackReportDraft {
  title: string
  body: string
  fullBody: string
  fullDiagnostics: string
  issueUrl: string | null
  diagnosticsTruncated: boolean
}

export interface FeedbackApi {
  getDiagnostics(locale: string): Promise<FeedbackDiagnostics>
  openIssue(payload: FeedbackIssuePayload): Promise<void>
  saveReport(contents: string, dialogTitle: string, textFileLabel: string): Promise<boolean>
  copyText(text: string): Promise<void>
}
