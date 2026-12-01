import { WorkspaceDialog } from "../shared/WorkspaceDialog";
import { WorkspaceReadingMarksPanel } from "./WorkspaceReadingMarksPanel";

export function WorkspaceReadingMarksDialog({ open, onClose, onOpenReference, onStartReading, startReadingLabel, seriesId = null, videoId = null, returnFocusRef = null, scopeKey = "" }) {
  return <WorkspaceDialog open={open} title="摘录与书签" description="保存的选段与阅读位置，随时回看课程出处。"
    className="workspace-reading-marks-dialog max-w-3xl" bodyClassName="workspace-reading-marks-dialog-body" onClose={onClose} returnFocusRef={returnFocusRef}>
    {open ? <WorkspaceReadingMarksPanel seriesId={seriesId} videoId={videoId} onOpenReference={onOpenReference}
      onStartReading={onStartReading} startReadingLabel={startReadingLabel} scopeKey={scopeKey} /> : null}
  </WorkspaceDialog>;
}
