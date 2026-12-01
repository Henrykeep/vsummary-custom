import { lazy, Suspense, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFocusTrap } from "@workspace/shared/lib/useFocusTrap";
import { WorkspaceDialog } from "@workspace/workspace/ui/shared/WorkspaceDialog";
import { WorkspaceConfirmDialog } from "@workspace/workspace/ui/shared/WorkspaceConfirmDialog";

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(function () {
    return this.hidden || this.closest("[hidden]") ? null : this.parentElement;
  });
});

afterEach(() => vi.restoreAllMocks());

function ContainerTrap() {
  const [open, setOpen] = useState(false);
  const panelRef = useRef(null);
  useFocusTrap(panelRef, open, { focusFirstField: false });
  return <>
    <button onClick={() => setOpen(true)}>打开容器</button>
    {open ? <div ref={panelRef} role="dialog" aria-label="容器弹窗">
      <button>第一项</button><button>最后一项</button>
    </div> : null}
  </>;
}

function NestedDialogs({ pending = false, initialOpen = false, onParentClose = () => {}, onChildClose = () => {} }) {
  const [parentOpen, setParentOpen] = useState(initialOpen);
  const [childOpen, setChildOpen] = useState(initialOpen);
  return <>
    <button onClick={() => setParentOpen(true)}>打开父层</button>
    <WorkspaceDialog open={parentOpen} title="父层" onClose={() => { onParentClose(); setParentOpen(false); }}>
      <button onClick={() => setChildOpen(true)}>打开子层</button>
      <button>父层最后一项</button>
      <WorkspaceConfirmDialog open={childOpen} title="子层" pending={pending}
        onCancel={() => { onChildClose(); setChildOpen(false); }} onConfirm={() => {}} />
    </WorkspaceDialog>
  </>;
}

function PersistentTrapStack() {
  const [parentOpen, setParentOpen] = useState(false);
  const [childOpen, setChildOpen] = useState(false);
  const parentRef = useRef(null);
  const childRef = useRef(null);
  useFocusTrap(parentRef, parentOpen, { focusFirstField: false });
  useFocusTrap(childRef, childOpen, { focusFirstField: false });
  return <>
    <button onClick={() => setParentOpen(true)}>外层入口</button>
    <div ref={parentRef} role="dialog" aria-label="保留父容器">
      <button onClick={() => setChildOpen(true)}>子层入口</button>
      <button onClick={() => setParentOpen(false)}>关闭父层</button>
    </div>
    {createPortal(<div ref={childRef} role="dialog" aria-label="保留子容器">
      <button onClick={() => setChildOpen(false)}>关闭子层</button>
    </div>, document.body)}
  </>;
}

function DisabledReturnTarget() {
  const [childOpen, setChildOpen] = useState(false);
  const [disabled, setDisabled] = useState(false);
  const returnFocusRef = useRef(null);
  return <WorkspaceDialog open title="回焦父层" showClose={false}>
    <button ref={returnFocusRef} disabled={disabled} onClick={() => setChildOpen(true)}>待禁用入口</button>
    <button>父层可用控件</button>
    <WorkspaceDialog open={childOpen} title="回焦子层" returnFocusRef={returnFocusRef}
      onClose={() => { setDisabled(true); setChildOpen(false); }} />
  </WorkspaceDialog>;
}

function AutoFocusDialog() {
  const [open, setOpen] = useState(false);
  return <>
    <button onClick={() => setOpen(true)}>自动聚焦弹窗入口</button>
    <WorkspaceDialog open={open} title="自动聚焦表单" onClose={() => setOpen(false)}>
      <input autoFocus aria-label="自动聚焦输入" />
    </WorkspaceDialog>
  </>;
}

function UnavailableActionDialog({ removeAction = false }) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState(false);
  return <>
    <button onClick={() => setOpen(true)}>打开保存弹窗</button>
    <button onClick={() => setSaved(true)}>外部更新状态</button>
    <WorkspaceDialog open={open} title="保存后键盘可达" onClose={() => setOpen(false)}>
      {removeAction && saved ? <p>保存已确认</p> : <button disabled={saved} onClick={() => setSaved(true)}>保存动作</button>}
    </WorkspaceDialog>
  </>;
}

