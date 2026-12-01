import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFocusTrap } from "@workspace/shared/lib/useFocusTrap";
import { ChatDrawer } from "@workspace/workspace/ui/ChatDrawer";

vi.mock("@workspace/workspace/ui/WorkspaceChatPanel", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    WorkspaceChatPanel: (props) => <><button onKeyDown={(event) => {
      if (event.key === "Escape") event.preventDefault();
    }}>内部菜单</button><actual.WorkspaceChatPanel {...props} /></>,
  };
});

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(function () {
    return this.hidden || this.closest("[hidden]") ? null : this.parentElement;
  });
});

afterEach(() => vi.restoreAllMocks());

function ChildTrap() {
  const childRef = useRef(null);
  useFocusTrap(childRef, true, { focusFirstField: false });
  return createPortal(<div ref={childRef} role="dialog" aria-label="子弹层"><button>子弹层操作</button></div>, document.body);
}

function DrawerWithChild({ onClose }) {
  const [childOpen, setChildOpen] = useState(false);
  return <>
    <ChatDrawer isOpen onClose={onClose} width={480} onWidthChange={() => {}} />
    <button onClick={() => setChildOpen(true)}>打开子弹层</button>
    {childOpen ? <ChildTrap /> : null}
  </>;
}

describe("chat drawer focus ownership", () => {
  it("keeps the drawer open when an inner control has handled Escape", () => {
    const onClose = vi.fn();
    render(<ChatDrawer isOpen onClose={onClose} width={480} onWidthChange={() => {}} />);
    fireEvent.keyDown(screen.getByRole("button", { name: "内部菜单" }), { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("does not dismiss the drawer while another trap owns the top layer", () => {
    const onClose = vi.fn();
    render(<DrawerWithChild onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "打开子弹层" }));
    fireEvent.keyDown(screen.getByRole("button", { name: "子弹层操作" }), { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("handles unclaimed Escape once and assigns the backdrop below its modal", () => {
    const onClose = vi.fn();
    render(<ChatDrawer isOpen onClose={onClose} width={480} onWidthChange={() => {}} />);
    const drawer = screen.getByRole("dialog", { name: "分析助手" });
    expect(drawer.style.zIndex).toBe("80");
    expect(drawer.previousElementSibling.style.zIndex).toBe("70");
    fireEvent.keyDown(drawer, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("offers existing conversation selection and new topics inside the drawer without dismissing it", async () => {
    const onClose = vi.fn();
    const onSelectChatSession = vi.fn();
    const onStartNewChat = vi.fn();
    render(<ChatDrawer isOpen onClose={onClose} width={480} onWidthChange={() => {}}
      chatSessions={[{ id: "first", title: "节点发现" }, { id: "second", title: "服务质量验证" }]}
      activeSessionId="first" onSelectChatSession={onSelectChatSession} onStartNewChat={onStartNewChat} />);
    const trigger = screen.getByRole("button", { name: "展开对话管理" });
    fireEvent.click(screen.getByRole("button", { name: "新建话题" }));
    expect(onStartNewChat).toHaveBeenCalledOnce();
    onStartNewChat.mockClear();
    fireEvent.click(trigger);
    expect(screen.getByRole("menuitemradio", { name: "节点发现" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "服务质量验证" }));
    expect(onSelectChatSession).toHaveBeenCalledExactlyOnceWith("second");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("menuitem", { name: "新建话题" }));
    expect(onStartNewChat).toHaveBeenCalledOnce();
    expect(trigger).toHaveFocus();
    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole("menuitemradio", { name: "节点发现" }), { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });
});
