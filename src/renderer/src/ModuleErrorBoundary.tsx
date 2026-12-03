import { Component, type ErrorInfo, type ReactNode } from 'react'
import { ReportableError } from './FeedbackWidget'
import { t } from './i18n'

interface Props {
  moduleName: string
  children: ReactNode
}

interface State {
  error: Error | null
}

export default class ModuleErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error(`Module render failed: ${this.props.moduleName}`, error, errorInfo)
  }

  render() {
    if (this.state.error) {
      return (
        <section
          className="rounded-2xl border border-red-400/20 bg-red-400/5 p-6 text-red-200"
          role="alert"
        >
          <h1 className="text-xl font-semibold">{t('{module} açılamadı', { module: this.props.moduleName })}</h1>
          <p className="mt-2 text-sm"><ReportableError message={this.state.error.message} /></p>
          <button className="button-secondary mt-4" onClick={() => this.setState({ error: null })}>
            {t('Yeniden Dene')}
          </button>
        </section>
      )
    }

    return this.props.children
  }
}