function UnavailableContainerTrap({ hidden = false, detached = false }) {
  const containerRef = useRef(null);
  useFocusTrap(containerRef, true);
  return detached ? null : <div ref={containerRef} role="dialog" aria-label="可见性边界" hidden={hidden}>
    <button>原有聚焦动作</button>
  </div>;
}

function ChildOpensAfterDisablingTrigger() {
  const [childOpen, setChildOpen] = useState(false);
  return <WorkspaceDialog open title="旧观察者父层" showClose={false}>
    <button disabled={childOpen} onClick={() => setChildOpen(true)}>禁用后打开子层</button>
    <button>父层备用动作</button>
    <WorkspaceDialog open={childOpen} title="新顶层弹窗" onClose={() => setChildOpen(false)}>
      <input aria-label="子层输入" />
    </WorkspaceDialog>
  </WorkspaceDialog>;
}

function LazyDialog({ content: Content }) {
  const [open, setOpen] = useState(false);
  return <>
    <button onClick={() => setOpen(true)}>懒加载弹窗入口</button>
    {open && <Suspense fallback={<WorkspaceDialog open title="正在加载弹窗" onClose={() => setOpen(false)} />}>
      <Content onClose={() => setOpen(false)} />
    </Suspense>}
  </>;
}

function LazyContainerTrap({ content: Content }) {
  const [open, setOpen] = useState(false);
  const panelRef = useRef(null);
  useFocusTrap(panelRef, open, { focusFirstField: false });
  return <>
    <button onClick={() => setOpen(true)}>懒加载容器入口</button>
    {open && <div ref={panelRef} role="dialog" aria-label="懒加载容器"
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); setOpen(false); } }}>
      <Suspense fallback={<p role="status">正在读取设置</p>}><Content /></Suspense>
    </div>}
  </>;
}

function deferredComponent(component) {
  let resolve;
  const promise = new Promise((next) => { resolve = next; });
  return { component: lazy(() => promise), resolve: () => resolve({ default: component }) };
}

