import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceMarkdownMessage } from "@workspace/workspace/ui/shared/WorkspaceMarkdownMessage";
import { normalizePracticeCitations } from "@workspace/workspace/model/practiceCitations";

vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => ({ api: { resourceUrl: (path) => path } }) }));

const source = {
  id: "source-1", label: "原字幕", source_type: "transcript",
  slots: [{ target_type: "video", video_id: "video-1", video_title: "课程", start_seconds: 12, end_seconds: 20, text: "原文依据" }],
};

describe("practice citation compatibility", () => {
  it("renders real legacy practice payloads and keeps the original evidence text", () => {
    const onOpenCitationReference = vi.fn();
    const { citations, aliases } = normalizePracticeCitations([source]);
    render(<WorkspaceMarkdownMessage content="解释[1]，再次核对[source-1]。" citations={citations} citationAliases={aliases} onOpenCitationReference={onOpenCitationReference} />);
    const links = screen.getAllByRole("link", { name: "1" });
    expect(links).toHaveLength(2);
    fireEvent.click(links[0]);
    expect(onOpenCitationReference).toHaveBeenCalledWith(expect.objectContaining({ videoId: "video-1", seconds: 12, endSeconds: 20, matchedText: "原文依据" }));
    expect(source.id).toBe("source-1");
  });

  it("limits compatibility to known practice ids and preserves literal/code/link content", () => {
    const { citations, aliases } = normalizePracticeCitations([source]);
    render(<WorkspaceMarkdownMessage content={'正文[source-1] [source-2] `value[source-1]` [source-1](https://example.com) \\[source-1\\]'} citations={citations} citationAliases={aliases} />);
    expect(screen.getAllByRole("link")).toHaveLength(2);
    expect(screen.getByRole("link", { name: "1" })).toHaveAttribute("href", "#citation-1");
    expect(screen.getByRole("link", { name: "source-1" })).toHaveAttribute("href", "https://example.com");
    expect(screen.getByText("value[source-1]")).toBeInTheDocument();
    expect(document.querySelectorAll(".citation-marker")).toHaveLength(1);
  });

  it("does not guess aliases in shared chat rendering or overwrite explicit numeric evidence", () => {
    render(<WorkspaceMarkdownMessage content="未启用兼容[source-1]。" citations={[source]} />);
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    const explicit = { ...source, id: "1", label: "另一个证据" };
    const normalized = normalizePracticeCitations([source, explicit]);
    expect(normalized.citations.map((citation) => citation.id)).toEqual(["source-1", "1"]);
    expect(normalized.aliases).toEqual({});
  });
});
