export const TASK_VIEWS = [{ id: "active", label: "进行中" }, { id: "attention", label: "需要处理" }, { id: "completed", label: "最近完成" }];
export const TASK_VIEW_CONTENT = {
  active: { description: "下载、转写和生成会在后台继续。完成后，去「最近完成」打开结果，不必重复提交。",
    emptyTitle: "当前没有进行中的任务", emptyDescription: "可以去课程库添加视频，或到「最近完成」找回已保存的结果。",
    nextView: "completed", nextLabel: "查看最近完成" },
  attention: { description: "先看失败或取消的原因，再回到原课程继续。打开课程不会重新下载或生成。",
    emptyTitle: "当前没有需要处理的任务", emptyDescription: "没有失败或取消的任务需要处理。可以查看进行中的进度，或继续添加课程。",
    nextView: "active", nextLabel: "查看进行中" },
  completed: { description: "找到对应课节，点击「打开结果」继续学习。读取已保存内容，不会再次生成。",
    emptyTitle: "暂无完成记录", emptyDescription: "如果刚添加视频，先查看「进行中」；还没开始的话，去课程库添加第一段视频。",
    nextView: "active", nextLabel: "查看进行中" },
};
export const TASK_STATUS_LABELS = { queued: "排队中", running: "处理中", retrying: "等待重试", waiting_children: "等待子任务",
  cancelling: "正在取消", succeeded: "已完成", failed: "失败", cancelled: "已取消" };
export const TASK_OPERATION_LABELS = { generate_summary: "整理课节", generate_transcript: "转写原文", process_agent_video: "下载并整理",
  download_linked_video: "下载视频", generate_series_batch: "整套课程", generate_video_ai_summary: "AI 概括", generate_ai_summary: "AI 概括",
  generate_video_practice: "生成练习", grade_video_practice: "评阅练习", generate_mindmap: "思维导图", generate_video_mindmap: "思维导图", generate_series_mindmap: "课程导图",
  generate_knowledge_cards: "知识卡片", generate_video_knowledge_cards: "知识卡片", prepare_asr_model: "准备语音模型", prepare_rag_model: "准备检索模型",
  refresh_rag_index: "更新检索", import_chaoxing_course: "导入课程" };

export function safeTaskDetail(value) {
  return String(value ?? "").replace(/https?:\/\/[^\s<>]+/gi, address => {
    try { const url = new URL(address); return `${url.origin}${url.pathname}${url.search ? "?[已隐藏参数]" : ""}`; }
    catch { return "[连接地址]"; }
  }).replace(/(?:cookie|authorization|api[_-]?key|access[_-]?token|password)\s*[:=]\s*[^\n]+/gi, "[已隐藏敏感配置]").slice(0, 1200);
}

export function taskRecoveryAdvice(task) {
  if (task.status === "succeeded") return "结果已保存，打开原页面即可读取；不需要重新生成。";
  if (task.status === "cancelled") return "原任务已停止，已保存的资料保留。想继续时，回到原课程重新选择下载或生成。";
  if (task.status === "cancelling") return "取消请求已提交，正在等待实际停止；无需再次点击取消。";
  if (task.status === "retrying") return "后台正在按原任务安排重试，无需重复提交。你可以回到课程继续学习，或取消这项任务。";
  const code = task.failure_code ?? "";
  if (code === "bilibili_risk_control") return "B站限制了当前请求。先检查登录状态、等待限制解除，再回到原课重试；不要连续批量重跑。";
  if (code.includes("practice") && code.includes("rejected")) return "题目没有通过质量复核，未作为有效题集发布。回到本课检查范围，明确选择后再出题。";
  if (code === "llm_output_invalid" || /(?:ai_note|knowledge_cards)_body_missing/.test(code)) return "模型没有返回可用的内容。回到原课程检查模型设置后，再决定是否重新生成；已有成功结果仍可阅读。";
  if (/model|embedding/.test(code)) return "先在模型设置里检查文件是否就绪，再回到原操作继续。";
  if (/connection|timeout|network/.test(code)) return "检查网络和服务地址，再回到原操作。已有成功结果可以单独重新读取。";
  if (task.status === "failed") return "查看具体原因并回到原课程处理。不会自动重跑，也不会覆盖已保存的内容。";
  if (task.status === "waiting_children") return "正在等待这套课程中的课节完成。可以回到课程查看各课节进度，不必重新开始。";
  return "任务在后台继续执行，关闭这个窗口不会中断。完成后到「最近完成」打开结果。";
}

export function validateTaskList(payload) {
  const validText = value => typeof value === "string" && value.trim().length > 0;
  const optionalText = value => value == null || typeof value === "string";
  const validTask = task => task && typeof task === "object" && validText(task.job_id)
    && validText(task.operation) && validText(task.status)
    && [task.failure_code, task.failure_detail, task.created_at].every(optionalText)
    && (task.resource == null || typeof task.resource === "object"
      && validText(task.resource.type) && validText(task.resource.id))
    && (task.latest_event == null || typeof task.latest_event === "object"
      && [task.latest_event.stage, task.latest_event.detail].every(optionalText));
  if (!payload || !Array.isArray(payload.items) || !Number.isSafeInteger(payload.total) || payload.total < payload.items.length
    || !payload.items.every(validTask) || new Set(payload.items.map(task => task.job_id)).size !== payload.items.length) {
    throw new Error("任务列表格式异常，未将异常响应当作空列表。请重新读取。");
  }
  return payload;
}

export function taskResource(task, library) {
  const series = library?.series ?? [];
  if (task.resource?.type === "video") {
    for (const course of series) {
      const video = course.videos?.find(item => item.id === task.resource.id);
      if (video) return { seriesId: course.id, videoId: video.id, title: video.title, seriesTitle: course.title };
    }
  }
  if (task.resource?.type === "series") {
    const course = series.find(item => item.id === task.resource.id);
    if (course) return { seriesId: course.id, title: course.title };
  }
  return null;
}
