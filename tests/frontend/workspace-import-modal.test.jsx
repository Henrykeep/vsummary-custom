import { useState } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceImportModal } from "@src/local-features/workspace/ui/WorkspaceImportModal";

const runtime = vi.hoisted(() => ({ api: { fetchJson: vi.fn() } }));
vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => runtime }));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => { resolve = resolvePromise; reject = rejectPromise; });
  return { promise, resolve, reject };
}

const course = { courseKey: "sampling-course", title: "采样与重建课程", teacher: "张老师" };
const imported = { id: "series", title: course.title, videos: [{ id: "sampling" }] };

function properties(overrides = {}) {
  return {
    onClose: vi.fn(), onResolveSeries: vi.fn().mockResolvedValue(imported), onResolveVideo: vi.fn().mockResolvedValue(imported),
    onInitExternalCookie: vi.fn().mockResolvedValue({ configured: true }),
    onLoadChaoxingStatus: vi.fn().mockResolvedValue({ initialized: true }),
    onLoadChaoxingCourses: vi.fn().mockResolvedValue([course]), onInitChaoxing: vi.fn().mockResolvedValue({ initialized: true }),
    onCancelChaoxingInit: vi.fn().mockResolvedValue(undefined), onCancelChaoxingImport: vi.fn().mockResolvedValue({ status: "cancelled" }),
    onImportChaoxingCourse: vi.fn().mockResolvedValue(imported),
    onSelectLocalMedia: vi.fn().mockResolvedValue({ sourcePaths: ["D:\\courses\\sampling.mp4"], hardlinkAvailable: true }),
    onImportLocalSeries: vi.fn().mockResolvedValue(imported), onImportSeriesVideos: vi.fn().mockResolvedValue([imported.videos[0]]),
    onImportLocalPlaygroundVideos: vi.fn().mockResolvedValue([imported.videos[0]]), ...overrides,
  };
}

function ClosingHost({ props }) {
  const [open, setOpen] = useState(true);
  return open ? <WorkspaceImportModal {...props} onClose={() => { props.onClose(); setOpen(false); }} /> : <p>导入窗口已关闭</p>;
}

function useExternal(provider = "Bilibili") {
  fireEvent.click(screen.getByRole("button", { name: /外部来源/ }));
  if (provider !== "Bilibili") fireEvent.click(screen.getByRole("button", { name: provider }));
}

async function prepareChaoxing() {
  useExternal("ChaoXing");
  await screen.findByRole("button", { name: new RegExp(course.title) });
}

function prepareLocalTitle() {
  fireEvent.change(screen.getByPlaceholderText("例如：Agent Frameworks"), { target: { value: "采样课程" } });
}

beforeEach(() => {
  runtime.api.fetchJson.mockReset();
  runtime.api.fetchJson.mockResolvedValue(undefined);
});

