import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface FirestoreErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class FirestoreErrorBoundary extends React.Component<
  { children: React.ReactNode },
  FirestoreErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): FirestoreErrorBoundaryState {
    let readable = error.message || 'Database connection error occurred.';
    try {
      const parsed = JSON.parse(readable) as { error?: string; operationType?: string; path?: string };
      if (parsed && typeof parsed.error === 'string') {
        readable = `${parsed.error}${parsed.path ? ` (${parsed.operationType || 'op'} on ${parsed.path})` : ''}`;
      }
    } catch {
      // keep original message
    }
    return { hasError: true, message: readable };
  }

  override componentDidCatch(error: Error) {
    console.error('FirestoreErrorBoundary caught:', error);
  }

  override render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-[#F2F4F7] p-4 text-[#111827]">
          <div className="mf-card-3d w-full max-w-md space-y-4 p-6 text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-red-50 text-red-600">
              <AlertTriangle className="h-6 w-6" />
            </div>
            <h1 className="font-display text-lg font-extrabold text-[#111827]">
              Database Connection Issue
            </h1>
            <p className="rounded-xl bg-slate-100 p-3 font-mono text-xs text-slate-700 break-words">
              {this.state.message}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mf-btn-green-3d inline-flex min-h-[44px] w-full items-center justify-center gap-2 px-4 py-2.5 text-sm font-extrabold"
            >
              <RefreshCw className="h-4 w-4" />
              <span>Retry Connection</span>
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
