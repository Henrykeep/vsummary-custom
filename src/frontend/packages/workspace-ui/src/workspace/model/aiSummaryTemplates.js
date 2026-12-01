/** New generations use one of these three learning modes; ids remain backend template names. */
export const DEFAULT_AI_SUMMARY_TEMPLATE = "detailed";

export const AI_SUMMARY_TEMPLATES = [
  { id: "detailed", label: "课程讲义", description: "用于完整学习：保留概念解释、推导步骤、例子和图片说明，整理成可独立阅读复习的详细图文笔记，不补造原文没有的内容。" },
  { id: "class_notes", label: "课堂笔记", description: "面向人读的图文笔记：清晰标题层级、重点加粗与高亮/侧边强调、保留原文配图与时间点出处，公式与代码块排版整洁，适合阅读与打印复习。" },
  { id: "minimal", label: "快速回顾", description: "用于学完后复习：快速回看核心结论和关键知识点，不替代完整课程讲义。" },
];

// Existing durable jobs keep their original template and request identity.
// These labels are display-only, never offered for a new generation.
const LEGACY_TEMPLATE_LABELS = {
  general: "通用概括", tutorial: "操作教程", academic: "研究笔记",
  life_journal: "生活随笔", task_oriented: "任务清单", meeting_minutes: "会议纪要",
};

export function isAiSummaryTemplateSelectable(templateId) {
  return AI_SUMMARY_TEMPLATES.some((template) => template.id === templateId);
}

export function getAiSummaryTemplate(templateId) {
  const current = AI_SUMMARY_TEMPLATES.find((template) => template.id === templateId);
  if (current) return current;
  if (typeof templateId === "string" && templateId) return {
    id: templateId, label: LEGACY_TEMPLATE_LABELS[templateId] ?? `历史模式（${templateId}）`, legacy: true,
    description: "这是原任务使用的历史模式。恢复时会保留原始参数和请求标识。",
  };
  return AI_SUMMARY_TEMPLATES[0];
}
