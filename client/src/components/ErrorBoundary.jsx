import React from "react";

// Catches unexpected React render errors so one broken widget never blanks the entire app.
export class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, message: "" };
  }
  static getDerivedStateFromError(error) {
    return { hasError: true, message: error?.message || "Unexpected error" };
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="surface mx-auto my-12 max-w-md p-6 text-center">
          <h2 className="font-display text-xl font-bold text-red-700">Something went wrong</h2>
          <p className="mt-2 text-sm text-[var(--text-muted)]">{this.state.message}</p>
          <button
            className="mt-4 rounded-lg bg-brand-700 px-4 py-2 text-sm font-semibold text-white"
            onClick={() => window.location.reload()}
          >
            Reload Dharti OS
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
