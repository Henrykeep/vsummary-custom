import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { WorkspaceProvider } from "../../packages/workspace-ui/src/runtime/WorkspaceProvider";
import { WorkspaceReadingMarksDialog } from "../../packages/workspace-ui/src/workspace/ui/views/WorkspaceReadingMarksDialog";
import { WorkspaceReadingSelectionToolbar } from "../../packages/workspace-ui/src/workspace/ui/shared/WorkspaceReadingSelectionToolbar";
import { WorkspaceReadingSource } from "../../packages/workspace-ui/src/workspace/ui/shared/WorkspaceReadingSource";
import { WorkspaceReadingGuide } from "../../packages/workspace-ui/src/workspace/ui/shared/WorkspaceReadingGuide";
import { WorkspaceReadingToolbar } from "../../packages/workspace-ui/src/workspace/ui/shared/WorkspaceReadingToolbar";
import "../../packages/workspace-ui/src/workspace/ui/workspaceLearning.css";
import { useReadingSelection } from "../../packages/workspace-ui/src/workspace/model/useReadingSelection";
import { learningContentVersion } from "../../packages/workspace-ui/src/workspace/model/learningReadingPosition";
import { readingSourceText } from "../../packages/workspace-ui/src/workspace/model/readingSelection";
import { resolveReadingTarget } from "../../packages/workspace-ui/src/workspace/model/readingTarget";
import "../../packages/workspace-ui/src/styles.css";
import "../styles.css";

