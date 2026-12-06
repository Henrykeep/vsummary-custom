import { useEffect, useId, useRef, useState } from "react";
import { Markmap } from "markmap-view";
import * as d3 from "d3";
import { ChevronDown, Minus, Plus, Scan, SlidersHorizontal } from "lucide-react";
import { MindmapNodeDetails } from "./shared/MindmapNodeDetails";

/**
 * markmap 默认值不适合这里的窄面板场景，统一在这里覆盖：
 *
 * - 初始显示整张图；手动移动或缩放后不再自动重置视角。
 * - fitRatio: 默认 0.95，配合外层卡片内边距会形成两层留白，收紧到 0.98。
 * - colorFreezeLevel: 默认按完整层级路径取色（如 0.2.1，每层都换色），
 *   导致橙/粉/紫/青混排、颜色无任何含义。截断路径再取色后，
 *   同一分支的子孙节点共色，颜色即"一级分类"。
 *
 *   注意取值是 2 而不是 1：根节点自身占第 0 段（path="0"），
 *   一级分支是 "0.1"、"0.2"…。freeze=1 会把所有一级分支截成同一个 "0"，
 *   结果是整张图只剩一种颜色；freeze=2 才能让每个一级分支各得一个颜色，
 *   且该分支下所有层级保持同色。
 */
export const MARKMAP_OPTIONS = {
  autoFit: false,
  fitRatio: 0.98,
  maxInitialScale: 1,
  colorFreezeLevel: 2,
};

const zoomButtonClass = "workspace-mindmap-zoom-action";
const labelStyles = ".mindmap-svg .markmap-foreign>div>div{max-width:100%;overflow-wrap:anywhere}.mindmap-svg .markmap-foreign pre,.mindmap-svg .markmap-foreign code{white-space:pre-wrap;overflow-wrap:anywhere}";

function layoutForWidth(width) {
  if (width >= 640) return { maxWidth: 240, spacingHorizontal: 48 };
  if (width >= 420) return { maxWidth: 196, spacingHorizontal: 30 };
  return { maxWidth: width < 360 ? 112 : 144, spacingHorizontal: 24 };
}