describe("local import surface and operation stages", () => {
  it("uses a named modal with a constrained surface, scrollable body and fixed actions", () => {
    render(<WorkspaceImportModal {...properties()} />);
    const dialog = screen.getByRole("dialog", { name: "添加系列" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveClass("flex", "flex-col", "max-h-[calc(100dvh-2rem)]");
    expect(dialog.querySelector(".workspace-import-body")).toHaveClass("min-h-0", "overflow-y-auto");
    expect(dialog.querySelector(".workspace-import-footer")).toHaveClass("shrink-0");
    expect(screen.getByRole("button", { name: "关闭导入窗口" })).toBeInTheDocument();
  });

  it("locks source, name and storage selection while the native file picker is pending", async () => {
    const picker = deferred();
    render(<WorkspaceImportModal {...properties({ onSelectLocalMedia: vi.fn().mockReturnValue(picker.promise) })} />);
    fireEvent.click(screen.getByRole("button", { name: /未选择文件/ }));

    expect(screen.getByRole("button", { name: /本地媒体/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /外部来源/ })).toBeDisabled();
    expect(screen.getByPlaceholderText("例如：Agent Frameworks")).toBeDisabled();
    expect(screen.getByRole("button", { name: "媒体存储方式" })).toBeDisabled();
    await act(async () => picker.resolve({ sourcePaths: [], hardlinkAvailable: true }));
  });

  it("keeps complete selected paths readable and explains storage separately from file selection", async () => {
    const paths = [`D:\\courses\\${"UnbrokenMediaPath".repeat(10)}.mp4`, "D:\\other-course\\same-name.mp4"];
    render(<WorkspaceImportModal {...properties({ onSelectLocalMedia: vi.fn().mockResolvedValue({ sourcePaths: paths, hardlinkAvailable: true }) })} />);
    const picker = screen.getByRole("button", { name: /未选择文件/ });
    const name = screen.getByRole("textbox", { name: "系列名称" });
    expect(picker.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(picker).not.toHaveTextContent("共享文件内容");
    fireEvent.click(picker);
    const list = await screen.findByRole("list", { name: "已选择的媒体文件路径" });
    expect(list).toHaveAttribute("tabindex", "0");
    expect(within(list).getAllByRole("listitem").map(item => item.textContent)).toEqual(paths);
    await waitFor(() => expect(
      screen.getByText("同一分区共享文件内容；修改源文件也会影响库中视频"),
    ).toBeVisible());
  });

  it("locks the provider during cookie login and only displays the result for its provider", async () => {
    const login = deferred();
    render(<WorkspaceImportModal {...properties({ onInitExternalCookie: vi.fn().mockReturnValue(login.promise) })} />);
    useExternal();
    fireEvent.click(screen.getByRole("button", { name: "获取 Cookie" }));

    expect(screen.getByRole("button", { name: "YouTube" })).toBeDisabled();
    expect(screen.getByRole("button", { name: /本地媒体/ })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "YouTube" }));
    await act(async () => login.resolve({ configured: true }));
    expect(screen.getByText("Cookie 已写入")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "YouTube" }));
    expect(screen.queryByText("Cookie 已写入")).not.toBeInTheDocument();
  });

  it("labels login as login, never as a course import with invented progress", async () => {
    const login = deferred();
    const props = properties({ onLoadChaoxingStatus: vi.fn().mockResolvedValue({ initialized: false }), onInitChaoxing: vi.fn().mockReturnValue(login.promise) });
    render(<ClosingHost props={props} />);
    useExternal("ChaoXing");
    fireEvent.click(await screen.findByRole("button", { name: /开始登[录陆]/ }));

    expect(screen.queryByText("正在导入超星课程...")).not.toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/登录/);
    fireEvent.click(screen.getByRole("button", { name: "取消登录" }));
    await waitFor(() => expect(props.onCancelChaoxingInit).toHaveBeenCalledOnce());
    await act(async () => login.resolve({ initialized: true }));
    expect(screen.getByText("导入窗口已关闭")).toBeInTheDocument();
  });

  it("uses the same honest, bounded numeric progress for its label, bar and accessibility", async () => {
    let receive;
    const pending = deferred();
    render(<WorkspaceImportModal {...properties({ onImportChaoxingCourse: vi.fn((_courseKey, listener) => { receive = listener; return pending.promise; }) })} />);
    await prepareChaoxing();
    fireEvent.click(screen.getByRole("button", { name: "导入课程" }));
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();

    act(() => receive({ progress: 0, detail: "准备下载" }));
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "0");
    expect(screen.getByRole("progressbar").firstElementChild).toHaveStyle({ width: "0%" });
    act(() => receive({ progress: 12.7, detail: "下载当前视频" }));
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "13");
    expect(screen.getByRole("progressbar").firstElementChild).toHaveStyle({ width: "13%" });
    expect(screen.getByText("13%")).toBeInTheDocument();
    act(() => receive({ progress: Number.NaN, detail: "正在同步状态" }));
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    await act(async () => pending.resolve(imported));
  });

  it("renders one actionable error, even when loading Chaoxing status fails", async () => {
    render(<WorkspaceImportModal {...properties({ onLoadChaoxingStatus: vi.fn().mockRejectedValue(new Error("登录状态读取失败")) })} />);
    useExternal("ChaoXing");

    await screen.findByText("登录状态读取失败");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getAllByText("登录状态读取失败")).toHaveLength(1);
  });

  it("preserves a user-chosen copy mode when a later file cannot be hard-linked", async () => {
    const props = properties({ onSelectLocalMedia: vi.fn().mockResolvedValue({ sourcePaths: ["D:\\courses\\sampling.mp4"], hardlinkAvailable: false }) });
    render(<WorkspaceImportModal {...props} />);
    prepareLocalTitle();
    fireEvent.click(screen.getByRole("button", { name: "媒体存储方式" }));
    fireEvent.click(screen.getByRole("option", { name: /^复制/ }));
    fireEvent.click(screen.getByRole("button", { name: /未选择文件/ }));
    await screen.findByRole("button", { name: /sampling\.mp4/ });

    expect(screen.queryByText(/已默认选择软链接/)).not.toBeInTheDocument();
    expect(screen.queryByText("复制文件到 videos 目录。")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "导入" }));
    await waitFor(() => expect(props.onImportLocalSeries).toHaveBeenCalledExactlyOnceWith("采样课程", ["D:\\courses\\sampling.mp4"], "copy"));
  });
});

