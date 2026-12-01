import { isBilibiliInboxSeries, isPlaygroundSeries } from "./workspaceControllerConstants";

function normalizeTitle(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function searchLibraryTitles(seriesCollection, query) {
  const normalizedQuery = normalizeTitle(query);
  if (!normalizedQuery) return [];
  return seriesCollection.flatMap((series) => {
    const label = isBilibiliInboxSeries(series) ? "B站导入"
      : isPlaygroundSeries(series) ? "单个视频"
        : series.title || "未命名课程";
    const titleMatched = [series.title, label].some((title) => normalizeTitle(title).includes(normalizedQuery));
    const videos = (series.videos ?? []).flatMap((video, index) => normalizeTitle(video.title).includes(normalizedQuery)
      ? [{ video, ordinal: index + 1 }] : []);
    return titleMatched || videos.length ? [{ series, label, titleMatched, videos }] : [];
  });
}
