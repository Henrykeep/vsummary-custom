export async function loadSeriesOverview({ seriesId, videoIds, loadSummary, onResult, isCancelled = () => false, concurrency = 3 }) {
  let nextIndex = 0;
  async function worker() {
    while (!isCancelled() && nextIndex < videoIds.length) {
      const videoId = videoIds[nextIndex++];
      try {
        const summary = await loadSummary(seriesId, videoId);
        if (!isCancelled()) onResult({ videoId, summary, error: null });
      } catch (error) {
        if (!isCancelled()) onResult({ videoId, summary: null, error: error instanceof Error ? error.message : "读取视频概括失败" });
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(Math.max(1, concurrency), videoIds.length) }, worker));
}
