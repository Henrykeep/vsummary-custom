import { lazy, Suspense } from "react";

const LazyWorkspaceMarkdownMessage = lazy(() =>
  import("./WorkspaceMarkdownMessage").then((module) => ({ default: module.WorkspaceMarkdownMessage })),
);

export function WorkspaceMarkdownMessage(props) {
  return (
    <Suspense fallback={<span className="whitespace-pre-wrap break-words">{props.content}</span>}>
      <LazyWorkspaceMarkdownMessage {...props} />
    </Suspense>
  );
}
