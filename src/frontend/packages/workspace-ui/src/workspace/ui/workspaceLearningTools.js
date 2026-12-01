import { BookOpen, FileText, GraduationCap, LayoutGrid, MessageSquare, Network, Play, StickyNote, Layers } from "lucide-react";

// The header and tool directory share the same reading and keyboard order.
export const VIDEO_LEARNING_TOOLS = [
  { id: "ai-summary", label: "概括", name: "AI 概括", icon: BookOpen, group: "read" },
  { id: "overview", label: "原文", name: "AI 整理逐字稿", icon: FileText, group: "read" },
  { id: "mindmap", label: "导图", name: "思维导图", icon: Network, group: "read" },
  { id: "practice", label: "练习", name: "学习检验", icon: GraduationCap, group: "study" },
  { id: "notes", label: "笔记", name: "笔记", icon: StickyNote, group: "study" },
  { id: "knowledge-cards", label: "卡片", name: "知识卡片", icon: Layers, group: "study" },
  { id: "ai-chat", label: "对话", name: "AI 对话", icon: MessageSquare, group: "interact" },
  { id: "preview", label: "看课", name: "视频预览", icon: Play, group: "interact" },
  { id: "studio", label: "工具", name: "视频工具", icon: LayoutGrid, group: "interact" },
];

export const SERIES_LEARNING_TOOLS = [
  { id: "series-overview", label: "课程概览", name: "全局 AI 概括", icon: BookOpen, group: "read" },
  { id: "series-mindmap", label: "知识地图", name: "全局思维导图", icon: Network, group: "read" },
  { id: "practice", label: "学习检验", name: "学习检验", icon: GraduationCap, group: "study" },
  { id: "ai-chat", label: "课程问答", name: "AI 对话", icon: MessageSquare, group: "interact" },
  { id: "studio", label: "全部工具", name: "系列工具", icon: LayoutGrid, group: "interact" },
];
