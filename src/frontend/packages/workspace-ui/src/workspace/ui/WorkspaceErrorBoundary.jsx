import { Component } from "react";

export class WorkspaceErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error: error instanceof Error ? error : new Error(String(error ?? "未知错误")) };
  }

  componentDidCatch(error, info) {
    this.props.onError?.(error, info);
  }

  componentDidUpdate(prevProps) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  render() {
    const { error } = this.state;
    if (!error) {
      return this.props.children;
    }

    const { title = "页面加载遇到问题", resetLabel = "返回课程库", onReset } = this.props;
    const detail = error.message?.trim() || "请刷新页面重试。";

    return (
      <div
        role="alert"
        className="flex min-h-full w-full flex-1 items-center justify-center bg-surface p-6 text-strong"
      >
        <div className="w-full max-w-md rounded-2xl border border-line bg-raised p-6">
          <h2 className="text-base font-semibold text-strong">{title}</h2>
          <p className="mt-2 break-words text-sm leading-relaxed text-subtle">{detail}</p>
          <div className="mt-5 flex flex-wrap gap-2.5">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex min-h-10 items-center justify-center rounded-lg bg-accent px-4 text-sm font-medium text-on-accent transition-opacity hover:opacity-90"
            >
              重新加载
            </button>
            {typeof onReset === "function" ? (
              <button
                type="button"
                onClick={() => {
                  this.setState({ error: null });
                  onReset();
                }}
                className="inline-flex min-h-10 items-center justify-center rounded-lg border border-line bg-surface px-4 text-sm font-medium text-strong transition-colors hover:bg-soft"
              >
                {resetLabel}
              </button>
            ) : null}
          </div>
        </div>
      </div>
    );
  }
}
