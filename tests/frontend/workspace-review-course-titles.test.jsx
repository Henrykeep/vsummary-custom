import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceReviewQueue } from "@workspace/workspace/ui/views/WorkspaceReviewQueue";

const runtime = vi.hoisted(() => ({ api: {}, readerPreferences: {} }));
vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => runtime }));

const owner = { workspace_id: "title-test-workspace", actor_id: "title-test-student" };
const longTitle = "  【古月居】 古月·ROS2入门21讲 | 带你认识一个全新的机器人操作系统 p01 1.ROS和ROS2是什么  ";
const fullTitleLabel = "查看所选课程完整名称";

beforeEach(() => {
  runtime.readerPreferences = { scope: owner };
  runtime.api = {
    loadReviewQueue: vi.fn(),
    addReviewItem: vi.fn(),
    scheduleReviewItem: vi.fn(),
    removeReviewItem: vi.fn(),
    generatePracticeVariants: vi.fn(),
  };
});

async function renderCourses(courses) {
  runtime.api.loadReviewQueue.mockResolvedValue({ scope: owner, courses, items: [], total: 0, has_more: false });
  render(<WorkspaceReviewQueue />);
  const select = screen.getByRole("combobox", { name: "筛选复习课程" });
  await waitFor(() => expect(within(select).getAllByRole("option")).toHaveLength(courses.length + 1));
  return select;
}

describe("review course display titles", () => {
  it("uses the shared main title for a long Chinese course while preserving the exact full title and source data", async () => {
    const courses = Object.freeze([Object.freeze({ id: "ros2-course", title: longTitle })]);
    const snapshot = structuredClone(courses);
    const select = await renderCourses(courses);
    const option = within(select).getByRole("option", { name: "古月·ROS2入门21讲" });
    expect(option).toHaveValue("ros2-course");
    expect(option).toHaveAttribute("title", longTitle);
    expect(courses).toEqual(snapshot);
    expect(screen.queryByRole("button", { name: fullTitleLabel })).not.toBeInTheDocument();
    expect(runtime.api.addReviewItem).not.toHaveBeenCalled();
    expect(runtime.api.scheduleReviewItem).not.toHaveBeenCalled();
    expect(runtime.api.removeReviewItem).not.toHaveBeenCalled();
    expect(runtime.api.generatePracticeVariants).not.toHaveBeenCalled();
  });

  it.each(["控制课程", "C|C++与管道"])("keeps the ordinary or technical name %s unchanged", async (title) => {
    const select = await renderCourses([{ id: "plain-course", title }]);
    const option = within(select).getByRole("option", { name: title });
    expect(option).toHaveValue("plain-course");
    expect(option).toHaveAttribute("title", title);
  });

  it("preserves a numbered chapter suffix when review courses provide no first-video evidence", async () => {
    const fullTitle = "【课程来源】控制课程 p01 负反馈";
    const select = await renderCourses([{ id: "unverified-course", title: fullTitle }]);
    const option = within(select).getByRole("option", { name: "控制课程 p01 负反馈" });
    expect(option).toHaveAttribute("title", fullTitle);
    expect(within(select).queryByRole("option", { name: "控制课程", exact: true })).not.toBeInTheDocument();
  });

  it("keeps courses with the same displayed title separate and selects by their original IDs", async () => {
    const courses = [
      { id: "course-first", title: "【甲来源】同名课程 | 第一套课程" },
      { id: "course-second", title: "【乙来源】同名课程 | 第二套课程" },
    ];
    const select = await renderCourses(courses);
    const options = within(select).getAllByRole("option", { name: "同名课程" });
    expect(options.map((option) => option.value)).toEqual(["course-first", "course-second"]);
    expect(options.map((option) => option.title)).toEqual(courses.map((course) => course.title));
    fireEvent.change(select, { target: { value: "course-second" } });
    await waitFor(() => expect(runtime.api.loadReviewQueue).toHaveBeenLastCalledWith(expect.objectContaining({ series_id: "course-second", offset: 0 })));
    expect(select).toHaveValue("course-second");
    expect(select).toHaveAttribute("title", courses[1].title);
    fireEvent.click(screen.getByRole("button", { name: fullTitleLabel }));
    expect(screen.getByRole("region", { name: fullTitleLabel })).toHaveTextContent(courses[1].title);
    fireEvent.change(select, { target: { value: "course-first" } });
    await waitFor(() => expect(runtime.api.loadReviewQueue).toHaveBeenLastCalledWith(expect.objectContaining({ series_id: "course-first", offset: 0 })));
    expect(select).toHaveValue("course-first");
    expect(screen.getByRole("button", { name: fullTitleLabel })).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(screen.getByRole("button", { name: fullTitleLabel }));
    expect(screen.getByRole("region", { name: fullTitleLabel })).toHaveTextContent(courses[0].title);
  });

  it("lets users inspect the complete selected name and clears that auxiliary view when all courses are selected", async () => {
    const select = await renderCourses([{ id: "ros2-course", title: longTitle }]);
    fireEvent.change(select, { target: { value: "ros2-course" } });
    await waitFor(() => expect(runtime.api.loadReviewQueue).toHaveBeenLastCalledWith(expect.objectContaining({ series_id: "ros2-course" })));
    const trigger = screen.getByRole("button", { name: fullTitleLabel });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("region", { name: fullTitleLabel })).not.toBeInTheDocument();
    fireEvent.click(trigger);
    const region = screen.getByRole("region", { name: fullTitleLabel });
    expect(region.querySelector("p").textContent).toBe(longTitle);
    fireEvent.click(trigger);
    expect(screen.queryByRole("region", { name: fullTitleLabel })).not.toBeInTheDocument();
    fireEvent.change(select, { target: { value: "" } });
    await waitFor(() => expect(runtime.api.loadReviewQueue).toHaveBeenLastCalledWith(expect.objectContaining({ series_id: "" })));
    expect(select).toHaveValue("");
    expect(select).not.toHaveAttribute("title");
    expect(screen.queryByRole("button", { name: fullTitleLabel })).not.toBeInTheDocument();
    expect(runtime.api.addReviewItem).not.toHaveBeenCalled();
    expect(runtime.api.scheduleReviewItem).not.toHaveBeenCalled();
    expect(runtime.api.removeReviewItem).not.toHaveBeenCalled();
    expect(runtime.api.generatePracticeVariants).not.toHaveBeenCalled();
  });
});
