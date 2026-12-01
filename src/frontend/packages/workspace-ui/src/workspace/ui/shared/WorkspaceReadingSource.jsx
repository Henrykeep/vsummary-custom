import { useEffect, useState } from "react";
import { learningContentVersion } from "../../model/learningReadingPosition";
import { readingSourceText } from "../../model/readingSelection";

export function useReadingSourceVersion(sourceKind, source) {
  const content = source ? readingSourceText(sourceKind, source) : null;
  const [state, setState] = useState({ content: null, version: null });
  useEffect(() => {
    let cancelled = false;
    if (content === null) return undefined;
    learningContentVersion(content).then((version) => { if (!cancelled) setState({ content, version }); }).catch(() => {});
    return () => { cancelled = true; };
  }, [content]);
  return state.content === content ? state.version : null;
}

export function WorkspaceReadingSource({ sourceKind, source, noteId = null, as: Element = "div", children, ...props }) {
  const version = useReadingSourceVersion(sourceKind, source);
  return <Element {...props} data-reading-source-kind={sourceKind} data-reading-content-version={version ?? undefined}
    data-reading-note-id={noteId ?? undefined} data-reading-title={source?.title ?? "正文"}>{children}</Element>;
}

export function WorkspaceReadingTranscriptText({ segment, chapterTitle, ordinal, className }) {
  const version = useReadingSourceVersion("transcript", { segments: [segment] });
  return <p data-reading-source-kind="transcript" data-reading-content-version={version ?? undefined} data-reading-text
    data-reading-title={chapterTitle} data-reading-start-seconds={segment.start_seconds} data-reading-end-seconds={segment.end_seconds}
    data-reading-ordinal={ordinal} className={className}>{segment.text}</p>;
}
