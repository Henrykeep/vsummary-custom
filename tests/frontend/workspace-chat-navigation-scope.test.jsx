import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceChatPanel } from "@workspace/workspace/ui/WorkspaceChatPanel";

const messages = [
  { id: "question-one", role: "user", content: "第一条共享提问" },
  { id: "question-two", role: "user", content: "第二条共享提问" },
];
const originalScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");

afterEach(() => {
  cleanup();
  if (originalScroll) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", originalScroll);
  else delete HTMLElement.prototype.scrollIntoView;
});

describe("chat navigation stays within its rendered panel", () => {
  it("gives identical message IDs distinct DOM targets and jumps only inside the chosen panel", () => {
    const scrolled = [];
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: function () { scrolled.push(this); } });
    const onSubmitChat = vi.fn();
    const { container } = render(<><WorkspaceChatPanel chatMessages={messages} draft="原有草稿" onDraftChange={() => {}} onSubmitChat={onSubmitChat} />
      <WorkspaceChatPanel chatMessages={messages} draft="原有草稿" onDraftChange={() => {}} onSubmitChat={onSubmitChat} /></>);
    const panels = [...container.querySelectorAll(".workspace-chat-panel")];
    const ids = [...container.querySelectorAll("[data-chat-message-id]")].map(element => element.id);
    expect(new Set(ids).size).toBe(4);
    for (const panel of panels) {
      const button = within(panel).getByRole("button", { name: "跳转到第 1 条提问：第一条共享提问" });
      const target = panel.querySelector('[data-chat-message-id="question-one"]');
      expect(document.getElementById(button.getAttribute("aria-controls"))).toBe(target);
      fireEvent.click(button);
      expect(scrolled.at(-1)).toBe(target);
      expect(within(panel).getByRole("textbox", { name: "对话消息" })).toHaveValue("原有草稿");
    }
    expect(scrolled).toHaveLength(2);
    expect(onSubmitChat).not.toHaveBeenCalled();
  });

  it("keeps a mounted panel's navigation target stable when messages update or another panel unmounts", () => {
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
    const panels = (second = true, content = messages) => <><WorkspaceChatPanel key="main" chatMessages={content} />
      {second ? <WorkspaceChatPanel key="drawer" chatMessages={messages} /> : null}</>;
    const view = render(panels());
    const main = view.container.querySelector(".workspace-chat-panel");
    const firstId = main.querySelector('[data-chat-message-id="question-one"]').id;
    view.rerender(panels(false, [...messages, { id: "question-three", role: "user", content: "新提问" }]));
    expect(main.querySelector('[data-chat-message-id="question-one"]').id).toBe(firstId);
    expect(within(main).getByRole("button", { name: "跳转到第 1 条提问：第一条共享提问" })).toHaveAttribute("aria-controls", firstId);
    expect(within(main).getByRole("button", { name: "跳转到第 3 条提问：新提问" })).toHaveAttribute("aria-controls", main.querySelector('[data-chat-message-id="question-three"]').id);
  });
});
