import {
  BookOpenText,
  MessageSquare,
  Settings2,
  PanelLeftClose,
  PanelLeftOpen,
  BarChart3,
  Search,
  ListTodo,
  BookMarked,
  CalendarClock,
  ClipboardCheck,
  MessageSquareText,
  MoreHorizontal,
} from "lucide-react";
import { useId, useRef, useState } from "react";
import "./workspaceLibraryPanel.css";
import { getCourseDisplayTitle } from "./shared/courseDisplayTitle";
import { WorkspaceOverflowMenu } from "./shared/WorkspaceOverflowMenu";

export function WorkspaceToolbar({
  activeSeries,
  onEnterLibraryHome,
  settingsOpen,
  onToggleSettingsPanel,
  isSidebarOpen,
  onToggleSidebar,
  onToggleChatDrawer,
  chatDrawerOpen = false,
  assistantButtonRef = null,
  onOpenUsagePage,
  onOpenSearch,
  onOpenTasks,
  onOpenReviews,
  onOpenReadingMarks,
  onOpenPracticeIssues,
  onOpenLearningEvidence,
  toolbarExtras,
  toolbarTrailing,
  toolbarButtons,
  brand,
}) {
  const [appMenuOpen, setAppMenuOpen] = useState(false);
  const menuIdentity = useId();
  const appMenuTrigger = useRef(null);
  const runMenuAction = action => {
    setAppMenuOpen(false);
    appMenuTrigger.current?.focus();
    action();
  };
  const hasLearningMenu = Boolean(onOpenReviews || onOpenReadingMarks || onOpenPracticeIssues || onOpenLearningEvidence);
  const hasAppMenu = hasLearningMenu || Boolean(onOpenTasks || onOpenUsagePage || onToggleSettingsPanel);
  const productIdentity = brand ?? (
    <>
      <span className="workspace-product-symbol" aria-hidden="true"><BookOpenText size={16} strokeWidth={1.65} /></span>
      <span className="workspace-product-name">VSummary</span>
    </>
  );

  return (
    <header className="workspace-toolbar-surface workspace-app-toolbar workspace-course-toolbar sticky top-0 z-20 flex h-14 shrink-0 items-center justify-between gap-2 border-b border-line-soft px-4 md:px-6" data-has-course={Boolean(activeSeries)}>
      <div className="workspace-product-group">
        {onToggleSidebar ? (
          <button
            type="button"
            onClick={onToggleSidebar}
            className="workspace-toolbar-sidebar-toggle workspace-toolbar-action flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-subtle transition-colors hover:bg-soft/80 hover:text-strong lg:h-8 lg:w-8"
            aria-label={isSidebarOpen ? "收起视频列表" : "展开视频列表"}
            aria-expanded={isSidebarOpen}
          >
            {isSidebarOpen ? <PanelLeftClose size={16} strokeWidth={1.6} /> : <PanelLeftOpen size={16} strokeWidth={1.6} />}
          </button>
        ) : null}

        {onEnterLibraryHome ? (
          <button type="button" onClick={onEnterLibraryHome} aria-label="回到首页" title="回到课程库" className="workspace-product-home">
            {productIdentity}
          </button>
        ) : <div className="workspace-product-home">{productIdentity}</div>}
        {activeSeries && !isSidebarOpen ? (
          <div className="workspace-toolbar-context" aria-label="当前课程">
            <span className="workspace-toolbar-context-sep" aria-hidden="true">/</span>
            <span className="workspace-toolbar-context-title" title={activeSeries.title}>{getCourseDisplayTitle(activeSeries).title}</span>
          </div>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {toolbarExtras}
        {onOpenSearch ? <button type="button" className="workspace-toolbar-action workspace-toolbar-labeled-action inline-flex h-9 w-9 items-center justify-center rounded-lg text-subtle transition-colors hover:bg-soft/80 hover:text-strong lg:h-8 lg:w-8" onClick={onOpenSearch} title="查找课程内容（Ctrl / ⌘ K）" aria-label="查找课程内容"><Search size={16} strokeWidth={1.6} /><span className="workspace-toolbar-action-label">查找</span></button> : null}
        {onToggleChatDrawer ? (
          <button
            ref={assistantButtonRef}
            type="button"
            className={`workspace-toolbar-action workspace-toolbar-labeled-action inline-flex h-9 w-9 items-center justify-center rounded-lg transition-colors lg:h-8 lg:w-8 ${chatDrawerOpen ? "bg-surface text-strong " : "text-subtle hover:bg-soft/80 hover:text-strong"}`}
            onClick={onToggleChatDrawer}
            title={toolbarButtons?.assistant?.label ?? "打开分析助手"}
            aria-label={toolbarButtons?.assistant?.label ?? "打开分析助手"}
            aria-expanded={chatDrawerOpen}
            aria-controls="workspace-chat-drawer"
            aria-haspopup="dialog"
          >
            {toolbarButtons?.assistant?.icon ?? <MessageSquare size={16} strokeWidth={1.6} />}
            <span className="workspace-toolbar-action-label">对话</span>
          </button>
        ) : null}
        {/* Host items that belong after the assistant button (renderToolbar items go before it). */}
        {toolbarTrailing}
        {onToggleSettingsPanel ? <button type="button" aria-label={toolbarButtons?.settings?.label ?? "设置"}
          title={toolbarButtons?.settings?.label ?? "设置"} aria-expanded={Boolean(settingsOpen)}
          className={`workspace-toolbar-action workspace-toolbar-labeled-action inline-flex h-9 w-9 items-center justify-center rounded-lg transition-colors lg:h-8 lg:w-8 ${settingsOpen ? "bg-surface text-strong " : "text-subtle hover:bg-soft/80 hover:text-strong"}`}
          onClick={(event) => { event.currentTarget.focus(); onToggleSettingsPanel(); }}>
          {toolbarButtons?.settings?.icon ?? <Settings2 size={16} aria-hidden="true" />}
          <span className="workspace-toolbar-action-label">{toolbarButtons?.settings?.label ?? "设置"}</span>
        </button> : null}
        {hasAppMenu ? (
          <WorkspaceOverflowMenu
            open={appMenuOpen}
            onOpenChange={setAppMenuOpen}
            label="更多应用操作"
            placement="bottom"
            menuClassName="workspace-toolbar-app-menu"
            triggerRef={appMenuTrigger}
            triggerContent={<MoreHorizontal size={16} strokeWidth={1.6} />}
            triggerClassName={`workspace-toolbar-action inline-flex h-9 w-9 items-center justify-center rounded-lg transition-colors lg:h-8 lg:w-8 ${settingsOpen ? "bg-surface text-strong " : "text-subtle hover:bg-soft/80 hover:text-strong"}`}
          >
            {hasLearningMenu ? (
              <div role="group" aria-label="学习记录与复习">
                <p className="workspace-toolbar-menu-label">学习记录</p>
                {onOpenReviews ? <button type="button" role="menuitem" className="workspace-toolbar-menu-item workspace-toolbar-menu-feature"
                  aria-label="复习安排" aria-describedby={`${menuIdentity}-reviews`} onClick={() => runMenuAction(onOpenReviews)}>
                  <CalendarClock size={17} aria-hidden="true" /><span><span>复习安排</span><small id={`${menuIdentity}-reviews`}>回顾薄弱点，安排下次练习</small></span></button> : null}
                {onOpenReadingMarks ? <button type="button" role="menuitem" className="workspace-toolbar-menu-item workspace-toolbar-menu-feature"
                  aria-label="摘录与书签" aria-describedby={`${menuIdentity}-marks`} onClick={() => runMenuAction(onOpenReadingMarks)}>
                  <BookMarked size={17} aria-hidden="true" /><span><span>摘录与书签</span><small id={`${menuIdentity}-marks`}>保存重点，随时回到原文</small></span></button> : null}
                {onOpenPracticeIssues ? <button type="button" role="menuitem" className="workspace-toolbar-menu-item workspace-toolbar-menu-feature"
                  aria-label="练习疑问" aria-describedby={`${menuIdentity}-issues`} onClick={() => runMenuAction(onOpenPracticeIssues)}>
                  <MessageSquareText size={17} aria-hidden="true" /><span><span>练习疑问</span><small id={`${menuIdentity}-issues`}>记录题目或反馈疑问，回看依据</small></span></button> : null}
                {onOpenLearningEvidence ? <button type="button" role="menuitem" className="workspace-toolbar-menu-item workspace-toolbar-menu-feature"
                  aria-label="学习证据" aria-describedby={`${menuIdentity}-evidence`} onClick={() => runMenuAction(onOpenLearningEvidence)}>
                  <ClipboardCheck size={17} aria-hidden="true" /><span><span>学习证据</span><small id={`${menuIdentity}-evidence`}>按课程查看知识目标状态与原始依据</small></span></button> : null}
              </div>
            ) : null}
            {hasLearningMenu && (onOpenTasks || onOpenUsagePage || onToggleSettingsPanel) ? <div className="my-1 h-px bg-line/70" role="presentation" /> : null}
            {onOpenTasks ? <button type="button" role="menuitem" className="workspace-toolbar-menu-item workspace-toolbar-menu-feature"
              aria-label="下载与生成任务" aria-describedby={`${menuIdentity}-tasks`} onClick={() => runMenuAction(onOpenTasks)}>
              <ListTodo size={17} aria-hidden="true" /><span><span>下载与生成任务</span><small id={`${menuIdentity}-tasks`}>查看进度、失败原因和完成结果</small></span></button> : null}
            {onOpenUsagePage ? <button type="button" role="menuitem" className="workspace-toolbar-menu-item" onClick={() => runMenuAction(onOpenUsagePage)}>{toolbarButtons?.usage?.icon ?? <BarChart3 size={15} aria-hidden="true" />}{toolbarButtons?.usage?.text ?? "用量统计"}</button> : null}
            {onToggleSettingsPanel ? <button type="button" role="menuitem" className="workspace-toolbar-menu-item" onClick={() => runMenuAction(onToggleSettingsPanel)}>{toolbarButtons?.settings?.icon ?? <Settings2 size={15} aria-hidden="true" />}{toolbarButtons?.settings?.label ?? "设置"}</button> : null}
          </WorkspaceOverflowMenu>
        ) : null}
      </div>
    </header>
  );
}
