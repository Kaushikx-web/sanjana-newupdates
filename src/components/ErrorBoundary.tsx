import React, { Component, ErrorInfo, ReactNode } from "react";

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  errorMessage: string;
}

export default class ErrorBoundary extends Component<Props, State> {
  declare props: Readonly<Props>;

  public state: State = {
    hasError: false,
    errorMessage: "",
  };

  public static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      errorMessage: error.message || "An unexpected error occurred.",
    };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error("Uncaught application error:", error, errorInfo);
  }

  public render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-burgundy-950 px-6 text-alabaster">
          <div className="max-w-md border border-alabaster/15 bg-burgundy-900 p-8 text-center shadow-2xl">
            <span className="font-mono text-[9px] tracking-[0.3em] text-rose-muted uppercase">
              APPLICATION RECOVERY
            </span>
            <h2 className="mt-3 font-serif text-2xl font-light text-alabaster">
              Something interrupted your session
            </h2>
            <p className="mt-3 font-sans text-xs leading-relaxed text-rose-cream/75">
              Please reload the page to restore your reading and cart session.
            </p>
            <button
              onClick={() => window.location.reload()}
              className="mt-6 border border-alabaster bg-alabaster px-6 py-2.5 font-mono text-[10px] tracking-widest text-burgundy-950 uppercase transition-colors hover:bg-transparent hover:text-alabaster"
            >
              Reload Page
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
