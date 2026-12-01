import { lazy, Suspense, useRef, useState } from "react";
import { Download, MoreHorizontal, Settings2 } from "lucide-react";

import { WorkspaceOverflowMenu } from "./WorkspaceOverflowMenu";

const WorkspaceNativeSubtitleSettings = lazy(() =>
  import("../WorkspaceNativeSubtitleSettings").then((module) => ({
    default: module.WorkspaceNativeSubtitleSettings,
  })),
);

export function WorkspaceLearningActionsMenu({ exportActions = [], subtitleSettings = null }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [subtitleOpen, setSubtitleOpen] = useState(false);
  const triggerRef = useRef(null);

  if (exportActions.length === 0 && !subtitleSettings) {
    return null;
  }

  return (
    <>
      <WorkspaceOverflowMenu
        open={menuOpen}
        onOpenChange={setMenuOpen}
        label="更多课程操作"
        menuLabel="更多课程操作"
        placement="bottom"
        menuClassName="w-52"
        triggerRef={triggerRef}
        triggerClassName="workspace-learning-menu-trigger"
        triggerContent={<MoreHorizontal size={17} strokeWidth={1.7} />}
      >
        {exportActions.length ? (
          <div role="group" aria-label="导出当前内容">
            <p className="workspace-learning-menu-label">导出</p>
            {exportActions.map((action) => action.enabled ? (
              <a
                key={action.href}
                href={action.href}
                download
                role="menuitem"
                onClick={() => setMenuOpen(false)}
                className="workspace-learning-menu-item"
              >
                <Download size={15} aria-hidden="true" />
                {action.label ?? "导出 MD"}
              </a>
            ) : (
              <button
                key={action.href}
                type="button"
                disabled
                role="menuitem"
                title={action.disabledReason ?? "当前内容不可导出"}
                className="workspace-learning-menu-item is-disabled"
              >
                <Download size={15} aria-hidden="true" />
                {action.label ?? "导出 MD"}
              </button>
            ))}
          </div>
        ) : null}
        {subtitleSettings ? (
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMenuOpen(false);
              setSubtitleOpen(true);
            }}
            className="workspace-learning-menu-item"
          >
            <Settings2 size={15} aria-hidden="true" />
            字幕设置
          </button>
        ) : null}
      </WorkspaceOverflowMenu>
      {subtitleSettings && subtitleOpen ? (
        <Suspense fallback={null}>
          <WorkspaceNativeSubtitleSettings
            {...subtitleSettings}
            hideTrigger
            open={subtitleOpen}
            onOpenChange={setSubtitleOpen}
            anchorRef={triggerRef}
          />
        </Suspense>
      ) : null}
    </>
  );
}
