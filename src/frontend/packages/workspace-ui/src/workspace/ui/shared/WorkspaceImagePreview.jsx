import { useRef, useState } from "react";
import { Maximize2, Minus, Plus } from "lucide-react";
import { WorkspaceDialog } from "./WorkspaceDialog";
import "./workspaceImagePreview.css";

export function WorkspaceImagePreview({ src, alt = "", onClose, returnFocusRef, onOpenSource, sourceLabel = "回看对应片段" }) {
  const [zoom, setZoom] = useState(1);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const viewportRef = useRef(null);
  const reset = () => {
    setZoom(1);
    viewportRef.current?.scrollTo?.({ top: 0, left: 0 });
  };
  return <WorkspaceDialog open title="图片预览" description={alt || "正文插图"} onClose={onClose} returnFocusRef={returnFocusRef}
    className="workspace-image-preview-dialog" bodyClassName="workspace-image-preview-body" closeLabel="关闭图片预览">
    <div data-reading-ui className="workspace-image-preview-controls" role="group" aria-label="图片缩放">
      <button type="button" aria-label="缩小图片" disabled={failed || zoom <= 1} onClick={() => setZoom(value => Math.max(1, value - .5))}><Minus size={16} aria-hidden="true" /></button>
      <span role="status">{zoom === 1 ? "适应窗口" : `${Math.round(zoom * 100)}%`}</span>
      <button type="button" aria-label="放大图片" disabled={failed || zoom >= 3} onClick={() => setZoom(value => Math.min(3, value + .5))}><Plus size={16} aria-hidden="true" /></button>
      <button type="button" onClick={reset} disabled={failed || zoom === 1}><Maximize2 size={14} aria-hidden="true" />适应窗口</button>
    </div>
    <div ref={viewportRef} className="workspace-image-preview-viewport" tabIndex={0} aria-label="图片查看区域，可滚动查看放大后的细节">
      {failed ? <div className="workspace-image-preview-error"><p role="alert">图片暂时无法加载，原文和学习位置没有改变。</p>
        <button type="button" onClick={() => { setFailed(false); setAttempt(value => value + 1); }}>重试加载图片</button></div>
        : <div className="workspace-image-preview-canvas" style={{ width: `${zoom * 100}%`, height: `${zoom * 100}%` }}>
          <img key={attempt} src={src} alt={alt} decoding="async" draggable={false} onError={() => setFailed(true)} />
        </div>}
    </div>
    <div className="workspace-image-preview-footer"><p>放大后可滚动或触摸移动查看，按 Esc 关闭。</p>
      {onOpenSource ? <button type="button" onClick={() => { onClose(); onOpenSource(); }}>{sourceLabel}</button> : null}
    </div>
  </WorkspaceDialog>;
}
