import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { WorkspaceChatSessionManager } from "@workspace/workspace/ui/WorkspaceChatPanel";

const sessions = [
  { id: "series:original-session", title: "课程讨论" },
  { id: "video:next-session", title: "知识点梳理" },
  { id: "video:untitled-session", title: "" },
];

function openSessionMenu(props = {}) {
  const view = render(<WorkspaceChatSessionManager chatSessions={sessions} activeSessionId={sessions[1].id} {...props} />);
  const trigger = screen.getByRole("button", { name: /对话管理/ });
  fireEvent.click(trigger);
  return { ...view, trigger, menu: screen.getByRole("menu", { name: "对话管理", exact: true }) };
}

describe("chat session menu", () => {
  it("shows all sessions in one portal menu outside a clipping pane with the current session checked", () => {
    const { container } = render(
      <div style={{ overflow: "hidden", height: 48 }}>
        <WorkspaceChatSessionManager chatSessions={sessions} activeSessionId={sessions[1].id} onStartNewChat={vi.fn()} />
      </div>,
    );
    const trigger = screen.getByRole("button", { name: "展开对话管理", exact: true });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveTextContent("知识点梳理");
    fireEvent.click(trigger);
    const menu = screen.getByRole("menu", { name: "对话管理", exact: true });

    expect(menu.parentElement).toBe(document.body);
    expect(container).not.toContainElement(menu);
    expect(menu).toHaveClass("fixed");
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    expect(trigger).toHaveAttribute("aria-label", "收起对话管理");
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(trigger).toHaveAttribute("aria-controls", menu.id);
    expect(within(menu).queryByRole("listbox")).not.toBeInTheDocument();
    expect(within(menu).getAllByRole("menuitemradio")).toHaveLength(3);
    expect(within(menu).getByRole("menuitemradio", { name: "知识点梳理", checked: true })).toBeVisible();
    expect(within(menu).getByRole("menuitemradio", { name: "课程讨论", checked: false })).toBeVisible();
    expect(within(menu).getByRole("menuitemradio", { name: "新话题", checked: false })).toBeVisible();
    expect(within(menu).getByRole("menuitem", { name: "新建话题", exact: true })).toBeVisible();
  });

  it.each([[sessions[0].id, "课程讨论"], [sessions[2].id, "新话题"]])(
    "selects the original session identifier %s without creating another session",
    (sessionId, label) => {
      const onSelectChatSession = vi.fn();
      const onStartNewChat = vi.fn();
      const { trigger, menu } = openSessionMenu({ onSelectChatSession, onStartNewChat });
      fireEvent.click(within(menu).getByRole("menuitemradio", { name: label, exact: true }));
      expect(onSelectChatSession).toHaveBeenCalledExactlyOnceWith(sessionId);
      expect(onStartNewChat).not.toHaveBeenCalled();
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();
      expect(trigger).toHaveAttribute("aria-expanded", "false");
      expect(trigger).toHaveFocus();
    },
  );

  it.each([[sessions], [[]]])("starts a new topic from the same menu with %j existing sessions", (chatSessions) => {
    const onSelectChatSession = vi.fn();
    const onStartNewChat = vi.fn();
    const { trigger, menu } = openSessionMenu({ chatSessions, onSelectChatSession, onStartNewChat });
    fireEvent.click(within(menu).getByRole("menuitem", { name: "新建话题", exact: true }));
    expect(onStartNewChat).toHaveBeenCalledExactlyOnceWith();
    expect(onSelectChatSession).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();
  });

  it("keeps a long session title intact and allows it to wrap inside the menu", () => {
    const title = `关于反馈机制的多段课程讨论 ${"https://example.com/a-long-path-".repeat(12)}`;
    const { menu } = openSessionMenu({ chatSessions: [{ id: "long-session", title }], activeSessionId: "long-session" });
    const item = within(menu).getByRole("menuitemradio", { name: title, exact: true });
    expect(within(item).getByText(title)).toHaveClass("whitespace-normal", "[overflow-wrap:anywhere]");
    expect(item).toHaveAttribute("aria-checked", "true");
  });

  it.each([["ArrowDown", "课程讨论", "menuitemradio"], ["ArrowUp", "新建话题", "menuitem"]])(
    "opens with %s and places focus on the expected menu item",
    (key, label, role) => {
      render(<WorkspaceChatSessionManager chatSessions={sessions} onStartNewChat={vi.fn()} />);
      const trigger = screen.getByRole("button", { name: /对话管理/ });
      trigger.focus();
      fireEvent.keyDown(trigger, { key });
      expect(trigger).toHaveAttribute("aria-expanded", "true");
      expect(screen.getByRole(role, { name: label, exact: true })).toHaveFocus();
    },
  );

  it("supports arrows, Home and End across session choices and the new-topic action", () => {
    const { menu } = openSessionMenu({ onStartNewChat: vi.fn() });
    const first = within(menu).getByRole("menuitemradio", { name: "课程讨论", exact: true });
    const second = within(menu).getByRole("menuitemradio", { name: "知识点梳理", exact: true });
    const newTopic = within(menu).getByRole("menuitem", { name: "新建话题", exact: true });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(second).toHaveFocus();
    fireEvent.keyDown(second, { key: "End" });
    expect(newTopic).toHaveFocus();
    fireEvent.keyDown(newTopic, { key: "ArrowDown" });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: "ArrowUp" });
    expect(newTopic).toHaveFocus();
    fireEvent.keyDown(newTopic, { key: "Home" });
    expect(first).toHaveFocus();
  });

  it("closes with Escape and restores focus to the session trigger", () => {
    const { trigger, menu } = openSessionMenu();
    fireEvent.keyDown(within(menu).getByRole("menuitemradio", { name: "课程讨论", exact: true }), { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveAttribute("aria-label", "展开对话管理");
    expect(trigger).toHaveFocus();
  });

  it.each([false, true])("closes for Tab with shift=%s without preventing native focus traversal", (shiftKey) => {
    const { trigger, menu } = openSessionMenu();
    const event = new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true });
    fireEvent(within(menu).getByRole("menuitemradio", { name: "课程讨论", exact: true }), event);
    expect(event.defaultPrevented).toBe(false);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();
  });

  it("dismisses only a pointer gesture that starts and ends outside the trigger and portal", () => {
    const { trigger, menu } = openSessionMenu();
    fireEvent.pointerDown(within(menu).getByRole("menuitemradio", { name: "课程讨论", exact: true }));
    fireEvent.pointerUp(document.body);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    fireEvent.pointerDown(trigger);
    fireEvent.pointerUp(document.body);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    fireEvent.pointerDown(document.body);
    fireEvent.pointerUp(document.body);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });
});
