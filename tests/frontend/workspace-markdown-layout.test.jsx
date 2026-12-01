import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceMarkdownMessage } from "@workspace/workspace/ui/shared/WorkspaceMarkdownMessage";

vi.mock("@workspace/runtime/WorkspaceProvider", () => ({
  useWorkspaceRuntime: () => ({ api: { resourceUrl: (path) => path } }),
}));

afterEach(cleanup);

describe("Markdown layout boundary", () => {
  it("provides its own typography and shrink boundary without a caller class", () => {
    const { container } = render(<WorkspaceMarkdownMessage content={"正文。\n\n```python\ndef success_probability(rate, retries):\n    return 1 - (1 - rate) ** retries\n```\n\n$p=1-(1-r)^n$"} />);
    const body = container.querySelector(".workspace-markdown-content");
    expect(body).toHaveClass("markdown-body", "min-w-0");
    expect(body.querySelector("pre code")).toHaveTextContent("def success_probability(rate, retries):");
    expect(body.querySelector(".katex")).not.toBeNull();
  });

  it("keeps an unbroken code line complete inside the style boundary", () => {
    const source = `resource = '${"a".repeat(500)}'`;
    const { container } = render(<WorkspaceMarkdownMessage content={`\`\`\`text\n${source}\n\`\`\``} />);
    const body = container.querySelector(".markdown-body.workspace-markdown-content");
    expect(body).not.toBeNull();
    expect(body.querySelector("pre code").textContent).toBe(`${source}\n`);
  });

  it("does not duplicate rendered content when the caller already styles Markdown", () => {
    const { container } = render(<div className="markdown-body"><WorkspaceMarkdownMessage content={"## 检验依据\n\n```text\ndiscovery -> endpoints\n```"} /></div>);
    expect(container.querySelectorAll("h2")).toHaveLength(1);
    expect(container.querySelectorAll("pre")).toHaveLength(1);
    expect(container.querySelector("pre code")).toHaveTextContent("discovery -> endpoints");
  });
});
