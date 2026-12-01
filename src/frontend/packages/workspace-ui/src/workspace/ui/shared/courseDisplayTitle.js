export function getCourseDisplayTitle(series) {
  const fullTitle = typeof series?.title === "string" ? series.title : "";
  let title = fullTitle.trim();
  const firstVideoTitle = series?.videos?.[0]?.title;
  if (typeof firstVideoTitle === "string" && firstVideoTitle.trim() && title.endsWith(firstVideoTitle)) {
    const prefix = title.slice(0, -firstVideoTitle.length);
    const numberedSuffix = prefix.match(/^(.+?)\s+(?:p\s*\d+|part\s*\d+|ep(?:isode)?\s*\d+|第\s*[0-9零〇一二三四五六七八九十百]+\s*[课讲节集章])\s*[:：.．-]?\s*$/i);
    if (numberedSuffix?.[1].trim()) title = numberedSuffix[1].trim();
  }

  let source = "";
  const sourcePrefix = title.match(/^【([^【】]+)】\s*(.+)$/s);
  if (sourcePrefix?.[1].trim() && sourcePrefix[2].trim()) {
    source = sourcePrefix[1].trim();
    title = sourcePrefix[2].trim();
  }

  let subtitle = "";
  const separator = /\s+\|\s+/.exec(title);
  if (separator) {
    const primary = title.slice(0, separator.index).trim();
    const secondary = title.slice(separator.index + separator[0].length).trim();
    if (primary && secondary) {
      title = primary;
      subtitle = secondary;
    }
  }
  return { title, subtitle, source, fullTitle };
}
