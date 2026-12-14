import { Component, type ReactNode } from 'react'
import { Link } from 'react-router'
import { Button } from '@/components/ui/button'
import { getApi } from '@/services/api'

type Props = { resetKey: string; children: ReactNode }
type State = { error: Error | null; resetKey: string }

export class PageErrorBoundary extends Component<Props, State> {
  override state: State = { error: null, resetKey: this.props.resetKey }

  static getDerivedStateFromProps({ resetKey }: Props, state: State): State | null {
    return resetKey === state.resetKey ? null : { error: null, resetKey }
  }

  static getDerivedStateFromError(error: Error): Pick<State, 'error'> {
    return { error }
  }

  override componentDidCatch(error: Error) {
    getApi().diagnostics.reportRendererError(error.stack ?? error.message)
  }

  override render() {
    const { error } = this.state
    if (!error) return this.props.children

    return (
      <div data-testid="page-error" className="mx-auto w-full max-w-[1600px] space-y-4 px-6 py-5">
        <div role="alert" className="space-y-1">
          <h1 className="text-page font-medium text-fault">This page stopped working.</h1>
          <p className="break-words text-body text-fg-muted">{error.message}</p>
        </div>
        <div className="flex items-center gap-3">
          <Button type="button" variant="primary" onClick={() => this.setState({ error: null })}>Retry</Button>
          <Link to="/" className="text-body text-accent hover:underline">Dashboard</Link>
        </div>
      </div>
    )
  }
}
