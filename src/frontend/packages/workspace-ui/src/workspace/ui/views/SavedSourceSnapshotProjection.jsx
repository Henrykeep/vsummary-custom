import { useMemo, useState } from "react";
import { projectSavedSourceSnapshot } from "../../model/savedSourceProjection";
import { WorkspaceDisclosure } from "../shared/WorkspaceDisclosure";
import "./savedSourceSnapshotProjection.css";

export function SavedSourceSnapshotProjection({
  label = "完整来源快照",
  sourceSnapshot,
  referenceVisible = false,
  practiceTitle = "",
  className = "mt-3",
}) {
  const [open, setOpen] = useState(false);
  const [rawOpen, setRawOpen] = useState(false);

  const projection = useMemo(
    () => projectSavedSourceSnapshot(sourceSnapshot, { referenceVisible, fallbackCourseTitle: practiceTitle }),
    [sourceSnapshot, referenceVisible, practiceTitle]
  );

  // Strict unanswered / hidden-reference boundary: never render anything when masked.
  if (!referenceVisible || !projection) return null;

  const handleOpenChange = (nextOpen) => {
    setOpen(nextOpen);
    if (!nextOpen) setRawOpen(false);
  };

  const versionDetailParts = [];
  if (projection.transcriptVersion !== null) {
    versionDetailParts.push(`字幕版本 ${projection.transcriptVersion}`);
  } else if (projection.contentVersion !== null && projection.contentVersion !== projection.sourceVersion) {
    versionDetailParts.push(`内容版本 ${projection.contentVersion}`);
  }
  const versionSubText = versionDetailParts.join(" · ");

  return (
    <WorkspaceDisclosure label={label} open={open} onOpenChange={handleOpenChange} className={className}>
      {open ? (
        <div className="saved-source-projection" data-testid="saved-source-projection">
          <dl className="saved-source-projection-meta" aria-label="保存时原文元信息">
            <div className="saved-source-projection-meta-item">
              <dt className="saved-source-projection-meta-label">保存时课名</dt>
              <dd className="saved-source-projection-meta-value" data-testid="saved-source-course-title">
                {projection.seriesTitle ? `${projection.seriesTitle} · ` : ""}
                {projection.courseTitle ?? "未记录课名"}
              </dd>
              {projection.courseTitleSource === "practice_fallback" ? (
                <span className="saved-source-projection-meta-sub">快照未单独含课名，沿用当时练习标题</span>
              ) : null}
            </div>

            <div className="saved-source-projection-meta-item">
              <dt className="saved-source-projection-meta-label">来源版本</dt>
              <dd className="saved-source-projection-meta-value tabular-nums" data-testid="saved-source-version">
                {projection.sourceVersion !== null ? `来源版本 ${projection.sourceVersion}` : "未记录版本"}
              </dd>
              {versionSubText ? (
                <span className="saved-source-projection-meta-sub tabular-nums">{versionSubText}</span>
              ) : null}
            </div>

            <div className="saved-source-projection-meta-item">
              <dt className="saved-source-projection-meta-label">时间定位</dt>
              <dd className="saved-source-projection-meta-value tabular-nums" data-testid="saved-source-time-range">
                {projection.timeRange ? projection.timeRange.label : "未记录时间定位"}
              </dd>
              <span className="saved-source-projection-meta-sub">
                {projection.timeRange
                  ? (projection.rangeIncludesBoundarySegments ? "只读定位 · 含边界段落" : "只读定位 · 不跳转到最新正文")
                  : "快照未附带起止时间"}
              </span>
            </div>
          </dl>

          <p className="saved-source-projection-note">
            以下为保存核对记录时冻结的原文投影（共 {projection.segmentCount} 段），仅用于核对当时依据；不改动快照原字节，也不会跳转到当前最新正文。
          </p>

          {projection.degraded ? (
            <p className="saved-source-projection-empty" role="status" data-testid="saved-source-degraded">
              快照未包含可阅读的原文段落，可展开下方「查看原始记录」核对完整字段。
            </p>
          ) : (
            <ol className="saved-source-projection-segments" aria-label="保存时的原段落">
              {projection.segments.map((segment) => (
                <li key={segment.key} className="saved-source-projection-segment" data-testid="saved-source-segment">
                  <div className="saved-source-projection-segment-head">
                    <span className="saved-source-projection-segment-ordinal">
                      段落 {String(segment.index).padStart(2, "0")}
                    </span>
                    <span className="saved-source-projection-segment-time">
                      {segment.timeLabel ?? "未记录时间"}
                    </span>
                  </div>
                  <p className="saved-source-projection-segment-text">{segment.text}</p>
                </li>
              ))}
            </ol>
          )}

          {projection.skippedSegmentCount > 0 ? (
            <p className="saved-source-projection-note" role="status">
              另有 {projection.skippedSegmentCount} 条非文本片段未投影，可在下方「查看原始记录」中核对原样字段。
            </p>
          ) : null}

          <WorkspaceDisclosure
            label="查看原始记录"
            open={rawOpen}
            onOpenChange={setRawOpen}
            className="saved-source-projection-raw-disclosure"
          >
            {rawOpen ? (
              <pre data-testid="saved-source-raw-json" className="saved-source-projection-raw-json">
                {JSON.stringify(sourceSnapshot, null, 2)}
              </pre>
            ) : null}
          </WorkspaceDisclosure>
        </div>
      ) : null}
    </WorkspaceDisclosure>
  );
}
