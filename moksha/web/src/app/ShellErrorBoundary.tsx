import { Component, type ErrorInfo, type ReactNode } from "react";

export default class ShellErrorBoundary extends Component<
  { children: ReactNode },
  { failure: string | null }
> {
  state = { failure: null };

  static getDerivedStateFromError(error: unknown) {
    return { failure: error instanceof Error ? error.message : String(error) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error("The page failed", error, info.componentStack);
  }

  render() {
    if (this.state.failure === null) return this.props.children;
    return (
      <main
        data-testid="app-crashed"
        style={{
          colorScheme: "light dark",
          background: "Canvas",
          color: "CanvasText",
          position: "fixed",
          inset: 0,
          overflow: "auto",
          boxSizing: "border-box",
          padding: "40px 16px",
          display: "grid",
          placeItems: "center",
          fontFamily: "system-ui, sans-serif",
        }}
      >
        <div style={{ maxWidth: "32rem", width: "100%" }}>
          <h1 style={{ fontSize: "1.5rem", margin: "0 0 8px" }}>
            The page failed
          </h1>
          <p style={{ lineHeight: 1.6, margin: "0 0 24px" }}>
            Reload it to start it again.
          </p>
          <button
            type="button"
            onClick={() => location.reload()}
            style={{ font: "inherit", padding: "10px 18px" }}
          >
            Reload page
          </button>
          <details style={{ marginTop: 24, overflowWrap: "anywhere" }}>
            <summary style={{ cursor: "pointer" }}>Details</summary>
            {this.state.failure}
          </details>
        </div>
      </main>
    );
  }
}
