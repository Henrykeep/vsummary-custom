import { Bookmark, CircleHelp, Settings2 } from "lucide-react";
import { WorkspaceLearningProgress } from "./WorkspaceLearningProgress";
import "./workspaceReadingToolbar.css";

export function WorkspaceReadingToolbar({ learning, selectionState, onRetryContent, onOpenGuide, guideOpen = false, onOpenMarks, onOpenPreferences, preferencesTrigger, footer = false }) {
  return <div data-reading-ui className={footer ? "workspace-reading-toolbar workspace-reading-toolbar--footer" : "workspace-reading-toolbar"}>
    <WorkspaceLearningProgress learning={learning} onReloadContent={onRetryContent}>
      <div className="workspace-reading-actions" role="group" aria-label="阅读操作">
        {onOpenMarks ? <button type="button" aria-label="摘录与书签" onClick={onOpenMarks}><Bookmark size={14} aria-hidden="true" />摘录</button> : null}
        <button ref={preferencesTrigger} type="button" onClick={onOpenPreferences}><Settings2 size={14} aria-hidden="true" />阅读设置</button>
        <button type="button" aria-label="第一次摘录？带我保存一次" aria-expanded={guideOpen} title="摘录帮助：带我保存一次" onClick={onOpenGuide}><CircleHelp size={15} aria-hidden="true" /></button>
      </div>
    </WorkspaceLearningProgress>
    {selectionState.noticeKind === "question" && selectionState.notice ? <p role="status" className="workspace-reading-toolbar-notice">{selectionState.notice}</p> : null}
    {!selectionState.selection && selectionState.error ? <p role="alert" className="workspace-reading-toolbar-error">{selectionState.error}</p> : null}
  </div>;
}