function findNode(root, id) {
  if (!root || !id) return null;
  if (root.id === id) return root;
  for (const child of root.children || []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

export function MindmapCanvas({ root, selectedNodeId, onSelectNode, markmapRef, theme, controls, children, sourceNavigation = true }) {
  const svgRef = useRef(null);
  const mmRef = useRef(null);
  const camera = useRef("fit");
  const toolsButtonRef = useRef(null);
  const [toolsOpenFor, setToolsOpenFor] = useState(null);
  const [detailsOpenFor, setDetailsOpenFor] = useState(null);
  const toolsOpen = toolsOpenFor === root;
  const detailsOpen = detailsOpenFor === root;
  const [localSelection, setLocalSelection] = useState(null);
  const currentNode = findNode(root, localSelection?.root === root ? localSelection.id : selectedNodeId) || root;
  const activeNodeId = currentNode?.id;
  const selection = useRef({ selectedNodeId: activeNodeId });
  const [scale, setScale] = useState(1);
  const helpId = useId();
  const toolsId = useId();
  const detailsId = useId();

  useEffect(() => {
    selection.current = { selectedNodeId: activeNodeId };
  }, [activeNodeId]);

  useEffect(() => {
    if (!root || !svgRef.current) {
      mmRef.current?.destroy();
      mmRef.current = null;
      return;
    }

    mmRef.current?.destroy();

    const element = svgRef.current;
    const data = convertToMarkmapNode(root);
    const mm = Markmap.create(element, {
      ...MARKMAP_OPTIONS,
      ...layoutForWidth(element.clientWidth),
      duration: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? 0 : 200,
    });
    // A pending D3 transition may finish after split mode detaches this SVG.
    // Its default extent resolves SVG percentages, which fail on detached elements.
    mm.zoom.extent(() => [[0, 0], [element.clientWidth, element.clientHeight]]);
    mm.svg.style("--markmap-font", `400 15px/22px ${getComputedStyle(element).fontFamily}`);
    // Keep wrapping rules inside the SVG so the exported file retains every label.
    mm.svg.append("style").attr("data-mindmap-label-style", "").text(labelStyles);
    mmRef.current = mm;
    if (markmapRef) markmapRef.current = mm;
    camera.current = "fit";
    let ready = false;
    let resizeRevision = 0;
    const frameOnResize = async () => {
      if (!ready || mmRef.current !== mm || !element.isConnected || !element.clientWidth || !element.clientHeight) return;
      const revision = ++resizeRevision;
      const options = layoutForWidth(element.clientWidth);
      if (mm.options.maxWidth !== options.maxWidth) {
        mm.setOptions({ ...options, autoFit: false });
        await mm.renderData();
      }
      if (!ready || mmRef.current !== mm || !element.isConnected || revision !== resizeRevision) return;
      mm.options.autoFit = camera.current === "fit";
      if (camera.current === "fit") mm.fit();
    };
    // A pointer down also starts a D3 gesture when the user only clicks a node.
    // Keep fitting until the gesture actually moves or zooms the canvas.
    mm.zoom.on("zoom.mindmap-view", (event) => {
      if (event.sourceEvent) {
        camera.current = "manual";
        mm.options.autoFit = false;
      }
    }).on("end.mindmap-view", (event) => setScale(event.transform.k));
    const observer = new ResizeObserver(frameOnResize);
    observer.observe(element);
    mm.setData(data).then(() => {
      if (mmRef.current !== mm || !element.isConnected) return;
      ready = true;
      syncAccessibleNodes();
      frameOnResize();
    });

    const preventTextSelection = (event) => {
      if (event.target.closest(".markmap-node")) {
        event.preventDefault();
      }
    };
    const selectNode = (nodeElement) => {
      if (!nodeElement) return;
      const nodeData = d3.select(nodeElement).datum();
      if (!nodeData) return;
      setLocalSelection({ root, id: nodeData.payload?.id });
      setDetailsOpenFor(root);
    };
    const syncAccessibleNodes = () => {
      element.querySelectorAll("g.markmap-node").forEach((node) => {
        const data = node.__data__;
        const selected = data?.payload?.id === selection.current.selectedNodeId;
        node.setAttribute("tabindex", "0");
        node.setAttribute("role", "button");
        node.setAttribute("aria-label", `查看知识点：${findNode(root, data?.payload?.id)?.title || node.textContent}`);
        node.setAttribute("aria-pressed", String(selected));
        node.classList.toggle("mindmap-selected", selected);
        if (data?.children?.length) node.setAttribute("aria-expanded", String(!data.payload?.fold));
        else node.removeAttribute("aria-expanded");
      });
    };
    const nodesObserver = new MutationObserver(syncAccessibleNodes);
    nodesObserver.observe(element, { childList: true, subtree: true });
    const activateWithKeyboard = (event) => {
      const node = event.target.closest(".markmap-node");
      if (!node) return;
      const data = node.__data__;
      if (["ArrowLeft", "ArrowRight"].includes(event.key) && data?.children?.length) {
        event.preventDefault();
        event.stopPropagation();
        if ((event.key === "ArrowLeft") !== Boolean(data.payload?.fold)) {
          // A quick re-open must cancel the previous collapse's delayed removal.
          mm.g.selectAll("*").interrupt();
          mm.toggleNode(data).then(() => {
            if (mmRef.current === mm && element.isConnected) syncAccessibleNodes();
          });
        }
        return;
      }
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      event.stopPropagation();
      selectNode(node);
    };
    const revealFocusedNode = (event) => {
      const node = event.target.closest(".markmap-node");
      if (!node) return;
      const bounds = element.getBoundingClientRect();
      const rect = node.getBoundingClientRect();
      const dx = rect.left < bounds.left + 16 ? bounds.left + 16 - rect.left : rect.right > bounds.right - 16 ? bounds.right - 16 - rect.right : 0;
      const dy = rect.top < bounds.top + 16 ? bounds.top + 16 - rect.top : rect.bottom > bounds.bottom - 16 ? bounds.bottom - 16 - rect.bottom : 0;
      if (!dx && !dy) return;
      camera.current = "manual";
      mm.options.autoFit = false;
      const scale = d3.zoomTransform(element).k;
      mm.svg.interrupt().call(mm.zoom.translateBy, dx / scale, dy / scale);
    };
    element.addEventListener("mousedown", preventTextSelection, true);
    element.addEventListener("keydown", activateWithKeyboard);
    element.addEventListener("focusin", revealFocusedNode);

    const svg = d3.select(svgRef.current);
    svg.on("mouseover.mindmap-hover", (event) => {
      event.target.closest(".markmap-node")?.classList.add("mindmap-hovered");
    });
    svg.on("mouseout.mindmap-hover", (event) => {
      const node = event.target.closest(".markmap-node");
      if (node && !node.contains(event.relatedTarget)) {
        node.classList.remove("mindmap-hovered");
      }
    });
    svg.on("click.mindmap-select", (event) => {
      if (event.target instanceof SVGCircleElement) {
        return;
      }
      const target = event.target.closest(".markmap-node");
      if (!target) return;
      event.preventDefault();
      selectNode(target);
    });

    return () => {
      ready = false;
      resizeRevision += 1;
      mm.options.autoFit = false;
      observer.disconnect();
      nodesObserver.disconnect();
      mm.zoom.on(".mindmap-view", null);
      svg.interrupt().on(".mindmap-hover", null).on(".mindmap-select", null);
      element.removeEventListener("mousedown", preventTextSelection, true);
      element.removeEventListener("keydown", activateWithKeyboard);
      element.removeEventListener("focusin", revealFocusedNode);
      mm.destroy();
      mmRef.current = null;
      if (markmapRef) markmapRef.current = null;
    };
  }, [root, markmapRef]);

  useEffect(() => {
    const svg = mmRef.current?.svg?.node();
    if (!svg || !root) return;
    const isDark = resolveDarkTheme(theme);
    if (isDark) {
      svg.classList.add("markmap-dark");
    } else {
      svg.classList.remove("markmap-dark");
    }
    applyMindmapTheme(svg);
  }, [root, theme]);

  useEffect(() => {
    if (!svgRef.current || !activeNodeId) return;
    const svg = svgRef.current;
    svg.querySelectorAll(".mindmap-selected").forEach((el) =>
      el.classList.remove("mindmap-selected")
    );
    svg.querySelectorAll("g.markmap-node").forEach((g) => {
      const data = g.__data__;
      g.setAttribute("aria-pressed", String(data?.payload?.id === activeNodeId));
      if (data?.payload?.id === activeNodeId) {
        g.classList.add("mindmap-selected");
      }
    });
  }, [activeNodeId, root]);

  if (!root) {
    return (
      <div className="p-8 text-subtle text-sm text-center">
        当前没有导图数据。
      </div>
    );
  }

  function zoomBy(factor) {
    const map = mmRef.current;
    if (!map) return;
    camera.current = "manual";
    map.options.autoFit = false;
    const svg = map.svg.interrupt();
    const current = d3.zoomTransform(svg.node()).k;
    const target = factor > 1 ? Math.max(current, Math.min(4, current * factor)) : Math.min(current, Math.max(0.1, current * factor));
    svg.call(map.zoom.scaleBy, target / current);
  }

  function fitMap() {
    const map = mmRef.current;
    if (!map) return;
    camera.current = "fit";
    map.options.autoFit = true;
    map.fit();
  }

  function panWithKeyboard(event) {
    const pan = { ArrowLeft: [64, 0], ArrowRight: [-64, 0], ArrowUp: [0, 64], ArrowDown: [0, -64] }[event.key];
    const map = mmRef.current;
    if (!pan || !map || event.target !== svgRef.current || event.altKey || event.metaKey || event.ctrlKey) return;
    event.preventDefault();
    camera.current = "manual";
    map.options.autoFit = false;
    const svg = map.svg.interrupt();
    const current = d3.zoomTransform(svg.node()).k;
    svg.call(map.zoom.translateBy, pan[0] / current, pan[1] / current);
  }

  function closeToolsOnEscape(event) {
    if (event.key !== "Escape" || !toolsOpen) return;
    event.preventDefault();
    event.stopPropagation();
    setToolsOpenFor(null);
    toolsButtonRef.current?.focus();
  }

  return (
    <div className="workspace-mindmap-canvas flex h-full w-full min-h-0 min-w-0 flex-col">
      <div className="workspace-mindmap-toolbar" onKeyDown={closeToolsOnEscape}>
        <div className="workspace-mindmap-view-controls">
          <div role="group" aria-label="导图缩放" className="workspace-mindmap-zoom">
            <button type="button" className={zoomButtonClass} aria-label="缩小导图" title="缩小导图" onClick={() => zoomBy(1 / 1.4)} disabled={scale <= 0.1}><Minus size={16} aria-hidden="true" /></button>
            <span className="min-w-[4ch] text-center font-medium tabular-nums text-subtle">{Math.round(scale * 100)}%</span>
            <button type="button" className={zoomButtonClass} aria-label="放大导图" title="放大导图" onClick={() => zoomBy(1.4)} disabled={scale >= 4}><Plus size={16} aria-hidden="true" /></button>
            <button type="button" className={zoomButtonClass} aria-label="查看全图" title="缩放至整个导图" onClick={fitMap}><Scan size={16} aria-hidden="true" />全图</button>
          </div>
          <span className="workspace-mindmap-pan-hint" aria-hidden="true">拖动可移动</span>
        </div>
        {controls ? <button ref={toolsButtonRef} type="button" className="workspace-mindmap-control-action workspace-mindmap-tools-toggle"
          aria-expanded={toolsOpen} aria-controls={toolsId} aria-label={toolsOpen ? "收起导图工具" : "展开导图工具"}
          onClick={() => setToolsOpenFor(toolsOpen ? null : root)}>
          <SlidersHorizontal size={15} aria-hidden="true" /><span>工具</span><ChevronDown size={13} aria-hidden="true" />
        </button> : null}
        <span id={helpId} className="sr-only">拖动或用方向键移动画布，点击全图可看到整个导图。按 Tab 选择知识点，按 Enter 或空格阅读解释；在知识点上按左右方向键收起或展开分支，再通过查看对应原文回到课程。</span>
        {children}
      </div>
      {controls ? <div id={toolsId} hidden={!toolsOpen} className="workspace-mindmap-tools-panel" onKeyDown={closeToolsOnEscape}>
        {controls}
      </div> : null}
      <div className="relative min-h-0 flex-1">
        <svg ref={svgRef} role="group" tabIndex={0} aria-label="思维导图画布" aria-describedby={helpId} onKeyDown={panWithKeyboard}
          className="mindmap-svg absolute inset-0 h-full w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/60"
          style={{ background: "transparent", userSelect: "none", WebkitUserSelect: "none" }} />
      </div>
      <div className="workspace-mindmap-inspector">
        <button type="button" className="workspace-mindmap-details-toggle" aria-expanded={detailsOpen} aria-controls={detailsId}
          aria-label={detailsOpen ? "收起知识点详情" : "展开知识点详情"} onClick={() => setDetailsOpenFor(detailsOpen ? null : root)}>
          <span className="workspace-mindmap-details-label">知识点</span><span className="workspace-mindmap-details-title">{currentNode.title}</span>
          <ChevronDown size={14} aria-hidden="true" />
        </button>
        <div id={detailsId} hidden={!detailsOpen} className="workspace-mindmap-details-panel">
          <MindmapNodeDetails node={currentNode} onOpenSource={sourceNavigation ? onSelectNode : null} sourceNavigation={sourceNavigation} />
        </div>
      </div>
    </div>
  );
}

function convertToMarkmapNode(node) {
  return {
    // Markmap inserts content as HTML; these titles are source/model text, not markup.
    content: String(node.title ?? "").replace(/[&<>"']/g, (character) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    })[character]),
    payload: {
      id: node.id,
      summary: node.summary,
      startSeconds: node.start_seconds,
      endSeconds: node.end_seconds,
    },
    children: (node.children || []).map(convertToMarkmapNode),
  };
}

function resolveDarkTheme(theme) {
  return theme === "dark" || ((theme == null || theme === "system") && document.documentElement.classList.contains("dark"));
}

// The theme variables switch with the .dark class, so one set of values covers both modes.
function applyMindmapTheme(svg) {
  if (!svg.style?.setProperty) return;
  svg.style.setProperty("--markmap-text-color", "rgb(var(--strong))");
  svg.style.setProperty("--markmap-code-color", "rgb(var(--body))");
  svg.style.setProperty("--markmap-code-bg", "rgb(var(--soft))");
  svg.style.setProperty("--markmap-circle-open-bg", "rgb(var(--surface))");
}
