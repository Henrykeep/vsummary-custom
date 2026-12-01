import { useState } from "react";
import { createRoot } from "react-dom/client";
import { WorkspaceProvider } from "../../packages/workspace-ui/src/runtime/WorkspaceProvider";
import { WorkspaceMarkdownMessage } from "../../packages/workspace-ui/src/workspace/ui/shared/WorkspaceMarkdownMessage";
import "../../packages/workspace-ui/src/styles.css";
import "../styles.css";

const image = "/src/testing/image-preview-sample.svg";
const host = { features: {}, storage: { getItem: () => null, setItem: () => {} },
  api: { dispose() {}, resourceUrl: () => image, fetchJson: async () => { throw new Error("夹具禁止真实接口请求"); } } };
function ImageFixture() {
  const [source, setSource] = useState(null);
  return <main style={{ maxWidth: 760, padding: "24px", margin: "0 auto" }}>
    <p>图片预览验收 · 本地合成图片，不修改课程</p>
    <h1 style={{ fontSize: 26, margin: "16px 0" }}>点击图片只放大，回看用独立按钮</h1>
    <p role="status">{source === null ? "尚未跳转课程片段" : `已明确回看 ${source} 秒（模拟）`}</p>
    <WorkspaceMarkdownMessage content={`## 课程截图\n\n[[IMG:04:50]]\n\n## 普通插图\n\n![学习路径示意](${image})\n\n## 附带链接的图片\n\n[![附带链接的图片](${image})](https://example.invalid/course)`}
      noteImageContext={{ seriesId: "synthetic", videoId: "lesson", durationSeconds: 900 }} onSeek={request => setSource(request.seconds)} />
  </main>;
}
createRoot(document.getElementById("root")).render(<WorkspaceProvider host={host}><ImageFixture /></WorkspaceProvider>);