describe("shared modal focus ownership", () => {
  it("wraps reverse Tab from the initially focused container to its last control", () => {
    render(<ContainerTrap />);
    fireEvent.click(screen.getByRole("button", { name: "打开容器" }));
    const panel = screen.getByRole("dialog");
    expect(panel).toHaveFocus();
    fireEvent.keyDown(panel, { key: "Tab", shiftKey: true });
    expect(screen.getByRole("button", { name: "最后一项" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement, { key: "Tab" });
    expect(screen.getByRole("button", { name: "第一项" })).toHaveFocus();
  });

  it("restores the outside trigger even when React autoFocus runs before trap activation", () => {
    render(<AutoFocusDialog />);
    const trigger = screen.getByRole("button", { name: "自动聚焦弹窗入口" });
    trigger.focus();
    fireEvent.click(trigger);
    expect(screen.getByRole("textbox", { name: "自动聚焦输入" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement, { key: "Escape" });
    expect(trigger).toHaveFocus();
  });

  it.each([false, true])("recovers dialog keyboard focus after its focused action becomes unavailable (removed: %s)", async (removeAction) => {
    render(<UnavailableActionDialog removeAction={removeAction} />);
    const trigger = screen.getByRole("button", { name: "打开保存弹窗" });
    trigger.focus();
    fireEvent.click(trigger);
    const action = screen.getByRole("button", { name: "保存动作" });
    action.focus();
    fireEvent.click(action);
    if (document.activeElement === action) action.blur();
    const dialog = screen.getByRole("dialog", { name: "保存后键盘可达" });
    await waitFor(() => expect(dialog).toHaveFocus());
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(trigger).toHaveFocus();
  });

  it("does not reclaim deliberately external focus when a former action becomes unavailable", async () => {
    render(<UnavailableActionDialog />);
    fireEvent.click(screen.getByRole("button", { name: "打开保存弹窗" }));
    screen.getByRole("button", { name: "保存动作" }).focus();
    const external = screen.getByRole("button", { name: "外部更新状态" });
    external.focus();
    fireEvent.click(external);
    await waitFor(() => expect(screen.getByRole("button", { name: "保存动作" })).toBeDisabled());
    expect(external).toHaveFocus();
  });

  it.each(["hidden", "detached"])("does not focus a %s container while a previous action mutation is queued", async (unavailable) => {
    const mounted = render(<UnavailableContainerTrap />);
    const action = screen.getByRole("button", { name: "原有聚焦动作" });
    action.focus();
    action.disabled = true;
    mounted.rerender(<UnavailableContainerTrap hidden={unavailable === "hidden"} detached={unavailable === "detached"} />);
    const priorTabIndex = document.body.getAttribute("tabindex");
    document.body.setAttribute("tabindex", "-1");
    document.body.focus();
    await act(async () => {});
    expect(document.body).toHaveFocus();
    if (priorTabIndex === null) document.body.removeAttribute("tabindex");
    else document.body.setAttribute("tabindex", priorTabIndex);
  });

  it("leaves focus with a new topmost child when its old parent action is disabled", async () => {
    render(<ChildOpensAfterDisablingTrigger />);
    const action = screen.getByRole("button", { name: "禁用后打开子层" });
    action.focus();
    fireEvent.click(action);
    await act(async () => {});
    expect(action).toBeDisabled();
    expect(screen.getByRole("textbox", { name: "子层输入" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement, { key: "Escape" });
    expect(action).toHaveFocus();
  });

  it("preserves the original trigger when a lazy dialog replaces its focused loading fallback", async () => {
    const loaded = deferredComponent(({ onClose }) => <WorkspaceDialog open title="已加载弹窗" onClose={onClose}>
      <input autoFocus aria-label="已加载输入" />
    </WorkspaceDialog>);
    render(<LazyDialog content={loaded.component} />);
    const trigger = screen.getByRole("button", { name: "懒加载弹窗入口" });
    trigger.focus();
    fireEvent.click(trigger);
    expect(within(screen.getByRole("dialog", { name: "正在加载弹窗" })).getByRole("button", { name: "关闭", exact: true })).toHaveFocus();
    await act(async () => loaded.resolve());
    expect(screen.getByRole("textbox", { name: "已加载输入" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement, { key: "Escape" });
    expect(trigger).toHaveFocus();
  });

  it.each([
    { shiftKey: false, target: "已加载第一项" },
    { shiftKey: true, target: "已加载最后一项" },
  ])("honors Tab direction requested while container content is loading ($shiftKey)", async ({ shiftKey, target }) => {
    const loaded = deferredComponent(() => <><button>已加载第一项</button><button>已加载最后一项</button></>);
    render(<LazyContainerTrap content={loaded.component} />);
    fireEvent.click(screen.getByRole("button", { name: "懒加载容器入口" }));
    const panel = screen.getByRole("dialog", { name: "懒加载容器" });
    expect(panel).toHaveFocus();
    fireEvent.keyDown(panel, { key: "Tab", shiftKey });
    expect(panel).toHaveFocus();
    await act(async () => loaded.resolve());
    await waitFor(() => expect(screen.getByRole("button", { name: target })).toHaveFocus());
  });

  it("does not move focus when lazy content resolves without a pending Tab request", async () => {
    const loaded = deferredComponent(() => <button>迟到的控件</button>);
    render(<LazyContainerTrap content={loaded.component} />);
    fireEvent.click(screen.getByRole("button", { name: "懒加载容器入口" }));
    const panel = screen.getByRole("dialog", { name: "懒加载容器" });
    await act(async () => loaded.resolve());
    expect(screen.getByRole("button", { name: "迟到的控件" })).toBeInTheDocument();
    expect(panel).toHaveFocus();
  });

  it("clears pending Tab when focus is deliberately moved before lazy content resolves", async () => {
    const loaded = deferredComponent(() => <button>不能抢回焦点</button>);
    render(<LazyContainerTrap content={loaded.component} />);
    const trigger = screen.getByRole("button", { name: "懒加载容器入口" });
    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole("dialog", { name: "懒加载容器" }), { key: "Tab", shiftKey: true });
    trigger.focus();
    await act(async () => loaded.resolve());
    expect(screen.getByRole("button", { name: "不能抢回焦点" })).toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("discards pending Tab when the loading container closes before its content resolves", async () => {
    const loaded = deferredComponent(() => <button>已关闭的迟到控件</button>);
    render(<LazyContainerTrap content={loaded.component} />);
    const trigger = screen.getByRole("button", { name: "懒加载容器入口" });
    trigger.focus();
    fireEvent.click(trigger);
    const panel = screen.getByRole("dialog", { name: "懒加载容器" });
    fireEvent.keyDown(panel, { key: "Tab", shiftKey: true });
    fireEvent.keyDown(panel, { key: "Escape" });
    expect(trigger).toHaveFocus();
    await act(async () => loaded.resolve());
    expect(screen.queryByRole("button", { name: "已关闭的迟到控件" })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("keeps a lazy replacement's return target inside its still-active parent", async () => {
    const loaded = deferredComponent(({ onClose }) => <WorkspaceDialog open title="已加载子层" onClose={onClose} />);
    render(<WorkspaceDialog open title="异步父层"><LazyDialog content={loaded.component} /><button>父层其他控件</button></WorkspaceDialog>);
    const trigger = screen.getByRole("button", { name: "懒加载弹窗入口" });
    trigger.focus();
    fireEvent.click(trigger);
    await act(async () => loaded.resolve());
    const child = screen.getByRole("dialog", { name: "已加载子层" });
    expect(child.parentElement).toHaveStyle({ zIndex: 120 });
    fireEvent.keyDown(child, { key: "Escape" });
    expect(trigger).toHaveFocus();
    expect(screen.getByRole("dialog", { name: "异步父层" })).toBeInTheDocument();
  });

  it("closes only the portal child on Escape and resumes the parent's trap", async () => {
    const onParentClose = vi.fn();
    const onChildClose = vi.fn();
    render(<NestedDialogs onParentClose={onParentClose} onChildClose={onChildClose} />);
    const outerTrigger = screen.getByRole("button", { name: "打开父层" });
    outerTrigger.focus();
    fireEvent.click(outerTrigger);
    const childTrigger = screen.getByRole("button", { name: "打开子层" });
    childTrigger.focus();
    fireEvent.click(childTrigger);
    fireEvent.keyDown(screen.getByRole("dialog", { name: "子层" }), { key: "Escape" });
    expect(onChildClose).toHaveBeenCalledOnce();
    expect(onParentClose).not.toHaveBeenCalled();
    await waitFor(() => expect(childTrigger).toHaveFocus());
    const parent = screen.getByRole("dialog", { name: "父层" });
    const last = within(parent).getByRole("button", { name: "父层最后一项" });
    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(within(parent).getByRole("button", { name: "关闭", exact: true })).toHaveFocus();
  });

  it("isolates Escape on a pending portal child without dismissing either layer", () => {
    const onParentClose = vi.fn();
    const onChildClose = vi.fn();
    render(<NestedDialogs pending onParentClose={onParentClose} onChildClose={onChildClose} />);
    fireEvent.click(screen.getByRole("button", { name: "打开父层" }));
    fireEvent.click(screen.getByRole("button", { name: "打开子层" }));
    fireEvent.keyDown(screen.getByRole("dialog", { name: "子层" }), { key: "Escape" });
    expect(onChildClose).not.toHaveBeenCalled();
    expect(onParentClose).not.toHaveBeenCalled();
  });

  it("keeps the child topmost when both nested layers mount open in the same render", () => {
    const onParentClose = vi.fn();
    const onChildClose = vi.fn();
    render(<NestedDialogs initialOpen onParentClose={onParentClose} onChildClose={onChildClose} />);
    const parent = screen.getByRole("dialog", { name: "父层" });
    const child = screen.getByRole("dialog", { name: "子层" });
    expect(parent.parentElement).toHaveStyle({ zIndex: 80 });
    expect(child.parentElement).toHaveStyle({ zIndex: 120 });
    expect(within(child).getByRole("button", { name: "关闭", exact: true })).toHaveFocus();
    fireEvent.keyDown(child, { key: "Escape" });
    expect(onChildClose).toHaveBeenCalledOnce();
    expect(onParentClose).not.toHaveBeenCalled();
  });

  it("respects Escape already handled by an inner control", () => {
    const onClose = vi.fn();
    render(<WorkspaceDialog open title="已有处理" onClose={onClose}>
      <button onKeyDown={(event) => { if (event.key === "Escape") event.preventDefault(); }}>内部控件</button>
    </WorkspaceDialog>);
    fireEvent.keyDown(screen.getByRole("button", { name: "内部控件" }), { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("does not steal child focus when a parent closes and restores through the parent return chain", () => {
    render(<PersistentTrapStack />);
    const outer = screen.getByRole("button", { name: "外层入口" });
    outer.focus();
    fireEvent.click(outer);
    const childTrigger = screen.getByRole("button", { name: "子层入口" });
    childTrigger.focus();
    fireEvent.click(childTrigger);
    const child = screen.getByRole("dialog", { name: "保留子容器" });
    expect(child).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "关闭父层" }));
    expect(child).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "关闭子层" }));
    expect(outer).toHaveFocus();
  });

  it("locks document scrolling until the last active trap closes", () => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "auto";
    const mounted = render(<PersistentTrapStack />);
    fireEvent.click(screen.getByRole("button", { name: "外层入口" }));
    expect(document.body.style.overflow).toBe("hidden");
    fireEvent.click(screen.getByRole("button", { name: "子层入口" }));
    fireEvent.click(screen.getByRole("button", { name: "关闭父层" }));
    expect(document.body.style.overflow).toBe("hidden");
    fireEvent.click(screen.getByRole("button", { name: "关闭子层" }));
    expect(document.body.style.overflow).toBe("auto");
    mounted.unmount();
    document.body.style.overflow = previousOverflow;
  });
});

describe("shared dialog structure", () => {
  it("names its description and exposes independently styled bounded slots", () => {
    render(<WorkspaceDialog open title="可达弹窗" description="用途说明" onClose={() => {}}
      bodyClassName="dialog-body-slot" footerClassName="dialog-footer-slot" footer={<button>底部操作</button>}>
      <p>滚动正文</p>
    </WorkspaceDialog>);
    const dialog = screen.getByRole("dialog", { name: "可达弹窗" });
    expect(dialog).toHaveAccessibleDescription("用途说明");
    expect(dialog).toHaveClass("flex", "flex-col", "max-h-[calc(100dvh-2rem)]", "overflow-y-auto");
    expect(screen.getByText("滚动正文").parentElement).toHaveClass("dialog-body-slot", "min-h-0", "overflow-y-auto");
    expect(screen.getByRole("button", { name: "底部操作" }).parentElement).toHaveClass("dialog-footer-slot", "shrink-0");
  });

  it("supports an explicit return target", () => {
    const returnTarget = document.createElement("button");
    returnTarget.textContent = "明确返回目标";
    document.body.append(returnTarget);
    const returnFocusRef = { current: returnTarget };
    const mounted = render(<WorkspaceDialog open title="指定回焦" onClose={() => {}} returnFocusRef={returnFocusRef} />);
    mounted.rerender(<WorkspaceDialog open={false} title="指定回焦" onClose={() => {}} returnFocusRef={returnFocusRef} />);
    expect(returnTarget).toHaveFocus();
    returnTarget.remove();
  });

  it("falls back to an enabled parent control when the explicit return target is disabled", () => {
    render(<DisabledReturnTarget />);
    fireEvent.click(screen.getByRole("button", { name: "待禁用入口" }));
    fireEvent.keyDown(screen.getByRole("dialog", { name: "回焦子层" }), { key: "Escape" });
    expect(screen.getByRole("button", { name: "待禁用入口" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "父层可用控件" })).toHaveFocus();
  });
});
