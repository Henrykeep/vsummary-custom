# Tablet learning layout, December 4

The previous tablet view stacked an application bar, course header, horizontal
tool navigation and panel header above the lesson. Mindmap generation controls
used additional rows, while large maps intentionally started at 100% scale and
could lose their upper and lower branches outside the visible canvas.

The published layout gives a simple horizontal pair equal width and places the
learning navigation in its own column on the right. Expanded navigation is 64px;
collapsed navigation is 48px and retains accessible, directly clickable icons.
The application bar is 40px, or 44px for touch input. Split mode removes the
duplicated course header and horizontal tabs. The course list starts closed in
split mode and remains available from the application bar.

At 1024×768 with touch input, each pane is 480px wide with the navigation open,
and 488px with it collapsed. Both content panes start at y=84. Horizontal pairs
at 1366px and 912px also remain equal and aligned. At phone widths below 640px,
navigation moves to a scrollable bottom row and study panels stack vertically.
These dimensions are CSS pixels and exclude browser chrome.

Simple saved horizontal pairs start at 50/50. The user can resize them during
the session and restore them with “左右等分”. More complex saved arrangements
remain intact. Changing a vertical pair to horizontal passes through the
existing unsaved-edit guard. Selecting any learning tool in a video pair now
targets the reading pane, preserving the same video element. Playback source,
HLS fallback and learning-progress APIs were not changed.

The map opens with all its branches fitted to the visible canvas. Generation
depth, regeneration and SVG export are available through “工具”; opening that
disclosure does not generate anything. Its expanded area participates in layout
instead of covering nodes. The details area starts as a single line and expands
after explicit node selection. Manual pan and zoom survive resizes; “全图”
restores fitting. A large map necessarily uses smaller labels in its overview;
zoom and node details remain available for reading.

The focus-reading title and actions remain available. An independent review
caught the immersive outline's old fixed position overlapping the new dock. It
now renders inside the visible reading pane, follows its actual width, remains
available while the document scrolls, and opens toward the document.

## Validation

- Focused navigation, layout, editing guards, learning progress and map tests
  passed. The layout agent initially ran 8 files/161 tests, then reran the two
  affected suites after adding the equalize guard (62 tests). Map validation
  passed 5 files/75 tests. Immersive placement passed its focused tests and an
  independent review (3 files/27 tests).
- Existing video HLS and video layout tests passed again: 2 files/47 tests.
- Actual application tests with isolated API fixtures passed on Chromium and
  WebKit at 1366×914, 1024×768, 912×684 and 390×844. They check equal widths,
  alignment, no dock overlap, expand/collapse, 55-node initial fitting, tool
  disclosure fitting, touch targets and the same mounted video element while
  switching map, practice and summary.
- Immersive directory hit tests passed on both engines at 1024×768, 1366×914
  and 1440×560, with every visible navigation tab checked in both dock states.
  Directory jumps and switching to notes also passed.
- Phone long-title/action layout and keyboard focus, long-document independent
  scrolling, and custom layouts with unsaved-edit protection passed.
- The final built HTML/assets were exercised with the current course's 86-node
  map copied by a read-only GET into local fixtures. Both the map/pair test and
  immersive test passed. This test used local synthetic video and no production
  mutation requests.
- Vite production build, workspace UI boundary check and `git diff --check`
  passed. No dependencies or browsers were installed. The tiny video fixture is
  a generated two-second solid-color H.264 clip, 1641 bytes, for layout only.

Windows Playwright WebKit does not provide the target iPad's media decoder.
Layout tests do not wait for H.264 metadata there and are not a new playback
acceptance claim. Existing user acceptance of the native-HLS playback remains
separate. An old phone export-menu expectation was updated to the new adjacent
“复制当前学习位置链接” control; Escape and forward/backward tab behavior passed.

## Publication

Published on **2026-12-04 20:33:58 Asia/Shanghai** by copying hashed assets first
and atomically replacing `src/frontend/dist/index.html`. Old assets and the
previous HTML were retained for rollback. No backend restart was required.

- Entry: `/assets/index-CS0t2u0c.js`
- CSS: `/assets/style-u_J7JLA1.css`
- HTML SHA-256: `acf17cc201434ff652fa0b6c8517b9e5cccf3843c4f1573d41e5fc08f52a8957`
- Public HTML, JavaScript, stylesheet and authenticated health all returned 200.

Evidence is under `.cache/quality-tests/workspace-layout-20261204/`, including
`publication.json`, `public-deployed.json`, per-viewport geometry and screenshots,
`built-real-map/`, `webkit-final/`, and the two immersive test folders.
Standalone map validation is under `.cache/quality-tests/mindmap-layout-20261204/`.

The Runner frontend teammate has the user's follow-up to inspect further tablet
improvements against this published version. That subsequent work is separate
from the reviewed implementation and evidence recorded here.
