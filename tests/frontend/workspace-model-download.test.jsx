import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { WorkspaceSettingsPanel } from "../../src/frontend/src/local-features/workspace/ui/WorkspaceSettingsPanel";
import { ModelDownloadProgress } from "../../src/frontend/src/local-features/workspace/ui/ModelDownloadProgress";
import { workspaceReducer } from "@workspace/workspace/model/workspaceReducer";

const ui = { openaiApiKey: "", asrProvider: "faster_whisper", asrModelQuality: "small", ragRerankEnabled: false };

describe("model download visibility", () => {
  it("shows indeterminate progress without inventing a percentage", () => {
    const { rerender } = render(<ModelDownloadProgress progress={null} />);
    expect(screen.getByRole("progressbar")).not.toHaveAttribute("aria-valuenow");
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuetext", "正在处理，暂无法估算进度");
    rerender(<ModelDownloadProgress progress={125} />);
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "100");
  });

  it("shows RAG verification, storage paths and readiness without claiming rerank is enabled", async () => {
    render(<WorkspaceSettingsPanel ui={ui} initialTab="network" fasterWhisperModels={[]} ragModels={[
      { key: "reranker", label: "重排模型", status: "idle", downloaded: true, detail: "首次检索时初始化推理引擎", local_path: "D:\\models\\reranker" },
      { key: "embedding", label: "嵌入模型", status: "running", progress: null, detail: "正在校验已下载文件", local_path: "D:\\models\\embedding" },
    ]} />);
    await waitFor(() => expect(screen.getByText("本地文件已校验")).toBeVisible());
    expect(screen.getByText("首次检索时初始化推理引擎")).toBeVisible();
    expect(screen.getByText("D:\\models\\reranker")).toBeVisible();
    expect(screen.getByText("正在校验已下载文件")).toBeVisible();
    expect(screen.getByRole("button", { name: "已就绪" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "使用中" })).toBeNull();
    expect(screen.getByRole("progressbar")).not.toHaveAttribute("aria-valuenow");
  });

  it("preserves ASR stage detail from live and restored snapshots", () => {
    const state = { modelDownloadsById: {}, fasterWhisperModels: [], modelDownloadProgress: null };
    const updated = workspaceReducer(state, { type: "faster_whisper_model_download_progress_updated", modelId: "small", status: "running", progress: 25, detail: "下载 1 MiB/s" });
    expect(updated.modelDownloadsById.small.detail).toBe("下载 1 MiB/s");
    const loaded = workspaceReducer(state, { type: "faster_whisper_models_loaded", models: [{ id: "small", status: "running", progress: 20, detail: "正在校验" }] });
    expect(loaded.modelDownloadsById.small.detail).toBe("正在校验");
  });

  it("shows a restored ASR failure with its exact model location", async () => {
    render(<WorkspaceSettingsPanel ui={ui} initialTab="ai" fasterWhisperModels={[
      { id: "small", label: "Small", downloaded: false, status: "failed", error: "网络中断，可重试续传", local_path: "D:\\models\\small" },
    ]} />);
    await waitFor(() => expect(screen.getByText("网络中断，可重试续传")).toBeVisible());
    expect(screen.getByText("D:\\models\\small")).toBeVisible();
    expect(screen.getByRole("button", { name: "重试下载" })).toBeVisible();
  });
});