const scope = { workspace_id: "reading-fixture", actor_id: "synthetic-student" };
const seriesId = "synthetic-course", videoId = "synthetic-lesson";
const sections = [
  { anchor: "ai-summary-outline-1", title: "留下值得回看的重点", text: "摘录留下你选中的文字，也保留它来自哪一节课。读到值得记住的一两句话时，用鼠标拖选文字，再点保存摘录。你不需要新建笔记，也不需要填写标题。" },
  { anchor: "ai-summary-outline-4", title: "把记录变成下一次复习", text: "书签记住以后想回到的位置。保存后点查看已保存，就能在列表里找到这段内容；再点回看来源，会返回它原来所在的小节。记录只是复习的起点，不代表已经掌握。" },
];
const source = { title: "合成课程 · 阅读与回看", content: sections.map(section => `## ${section.title}\n${section.text}`).join("\n\n") };
const marks = new Map(), receipts = new Map(), deleted = new Set(), storageValues = new Map();
let contentVersion;
const clone = value => structuredClone(value);
const reject = (message, code = "fixture_request_rejected") => Object.assign(new Error(message), { status: 409, code });
const plain = value => value.replace(/^##\s+/gm, "").replace(/\s+/g, " ").trim();
const owned = value => value.expected_workspace_id === scope.workspace_id && value.expected_actor_id === scope.actor_id;
function record(request) {
  const timestamp = new Date().toISOString();
  return { id: request.mutation_id, series_id: seriesId, video_id: videoId, series_title: "合成课程 · 学习方法", video_title: "第一课 · 阅读与回看",
    kind: request.kind, title: request.title || request.reference.anchor_label || source.title, quote: request.quote, reference: clone(request.reference),
    version: 1, source_status: "current", current_source_version: 1, current_content_version: contentVersion, created_at: timestamp, updated_at: timestamp };
}
function filtered(query, omitted = "") {
  return [...marks.values()].filter(mark => ["series_id", "video_id", "kind"].every(field => field === omitted || !query.get(field) || mark[field] === query.get(field))
    && (omitted === "source_kind" || !query.get("source_kind") || mark.reference.source_kind === query.get("source_kind"))
    && (!query.get("q") || `${mark.title} ${mark.quote}`.includes(query.get("q"))));
}
const api = { dispose() {}, async fetchJson(path, options = {}) {
  if (options.signal?.aborted) throw new DOMException("请求已取消", "AbortError");
  const url = new URL(path, location.origin), method = options.method || "GET", videoPath = `/api/videos/${seriesId}/${videoId}`;
  if (method === "GET" && url.pathname === `${videoPath}/reading-source` && url.searchParams.get("source_kind") === "ai_summary") {
    return clone({ scope, source: { series_id: seriesId, video_id: videoId, source_kind: "ai_summary", note_id: null, source_version: 1, content_version: contentVersion, title: source.title } });
  }
  if (method === "GET" && url.pathname === "/api/learning/reading-marks") {
    const query = url.searchParams, page = Number(query.get("page") || 1), pageSize = Number(query.get("page_size") || 20);
    const items = filtered(query).sort((first, second) => second.created_at.localeCompare(first.created_at) || first.id.localeCompare(second.id));
    const courseTotal = filtered(query, "series_id").length, sourceTotal = filtered(query, "source_kind").length;
    return clone({ scope, items: items.slice((page - 1) * pageSize, page * pageSize), total: items.length, page, page_size: pageSize, has_more: page * pageSize < items.length,
      facets: { series: courseTotal ? [{ series_id: seriesId, series_title: "合成课程 · 学习方法", total: courseTotal }] : [], sources: sourceTotal ? [{ source_kind: "ai_summary", total: sourceTotal }] : [] } });
  }
  if (method === "POST" && url.pathname === `${videoPath}/reading-marks`) {
    const request = JSON.parse(options.body), reference = request.reference, receipt = JSON.stringify(request);
    if (!owned(request)) throw reject("合成账号不匹配。", "reading_scope_changed");
    if (deleted.has(request.mutation_id) || receipts.has(request.mutation_id) && receipts.get(request.mutation_id) !== receipt) throw reject("这个保存标识不可用于另一条内容。");
    if (!marks.has(request.mutation_id)) {
      if (!["excerpt", "bookmark"].includes(request.kind) || request.kind === "excerpt" && !request.quote || request.quote.length > 4000
        || reference.source_kind !== "ai_summary" || reference.source_version !== 1 || reference.content_version !== contentVersion || reference.note_id != null
        || reference.start_seconds != null || reference.end_seconds != null || !plain(source.content).includes(plain(request.quote))) throw reject("选段与合成来源不一致。", "reading_source_changed");
      marks.set(request.mutation_id, record(request)); receipts.set(request.mutation_id, receipt);
    }
    return clone({ scope, mark: marks.get(request.mutation_id) });
  }
  if (method === "DELETE" && url.pathname.startsWith(`${videoPath}/reading-marks/`)) {
    if (!owned(Object.fromEntries(url.searchParams))) throw reject("合成账号不匹配。", "reading_scope_changed");
    const identity = url.pathname.split("/").at(-1), mark = marks.get(identity);
    if (!mark && !deleted.has(identity) || mark && Number(url.searchParams.get("expected_version")) !== mark.version) throw reject("合成记录版本不匹配。");
    marks.delete(identity); deleted.add(identity); return clone({ scope, deleted_id: identity });
  }
  throw reject(`隔离夹具拒绝未实现的接口：${method} ${url.pathname}`);
} };
const host = { api, features: {}, storage: { getItem: key => storageValues.get(key) ?? null, setItem: (key, value) => storageValues.set(key, value), removeItem: key => storageValues.delete(key) } };

function ReadingFixture() {
  const containerRef = useRef(null), triggerRef = useRef(null);
  const [open, setOpen] = useState(true), [reading, setReading] = useState(false), [reference, setReference] = useState(null);
  const [guideOpen, setGuideOpen] = useState(false), [completed, setCompleted] = useState(false), [preferencesOpen, setPreferencesOpen] = useState(false);
  const selection = useReadingSelection({ api, containerRef, seriesId, videoId, enabled: reading && !open, sourceIdentity: contentVersion });
  useEffect(() => {
    if (!reading || open || !reference || !containerRef.current) return;
    const frame = requestAnimationFrame(() => {
      const target = resolveReadingTarget(containerRef.current, reference, { contentVersion });
      containerRef.current.querySelectorAll("[data-fixture-target]").forEach(element => element.removeAttribute("data-fixture-target"));
      if (target.element) { target.element.dataset.fixtureTarget = "true"; target.element.tabIndex = -1; target.element.scrollIntoView({ block: "center" }); target.element.focus({ preventScroll: true }); }
    });
    return () => cancelAnimationFrame(frame);
  }, [reading, open, reference]);
  const startReading = () => { setOpen(false); setReading(true); setGuideOpen(true); };
  return <>
    <style>{`
      body{margin:0;background:#f3eee5;color:#39362f}.fixture-frame{max-width:900px;margin:auto;padding:32px 24px 100px}
      .fixture-banner{padding:12px 16px;border:1px solid #cfbf9b;border-radius:12px;background:#f9edcf;font-size:13px;font-weight:600}
      .fixture-heading{display:flex;align-items:center;justify-content:space-between;gap:20px;margin:32px 0}.fixture-heading h1{font-family:Georgia,"Noto Serif SC",serif;font-size:30px;margin:0}
      .fixture-button{border:1px solid #c6b9a0;border-radius:10px;background:#fffaf0;padding:10px 16px;font-size:14px}.fixture-button:focus-visible{outline:2px solid #92723f;outline-offset:3px}
      .fixture-reader,.fixture-welcome{padding:32px 40px;border:1px solid #ded4c3;border-radius:20px;background:#fffaf1;box-shadow:0 14px 44px #6c593408}
      .fixture-reader h2{font-size:22px;margin:24px 0 14px}.fixture-reader p{font-size:19px;line-height:1.95;margin:0 0 24px}.fixture-caption{color:#786f60;font-size:13px;margin:12px 0 22px}
      .fixture-reader [data-fixture-target]{outline:2px solid #a58953;outline-offset:8px;border-radius:4px;background:#f9edce}.fixture-reader ::selection{background:#e7d7a8}
      .workspace-elevated-panel{background:#fffaf1}@media(max-width:600px){.fixture-frame{padding:20px 16px 100px}.fixture-reader,.fixture-welcome{padding:22px}.fixture-heading h1{font-size:24px}}
    `}</style>
    <main className="fixture-frame">
      <p className="fixture-banner">摘录交互验收 · 合成资料，不写入真实课程</p>
      <header className="fixture-heading"><h1>读一段，留下一个重点</h1><button ref={triggerRef} type="button" className="fixture-button" onClick={() => setOpen(true)}>摘录与书签</button></header>
      {!reading ? <section className="fixture-welcome"><p>这是独立的阅读练习。先从空列表里的引导进入课程，再用鼠标选中正文。</p><button type="button" className="fixture-button" onClick={startReading}>打开合成课程</button></section> : <>
        <WorkspaceReadingToolbar learning={{ enabled: true, ready: true, progress: { last_studied_at: "2026-11-23T00:00:00Z", completed }, setCompleted, save() {} }} selectionState={selection}
          guideOpen={guideOpen} onOpenGuide={() => setGuideOpen(value => !value)} onOpenMarks={() => setOpen(true)} onOpenPreferences={() => setPreferencesOpen(value => !value)} />
        {preferencesOpen ? <p role="status">合成夹具不更改真实阅读设置。</p> : null}
        <p className="fixture-caption" role="status">{reference ? `已回到「${reference.anchorLabel || source.title}」的合成原文位置。` : "用鼠标拖选下面任意一句话，等出处确认后点「保存摘录」。"}</p>
        <article ref={containerRef} className="fixture-reader" aria-label="合成课程阅读区">
          {guideOpen ? <WorkspaceReadingGuide containerRef={containerRef} selectionState={selection} toolId="ai-summary" onClose={() => setGuideOpen(false)} onOpenReadingMarks={() => { setGuideOpen(false); selection.dismissNotice(); setOpen(true); }} /> : null}
          <WorkspaceReadingSource sourceKind="ai_summary" source={source}>
            <div data-learning-document>{sections.map((section, index) => <section key={section.anchor} data-reading-anchor={section.anchor} data-reading-anchor-label={section.title} data-reading-ordinal={index}>
              <h2 id={section.anchor} data-reading-text>{section.title}</h2><p data-reading-text>{section.text}</p>
            </section>)}</div>
          </WorkspaceReadingSource>
        </article>
      </>}
      <p className="fixture-caption">所有记录只在本页内存中。刷新即重置；没有正式接口、AI 调用或磁盘导出。</p>
    </main>
    <WorkspaceReadingSelectionToolbar selectionState={selection} canPrepareQuestion={false} onOpenReadingMarks={() => setOpen(true)} />
    <WorkspaceReadingMarksDialog open={open} onClose={() => setOpen(false)} onStartReading={startReading} startReadingLabel="去合成课程里选一段"
      onOpenReference={next => { setReference(next); setOpen(false); setReading(true); setGuideOpen(false); }} returnFocusRef={triggerRef} scopeKey="synthetic-reading-fixture" />
  </>;
}

async function mount() {
  contentVersion = await learningContentVersion(readingSourceText("ai_summary", source));
  if (new URLSearchParams(location.search).get("scenario") === "saved") {
    sections.forEach((section, index) => {
      const request = { mutation_id: `90000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`, kind: index ? "bookmark" : "excerpt", title: section.title, quote: index ? "" : section.text,
        reference: { source_kind: "ai_summary", note_id: null, source_version: 1, content_version: contentVersion, anchor: section.anchor, anchor_label: section.title, ordinal: index, start_seconds: null, end_seconds: null } };
      marks.set(request.mutation_id, record(request));
    });
  }
  globalThis.fetch = async () => { throw reject("隔离夹具禁止真实网络请求。"); };
  createRoot(document.getElementById("root")).render(<WorkspaceProvider host={host}><ReadingFixture /></WorkspaceProvider>);
}
mount().catch(() => { document.getElementById("root").textContent = "合成夹具未能校验正文，请使用本机安全地址打开；未连接任何真实服务。"; });
