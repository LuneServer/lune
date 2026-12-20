import { Component, type ErrorInfo, type ReactNode } from 'react';
import { RefreshCw } from 'lucide-react';
import { isChunkLoadError } from '../lib/chunkReload';

interface Props {
  /** Changing this key resets a caught error (e.g. when navigating to another route). */
  resetKey?: string;
  /** Compact mode for modals/sub-panels that render inside an existing page. */
  compact?: boolean;
  children: ReactNode;
}

interface State {
  hasError: boolean;
  /** A failed chunk load: React.lazy caches the rejection, so only Reload can recover. */
  chunkError: boolean;
}

/**
 * Catches dynamic-import failures (e.g. stale hashed chunk after a server deploy) and unexpected
 * render crashes around lazy Suspense boundaries so the tab never goes blank.
 */
export class ChunkErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, chunkError: false };

  static getDerivedStateFromError(error: unknown): State {
    return { hasError: true, chunkError: isChunkLoadError(error) };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Error UI offers an explicit reload; avoid swallowing silently while keeping console clean.
  }

  componentDidUpdate(prevProps: Props): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, chunkError: false });
    }
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <div
        role="alert"
        className={`flex flex-col items-center justify-center text-center ${
          this.props.compact
            ? 'rounded-2xl bg-surface border border-tone/[0.08] p-8'
            : 'min-h-[45vh] px-4 py-16'
        }`}
      >
        <div className="max-w-md space-y-2.5">
          <h2 className="text-lg font-semibold tracking-[-0.02em] text-ink">
            Couldn&apos;t load this page
          </h2>
          <p className="text-sm text-ink-secondary leading-relaxed">
            A newer version of Lune may have been deployed, or the connection was interrupted.
          </p>
        </div>
        <div className="mt-5 flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="inline-flex items-center gap-2 h-10 px-5 rounded-full bg-ink hover:opacity-90 text-canvas font-semibold text-sm transition-opacity cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50"
          >
            <RefreshCw className="w-4 h-4" aria-hidden="true" />
            Reload
          </button>
          {!this.state.chunkError && (
            <button
              type="button"
              onClick={() => this.setState({ hasError: false, chunkError: false })}
              className="inline-flex items-center gap-2 h-10 px-4 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] text-ink font-medium text-sm transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50"
            >
              Try again
            </button>
          )}
        </div>
      </div>
    );
  }
}
