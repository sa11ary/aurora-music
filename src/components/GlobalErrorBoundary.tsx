import { Component, type ErrorInfo, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";

interface GlobalErrorBoundaryProps { children: ReactNode; }
interface GlobalErrorBoundaryState { error: Error | null; componentStack: string; }

function formatCrash(error: Error, info?: ErrorInfo, componentStack?: string): string {
  const stack = error.stack || `${error.name}: ${error.message}`;
  return [
    `time=${new Date().toISOString()}`,
    `url=${window.location.href}`,
    `error=${stack}`,
    `componentStack=${info?.componentStack ?? componentStack ?? ""}`,
    "---",
  ].join("\n");
}

export class GlobalErrorBoundary extends Component<GlobalErrorBoundaryProps, GlobalErrorBoundaryState> {
  state: GlobalErrorBoundaryState = { error: null, componentStack: "" };

  static getDerivedStateFromError(error: Error): Partial<GlobalErrorBoundaryState> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    const componentStack = info.componentStack ?? "";
    this.setState({ componentStack });
    const message = formatCrash(error, info);
    console.error("[AuroraMusic crash]", error, info);
    void invoke("append_crash_log", { message }).catch(() => undefined);
  }

  private recover = () => {
    // Clear `ErrorBoundary`, reset active view/card/modal; PlayerProvider stays mounted.
    this.setState({ error: null, componentStack: "" });
    window.dispatchEvent(new Event("aurora:recover"));
    // Keep a full reload path for renderer recovery without stopping already loaded music.
    // The app-level `aurora:recover` listener resets routing first.
  };

  render(): ReactNode {
    if (!this.state.error) return this.props.children;
    return (
      <div className="grid h-screen w-screen place-items-center bg-[#07070b] p-6 text-white">
        <div className="liquid-glass max-w-[560px] rounded-[24px] p-6">
          <div className="text-[18px] font-bold">Интерфейс перестал отвечать</div>
          <p className="mt-2 text-[12.5px] leading-relaxed text-white/55">
            Произошла случайная JS-ошибка. Отчёт сохранён в <code>crash.log</code>. Нажмите кнопку, чтобы быстро восстановить окно.
          </p>
          <pre className="mt-3 max-h-[180px] overflow-auto rounded-xl bg-black/35 p-3 text-[10.5px] text-white/45">
            {this.state.error.message}
            {this.state.componentStack ? `\n${this.state.componentStack}` : ""}
          </pre>
          <button
            type="button"
            onClick={this.recover}
            className="mt-4 rounded-full bg-white px-4 py-2 text-[12px] font-semibold text-black"
          >
            Восстановить интерфейс
          </button>
        </div>
      </div>
    );
  }
}