describe("import closure, late work and focus restoration", () => {
  it("discards a linked preview that arrives after the import window closes", async () => {
    const preview = deferred();
    runtime.api.fetchJson.mockImplementation((path, options) => options?.method === "POST" ? preview.promise : Promise.resolve(undefined));
    const props = properties();
    render(<ClosingHost props={props} />);
    useExternal();
    fireEvent.change(screen.getByPlaceholderText(/https:\/\/www\.bilibili\.com/), { target: { value: "https://www.bilibili.com/video/BVexample" } });
    fireEvent.click(screen.getByRole("button", { name: "解析" }));
    await waitFor(() => expect(runtime.api.fetchJson).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole("button", { name: /^取消/ }));

    await act(async () => preview.resolve({ token: "late-preview", items: [{ id: "one", title: "第一课" }, { id: "two", title: "第二课" }] }));
    await waitFor(() => expect(runtime.api.fetchJson).toHaveBeenCalledWith("/api/import/previews/late-preview", { method: "DELETE" }));
    expect(props.onResolveSeries).not.toHaveBeenCalled();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });

  it("cancels a late job exactly once without reviving a closed modal", async () => {
    let started;
    const pending = deferred();
    const props = properties({ onImportChaoxingCourse: vi.fn((_key, _receive, options) => { started = options.onTaskStarted; return pending.promise; }) });
    render(<ClosingHost props={props} />);
    await prepareChaoxing();
    fireEvent.click(screen.getByRole("button", { name: "导入课程" }));
    fireEvent.click(screen.getByRole("button", { name: "取消导入" }));
    act(() => { started({ jobId: "late-job" }); started({ jobId: "late-job" }); });
    await act(async () => pending.resolve(imported));

    expect(props.onCancelChaoxingImport).toHaveBeenCalledExactlyOnceWith("late-job");
    expect(screen.getByText("导入窗口已关闭")).toBeInTheDocument();
    expect(screen.queryByText("共 1 个视频 · 已导入")).not.toBeInTheDocument();
  });

  it("returns selection cancellation to the outer submit after preview cleanup", async () => {
    runtime.api.fetchJson.mockImplementation((_path, options) => Promise.resolve(options?.method === "POST" ? { token: "selected-preview", items: [{ id: "one", title: "第一课" }, { id: "two", title: "第二课" }] } : undefined));
    const props = properties();
    render(<WorkspaceImportModal {...props} />);
    useExternal();
    fireEvent.change(screen.getByPlaceholderText(/https:\/\/www\.bilibili\.com/), { target: { value: "https://www.bilibili.com/video/BVexample" } });
    const submit = screen.getByRole("button", { name: "解析" });
    submit.focus();
    fireEvent.click(submit);
    const selection = await screen.findByRole("dialog", { name: "确认导入" });
    fireEvent.click(within(selection).getByRole("button", { name: "取消" }));

    await waitFor(() => expect(submit).toBeEnabled());
    await waitFor(() => expect(submit).toHaveFocus());
    expect(runtime.api.fetchJson).toHaveBeenCalledWith("/api/import/previews/selected-preview", { method: "DELETE" });
    expect(props.onResolveSeries).not.toHaveBeenCalled();
  });

  it("does not pretend an already submitted local POST can be cancelled by closing the window", async () => {
    const pending = deferred();
    const props = properties({ onImportLocalSeries: vi.fn().mockReturnValue(pending.promise) });
    render(<ClosingHost props={props} />);
    prepareLocalTitle();
    fireEvent.click(screen.getByRole("button", { name: /未选择文件/ }));
    await screen.findByRole("button", { name: /sampling\.mp4/ });
    fireEvent.click(screen.getByRole("button", { name: "导入" }));

    expect(await screen.findByText(/关闭窗口不会撤销已提交的导入/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "关闭窗口" }));
    await act(async () => pending.resolve(imported));
    expect(props.onImportLocalSeries).toHaveBeenCalledOnce();
    expect(screen.getByText("导入窗口已关闭")).toBeInTheDocument();
  });
});

