import { useId } from "react";

function formatTime(value) {
  const seconds = Math.floor(value);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = String(seconds % 60).padStart(2, "0");
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${remainder}` : `${String(minutes).padStart(2, "0")}:${remainder}`;
}

export function MindmapNodeDetails({ node, onOpenSource, sourceNavigation = true }) {
  const headingId = useId();
  if (!node) return null;
  const validRange = Number.isFinite(node.start_seconds) && Number.isFinite(node.end_seconds)
    && node.start_seconds >= 0 && node.end_seconds > node.start_seconds;
  const canOpenSource = sourceNavigation && validRange && typeof onOpenSource === "function";
  return (
    <section className="workspace-mindmap-details" aria-labelledby={headingId}>
      <div className="workspace-mindmap-details-header">
        <h3 id={headingId}>{node.title}</h3>
        {sourceNavigation && validRange ? <span className="workspace-mindmap-source-time">{formatTime(node.start_seconds)} – {formatTime(node.end_seconds)}</span> : null}
        {canOpenSource ? <button type="button" className="workspace-mindmap-control-action" onClick={() => onOpenSource(node)}>查看对应原文</button> : null}
      </div>
      <p className="workspace-mindmap-details-summary">{node.summary?.trim() || "这个节点还没有详细解释，可以展开相关分支查看知识点。"}</p>
      {!sourceNavigation ? <p className="workspace-mindmap-source-note">系列知识点跨越多个课节，请进入对应课节查看原文。</p>
        : !validRange ? <p className="workspace-mindmap-source-note">这个知识点没有可用的原文时间定位。</p> : null}
    </section>
  );
}
