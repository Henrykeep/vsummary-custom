import { useWorkspaceRuntime } from "../../../runtime/WorkspaceProvider";
import "./workspaceReaderPreferences.css";

const CHOICES = [
  { field: "font_size", label: "正文字号", unit: "px", options: [14, 16, 18, 20, 22], labels: ["14", "16", "18", "20", "22"] },
  { field: "line_height", label: "行间距", unit: "倍", options: [1.6, 1.75, 1.88, 2.05, 2.2], labels: ["紧凑", "适中", "默认", "宽松", "更宽松"] },
  { field: "line_width_px", label: "正文行宽", unit: "px", options: [640, 768, 896], labels: ["窄", "默认", "宽"] },
];

function describe(preferences) {
  return `${preferences.font_size}px · ${preferences.line_height} 倍行距 · ${preferences.line_width_px}px 行宽`;
}

export function WorkspaceReaderPreferencesControls({ compact = false }) {
  const { readerPreferences: reader } = useWorkspaceRuntime();
  if (!reader) return <p className="text-sm text-subtle">当前连接暂不支持工作区阅读设置。</p>;
  const disabled = reader.controlsDisabled;
  return <section aria-label="阅读偏好" className={`workspace-reader-preferences ${compact ? "workspace-reader-preferences--compact" : ""}`}>
    <p className="workspace-reader-preferences-description">只调整逐字稿、AI 概括和笔记的正文，不改变导航、练习表单或原文内容。先预览，点击保存后才写入当前账号的工作区。</p>
    {!reader.scope ? <p role="status" className="workspace-reader-preferences-notice">尚未确认工作区与账号，使用默认阅读样式；此时不能保存。</p> : null}
    {reader.loading ? <p role="status" className="workspace-reader-preferences-notice">正在读取当前账号的阅读设置…</p> : null}
    {CHOICES.map((choice) => <fieldset key={choice.field} disabled={disabled} className="workspace-reader-preferences-field">
      <legend>{choice.label}<span>{reader.draft[choice.field]} {choice.unit}</span></legend>
      <div className="workspace-reader-preferences-options">
        {!choice.options.includes(reader.draft[choice.field]) ? <button type="button" aria-pressed className="workspace-reader-preferences-option" disabled>当前 {reader.draft[choice.field]}</button> : null}
        {choice.options.map((value, index) => <button key={value} type="button" aria-label={`${choice.label}：${choice.labels[index]}${choice.field === "font_size" ? "px" : ""}`}
          aria-pressed={reader.draft[choice.field] === value} className="workspace-reader-preferences-option" onClick={() => reader.change({ [choice.field]: value })}>{choice.labels[index]}</button>)}
      </div>
    </fieldset>)}
    {!compact ? <div className="workspace-reader-preferences-preview" style={{ fontSize: `${reader.applied.font_size}px`, lineHeight: reader.applied.line_height }} aria-label="正文样式预览">
      阅读时，合适的字号和行间距让目光更容易沿着一行文字移动。行宽只在空间足够时展开，小屏幕仍会自动换行。
    </div> : null}
    {reader.conflict ? <div role="alert" className="workspace-reader-preferences-conflict">
      <p>{reader.conflict.message}</p><dl><div><dt>当前保存值</dt><dd>{describe(reader.conflict.current.preferences)}</dd></div><div><dt>你的草稿</dt><dd>{describe(reader.draft)}</dd></div></dl>
      <div className="workspace-reader-preferences-actions"><button type="button" disabled={disabled} onClick={reader.useCurrent}>使用当前保存值</button><button type="button" disabled={disabled} onClick={reader.reapply}>确认以草稿重新保存</button></div>
    </div> : null}
    {reader.error ? <p role="alert" className="workspace-reader-preferences-error">{reader.error}</p> : null}
    {reader.notice ? <p role="status" className="workspace-reader-preferences-notice">{reader.notice}</p> : null}
    <div className="workspace-reader-preferences-actions">
      <button type="button" className="workspace-reader-preferences-save" disabled={disabled || !reader.dirty || Boolean(reader.conflict)} onClick={reader.save}>{reader.saving ? "正在保存…" : "保存阅读设置"}</button>
      {reader.pendingMutation ? <button type="button" disabled={reader.saving || reader.loading || !reader.ready || reader.blocked} onClick={reader.retry}>再次确认原保存</button> : null}
      <button type="button" disabled={!reader.scope || !reader.available || reader.loading || reader.saving} onClick={reader.refresh}>重新读取</button>
      {reader.dirty && !reader.conflict ? <button type="button" disabled={disabled} onClick={reader.useCurrent}>放弃预览修改</button> : null}
      <button type="button" disabled={disabled || Boolean(reader.conflict)} onClick={reader.reset}>恢复默认并保存</button>
    </div>
    <p className="workspace-reader-preferences-footnote">默认：16px · 1.88 倍行距 · 768px 行宽。不会随应用常规设置重置；读取与预览不会调用 AI。</p>
  </section>;
}