describe("preserved import capabilities", () => {
  it("imports the exact multi-file selection with the original hard-link mode", async () => {
    const paths = ["D:\\courses\\first.mp4", "D:\\courses\\second.mp4", "D:\\courses\\third.mp4"];
    const props = properties({
      onSelectLocalMedia: vi.fn().mockResolvedValue({ sourcePaths: paths, hardlinkAvailable: true }),
      onImportLocalSeries: vi.fn().mockResolvedValue({ title: "采样课程", videos: [{ id: "first" }, { id: "third" }] }),
    });
    render(<WorkspaceImportModal {...props} />);
    prepareLocalTitle();
    fireEvent.click(screen.getByRole("button", { name: /未选择文件/ }));
    await screen.findByRole("button", { name: /已选择 3 个文件/ });
    fireEvent.click(screen.getByRole("button", { name: "导入" }));
    const selection = await screen.findByRole("dialog", { name: "确认导入" });
    fireEvent.click(within(selection).getByRole("checkbox", { name: "second.mp4" }));
    fireEvent.click(within(selection).getByRole("button", { name: "导入所选视频" }));

    await waitFor(() => expect(props.onImportLocalSeries).toHaveBeenCalledExactlyOnceWith("采样课程", [paths[0], paths[2]], "hardlink"));
    expect(await screen.findByText("共 2 个视频 · 已导入")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "导入" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "继续添加" })).toBeInTheDocument();
  });

  it("commits a linked preview's exact token and chosen IDs without discarding committed work", async () => {
    const props = properties();
    const linkedItems = [{ id: "one", title: "第一课" }, { id: "two", title: "第二课" }];
    runtime.api.fetchJson.mockResolvedValue({ token: "preview-token", items: linkedItems });
    render(<WorkspaceImportModal {...props} />);
    useExternal();
    fireEvent.change(screen.getByPlaceholderText("选填，留空使用原名称"), { target: { value: "  高级课程  " } });
    const url = "https://www.bilibili.com/video/BVexample";
    fireEvent.change(screen.getByPlaceholderText(/https:\/\/www\.bilibili\.com/), { target: { value: url } });
    fireEvent.click(screen.getByRole("button", { name: "解析" }));
    const selection = await screen.findByRole("dialog", { name: "确认导入" });
    fireEvent.click(within(selection).getByRole("checkbox", { name: "第一课" }));
    fireEvent.click(within(selection).getByRole("button", { name: "导入所选视频" }));

    await waitFor(() => expect(props.onResolveSeries).toHaveBeenCalledExactlyOnceWith("bilibili", url, { token: "preview-token", selectedVideoIds: ["two"] }));
    const [, request] = runtime.api.fetchJson.mock.calls[0];
    expect(JSON.parse(request.body)).toEqual({ provider: "bilibili", url, title: "高级课程" });
    expect(runtime.api.fetchJson.mock.calls.some(([, options]) => options?.method === "DELETE")).toBe(false);
  });

  it.each(["series-video", "playground"])("keeps the %s local import callback and target intact", async (mode) => {
    const props = properties({ mode, targetSeriesId: "target-series", targetSeriesTitle: "目标课程" });
    render(<WorkspaceImportModal {...props} />);
    fireEvent.click(screen.getByRole("button", { name: /未选择文件/ }));
    await screen.findByRole("button", { name: /sampling\.mp4/ });
    fireEvent.click(screen.getByRole("button", { name: "导入" }));

    if (mode === "series-video") await waitFor(() => expect(props.onImportSeriesVideos).toHaveBeenCalledExactlyOnceWith("target-series", ["D:\\courses\\sampling.mp4"]));
    else await waitFor(() => expect(props.onImportLocalPlaygroundVideos).toHaveBeenCalledExactlyOnceWith(["D:\\courses\\sampling.mp4"]));
    expect(props.onImportLocalSeries).not.toHaveBeenCalled();
  });

  it("cleans an empty linked preview and shows a single retryable error", async () => {
    runtime.api.fetchJson.mockImplementation((_path, options) => Promise.resolve(options?.method === "POST" ? { token: "empty-preview", items: [] } : undefined));
    const props = properties();
    render(<WorkspaceImportModal {...props} />);
    useExternal();
    fireEvent.change(screen.getByPlaceholderText(/https:\/\/www\.bilibili\.com/), { target: { value: "https://www.bilibili.com/video/BVexample" } });
    fireEvent.click(screen.getByRole("button", { name: "解析" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("没有找到可导入的视频");
    expect(runtime.api.fetchJson).toHaveBeenCalledWith("/api/import/previews/empty-preview", { method: "DELETE" });
    expect(props.onResolveSeries).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "解析" })).toBeEnabled();
  });

  it("distinguishes a completed import from a failed library refresh", async () => {
    let receive;
    const pending = deferred();
    render(<WorkspaceImportModal {...properties({ onImportChaoxingCourse: vi.fn((_key, listener) => { receive = listener; return pending.promise; }) })} />);
    await prepareChaoxing();
    fireEvent.click(screen.getByRole("button", { name: "导入课程" }));
    act(() => receive({ status: "completed", progress: 100 }));
    await act(async () => pending.reject(new Error("课程列表暂不可用")));

    expect(screen.getByRole("alert")).toHaveTextContent("课程列表暂不可用");
    expect(screen.getByText(/后台导入已完成/)).toBeInTheDocument();
  });

  it("offers the exact newly imported course without importing it again", async () => {
    const props = properties({ onOpenImportedContent: vi.fn() });
    render(<WorkspaceImportModal {...props} />);
    await prepareChaoxing();
    fireEvent.click(screen.getByRole("button", { name: "导入课程" }));
    fireEvent.click(await screen.findByRole("button", { name: "打开刚导入的课程" }));
    expect(props.onOpenImportedContent).toHaveBeenCalledExactlyOnceWith({ seriesId: "series" });
    expect(props.onImportChaoxingCourse).toHaveBeenCalledTimes(1);
  });

  it("keeps the imported target when navigation is declined and names its original series", async () => {
    const props = properties({ onOpenImportedContent: vi.fn().mockReturnValue(false) });
    render(<WorkspaceImportModal mode="series-video" targetSeriesId="existing-course" {...props} />);
    fireEvent.click(screen.getByRole("button", { name: /未选择文件/ }));
    await screen.findByText("sampling.mp4");
    fireEvent.click(screen.getByRole("button", { name: "导入", exact: true }));
    fireEvent.click(await screen.findByRole("button", { name: "打开刚导入的视频" }));
    expect(props.onOpenImportedContent).toHaveBeenCalledExactlyOnceWith({ seriesId: "existing-course", videoId: "sampling" });
    expect(props.onClose).not.toHaveBeenCalled();
    expect(props.onImportSeriesVideos).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "打开刚导入的视频" })).toBeVisible();
  });
});
