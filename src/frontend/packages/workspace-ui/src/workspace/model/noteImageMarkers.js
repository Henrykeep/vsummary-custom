export function createNoteImageMarkerPattern() {
  return /\[\[IMG:(\d+(?::\d{2}){1,2}(?:\.\d+)?|\d+(?:\.\d+)?)\]\]/g;
}
