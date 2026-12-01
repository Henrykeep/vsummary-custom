import { motion } from "framer-motion";

export function WorkspaceSeriesHomeView({ activeSeries }) {
  const seriesVideos = activeSeries?.videos ?? [];
  const processedSeriesVideos = seriesVideos.filter((video) => video.processed);
  const percent = seriesVideos.length ? Math.round((processedSeriesVideos.length / seriesVideos.length) * 100) : 0;

  return (
    <div className="flex w-full flex-col">
      <div className="rounded-xl border border-line bg-surface p-5">
        <div className="mb-3.5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="text-xs font-semibold text-subtle">转化进度</span>
            <span className="rounded-md bg-muted px-2 py-0.5 text-xs font-medium tabular-nums text-subtle">
              {processedSeriesVideos.length} / {seriesVideos.length} 视频
            </span>
          </div>
          <strong className="text-lg font-semibold tabular-nums text-strong">{percent}%</strong>
        </div>

        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <motion.div
            initial={{ width: 0 }}
            animate={{ width: `${percent}%` }}
            transition={{ duration: 0.6, ease: "easeOut" }}
            className="h-full rounded-full bg-accent"
          />
        </div>
      </div>
    </div>
  );
}
