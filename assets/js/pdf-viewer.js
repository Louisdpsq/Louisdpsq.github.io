/*
 * Embedded PDF viewer built on PDF.js (Mozilla).
 *
 * Usage: <div class="pdf-viewer" data-pdf="path/to/file.pdf" data-title="..."></div>
 *
 * Features: continuous vertical scrolling, zoom, page navigation,
 * full screen (with a fallback for iPhone) and download of the original file.
 * Pages are rendered only when they come close to the visible area, so long
 * documents stay fast.
 */

const PDFJS_VERSION = "4.10.38";
const PDFJS_BASE = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}/build/`;

// 1 = the document's usual page size (A4 here) fills the viewer width.
// Low steps let a large drawing (up to A0) fit on screen.
const ZOOM_STEPS = [0.1, 0.15, 0.25, 0.33, 0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const MAX_CANVAS_PIXELS = 16_000_000; // stays under mobile Safari's canvas limit

let pdfjsLib = null;

async function loadPdfJs() {
  if (!pdfjsLib) {
    pdfjsLib = await import(`${PDFJS_BASE}pdf.min.mjs`);
    pdfjsLib.GlobalWorkerOptions.workerSrc = `${PDFJS_BASE}pdf.worker.min.mjs`;
  }
  return pdfjsLib;
}

function el(tag, attrs = {}, text = "") {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  if (text) node.textContent = text;
  return node;
}

class PdfViewer {
  constructor(root) {
    this.root = root;
    this.url = root.dataset.pdf;
    this.title = root.dataset.title || "PDF document";
    this.doc = null;
    this.pages = [];      // { el, canvas, viewport, renderedScale, task }
    this.zoom = 1;        // 1 = page width fits the viewer
    this.available = 0;   // inner width of the page area, in CSS pixels
    this.current = 1;
    this.buildInterface();
    this.load();
  }

  buildInterface() {
    const r = this.root;
    r.textContent = "";
    r.setAttribute("role", "region");
    r.setAttribute("aria-label", this.title);

    const bar = el("div", { class: "pdf-toolbar" });

    const nav = el("div", { class: "pdf-group" });
    this.prevBtn = el("button", { type: "button", "aria-label": "Previous page" }, "Prev");
    this.pageInput = el("input", {
      type: "number", min: "1", value: "1", inputmode: "numeric", "aria-label": "Page number",
    });
    this.countLabel = el("span", { class: "pdf-count" }, "/ –");
    this.nextBtn = el("button", { type: "button", "aria-label": "Next page" }, "Next");
    nav.append(this.prevBtn, this.pageInput, this.countLabel, this.nextBtn);

    const zoom = el("div", { class: "pdf-group" });
    this.zoomOutBtn = el("button", { type: "button", "aria-label": "Zoom out" }, "−");
    this.zoomLabel = el("span", { class: "pdf-zoom-level", "aria-live": "polite" }, "100%");
    this.zoomInBtn = el("button", { type: "button", "aria-label": "Zoom in" }, "+");
    this.fitBtn = el("button", { type: "button", "aria-label": "Fit this page to the viewer width" }, "Fit");
    zoom.append(this.zoomOutBtn, this.zoomLabel, this.zoomInBtn, this.fitBtn);

    const actions = el("div", { class: "pdf-group" });
    this.fullBtn = el("button", { type: "button" }, "Full screen");
    this.downloadLink = el("a", { href: this.url, download: "" }, "Download");
    actions.append(this.fullBtn, this.downloadLink);

    bar.append(nav, zoom, actions);

    this.scroller = el("div", { class: "pdf-pages", tabindex: "0", "aria-label": "Document pages" });
    this.status = el("p", { class: "pdf-status" }, "Loading document…");
    this.scroller.append(this.status);

    r.append(bar, this.scroller);

    this.prevBtn.addEventListener("click", () => this.goTo(this.current - 1));
    this.nextBtn.addEventListener("click", () => this.goTo(this.current + 1));
    this.pageInput.addEventListener("change", () => this.goTo(parseInt(this.pageInput.value, 10)));
    this.pageInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") this.goTo(parseInt(this.pageInput.value, 10));
    });
    this.zoomInBtn.addEventListener("click", () => this.stepZoom(1));
    this.zoomOutBtn.addEventListener("click", () => this.stepZoom(-1));
    this.fitBtn.addEventListener("click", () => this.fitCurrentPage());
    this.fullBtn.addEventListener("click", () => this.toggleFullscreen());
    this.scroller.addEventListener("scroll", () => this.onScroll(), { passive: true });

    document.addEventListener("fullscreenchange", () => this.onFullscreenChange());
    document.addEventListener("webkitfullscreenchange", () => this.onFullscreenChange());
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.root.classList.contains("is-expanded")) this.toggleFullscreen();
    });

    this.setControlsEnabled(false);
  }

  setControlsEnabled(on) {
    for (const b of [this.prevBtn, this.nextBtn, this.zoomInBtn, this.zoomOutBtn, this.fitBtn, this.fullBtn]) {
      b.disabled = !on;
    }
    this.pageInput.disabled = !on;
  }

  async load() {
    try {
      const lib = await loadPdfJs();
      this.doc = await lib.getDocument({ url: this.url }).promise;
    } catch (err) {
      console.error(err);
      this.status.textContent = "";
      this.status.append("The viewer could not load. ");
      this.status.append(el("a", { href: this.url, target: "_blank", rel: "noopener" }, "Open the PDF"));
      return;
    }

    const n = this.doc.numPages;
    this.countLabel.textContent = `/ ${n}`;
    this.pageInput.max = String(n);

    // Page sizes are read up front so the scroll height is right from the start.
    const pdfPages = await Promise.all(
      Array.from({ length: n }, (_, i) => this.doc.getPage(i + 1))
    );

    this.status.remove();
    const fragment = document.createDocumentFragment();
    this.pages = pdfPages.map((page, i) => {
      const viewport = page.getViewport({ scale: 1 });
      const box = el("div", { class: "pdf-page", "data-page": String(i + 1), "aria-label": `Page ${i + 1}` });
      fragment.append(box);
      return { page, el: box, canvas: null, viewport, renderedScale: 0, task: null };
    });
    // Pages sit in a stack the width of the viewer: small pages are centred,
    // large drawings overflow to the right and scroll sideways.
    this.stack = el("div", { class: "pdf-stack" });
    this.stack.append(fragment);
    this.scroller.append(this.stack);

    // All pages share one scale: the most common page width (A4 in the report)
    // fits the viewer, and larger sheets keep their true size relative to it.
    const widths = new Map();
    for (const p of this.pages) {
      const w = Math.round(p.viewport.width);
      widths.set(w, (widths.get(w) || 0) + 1);
    }
    this.baseWidth = [...widths.entries()].sort((a, b) => b[1] - a[1])[0][0];

    this.observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const p = this.pages[Number(entry.target.dataset.page) - 1];
        p.visible = entry.isIntersecting;
        if (p.visible) this.render(p);
      }
    }, { root: this.scroller, rootMargin: "150% 0px" });
    this.pages.forEach((p) => this.observer.observe(p.el));

    new ResizeObserver(() => this.layout(true)).observe(this.scroller);

    this.layout();
    this.setControlsEnabled(true);
    this.updateNav();
  }

  // Recompute page box sizes for the current zoom; keep the reading position.
  layout(keepPosition = false) {
    if (!this.pages.length) return;
    const style = getComputedStyle(this.scroller);
    const available = this.scroller.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    if (available <= 0) return;

    if (keepPosition && Math.abs(available - this.available) < 1 && this.laidOut) return;

    const anchor = this.readingPosition();
    this.available = available;
    this.laidOut = true;
    this.applySizes(anchor);
  }

  // Size every page box for the current zoom, then re-render visible pages.
  // At 100% an A4 page fills the viewer width; an A3 drawing is about 2× wider.
  applySizes(anchor) {
    for (const p of this.pages) {
      const scale = this.scaleFor(p);
      p.el.style.width = `${Math.floor(p.viewport.width * scale)}px`;
      p.el.style.height = `${Math.floor(p.viewport.height * scale)}px`;
    }
    this.restorePosition(anchor);
    this.zoomLabel.textContent = `${Math.round(this.zoom * 100)}%`;
    this.zoomOutBtn.disabled = this.zoom <= ZOOM_STEPS[0];
    this.zoomInBtn.disabled = this.zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1];
    for (const p of this.pages) if (p.visible) this.render(p);
  }

  scaleFor() {
    return (this.available * this.zoom) / this.baseWidth;
  }

  readingPosition() {
    if (!this.laidOut) return null;
    const p = this.pages[this.current - 1];
    const offset = this.scroller.scrollTop - p.el.offsetTop;
    return {
      index: this.current - 1,
      fraction: offset / p.el.offsetHeight,
      x: this.scroller.scrollWidth > this.scroller.clientWidth
        ? (this.scroller.scrollLeft + this.scroller.clientWidth / 2) / this.scroller.scrollWidth
        : 0.5,
    };
  }

  restorePosition(anchor) {
    if (!anchor) return;
    const p = this.pages[anchor.index];
    this.scroller.scrollTop = p.el.offsetTop + anchor.fraction * p.el.offsetHeight;
    this.scroller.scrollLeft = anchor.x * this.scroller.scrollWidth - this.scroller.clientWidth / 2;
  }

  async render(p) {
    const scale = this.scaleFor(p);
    if (p.renderedScale === scale) return;
    if (p.task) p.task.cancel();

    const ratio = window.devicePixelRatio || 1;
    let outputScale = scale * ratio;
    const pixels = p.viewport.width * p.viewport.height * outputScale * outputScale;
    if (pixels > MAX_CANVAS_PIXELS) outputScale *= Math.sqrt(MAX_CANVAS_PIXELS / pixels);

    const viewport = p.page.getViewport({ scale: outputScale });
    const canvas = el("canvas");
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);

    p.task = p.page.render({ canvasContext: canvas.getContext("2d"), viewport });
    try {
      await p.task.promise;
    } catch (err) {
      if (err && err.name === "RenderingCancelledException") return;
      console.error(err);
      return;
    } finally {
      p.task = null;
    }

    if (p.canvas) p.canvas.remove();
    p.el.append(canvas);
    p.canvas = canvas;
    p.renderedScale = scale;
  }

  onScroll() {
    if (this.scrollFrame) return;
    this.scrollFrame = requestAnimationFrame(() => {
      this.scrollFrame = null;
      const middle = this.scroller.scrollTop + this.scroller.clientHeight * 0.3;
      let lo = 0;
      let hi = this.pages.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (this.pages[mid].el.offsetTop <= middle) lo = mid; else hi = mid - 1;
      }
      if (this.current !== lo + 1) {
        this.current = lo + 1;
        this.updateNav();
      }
    });
  }

  updateNav() {
    this.pageInput.value = String(this.current);
    this.prevBtn.disabled = this.current <= 1;
    this.nextBtn.disabled = this.current >= this.pages.length;
  }

  goTo(n) {
    if (!this.pages.length || Number.isNaN(n)) {
      this.updateNav();
      return;
    }
    n = Math.min(Math.max(1, n), this.pages.length);
    const style = getComputedStyle(this.scroller);
    const box = this.pages[n - 1].el;
    this.scroller.scrollTop = box.offsetTop - parseFloat(style.paddingTop);
    this.scroller.scrollLeft = box.offsetLeft + box.offsetWidth / 2 - this.scroller.clientWidth / 2;
    this.current = n;
    this.updateNav();
  }

  // Fit the current page's width to the viewer (100% on an A4 page,
  // less on a large drawing so the whole sheet is visible).
  fitCurrentPage() {
    const p = this.pages[this.current - 1];
    if (!p) return;
    this.setZoom(this.baseWidth / p.viewport.width);
    this.goTo(this.current);
  }

  stepZoom(direction) {
    const i = ZOOM_STEPS.findIndex((z) => z >= this.zoom - 0.001);
    const next = ZOOM_STEPS[Math.min(Math.max(0, i + direction), ZOOM_STEPS.length - 1)];
    this.setZoom(next);
  }

  setZoom(z) {
    const anchor = this.readingPosition();
    this.zoom = z;
    this.applySizes(anchor);
  }

  isFullscreen() {
    return (document.fullscreenElement || document.webkitFullscreenElement) === this.root
      || this.root.classList.contains("is-expanded");
  }

  toggleFullscreen() {
    const native = this.root.requestFullscreen || this.root.webkitRequestFullscreen;
    if (this.isFullscreen()) {
      if (this.root.classList.contains("is-expanded")) {
        this.root.classList.remove("is-expanded");
        document.body.classList.remove("no-scroll");
        this.onFullscreenChange();
      } else {
        (document.exitFullscreen || document.webkitExitFullscreen).call(document);
      }
    } else if (native) {
      const request = native.call(this.root);
      if (request && request.catch) request.catch(() => this.expandFallback());
      // Some embedded browsers neither grant nor refuse the request.
      setTimeout(() => {
        if (!this.isFullscreen()) this.expandFallback();
      }, 1000);
    } else {
      this.expandFallback();
    }
  }

  expandFallback() {
    this.root.classList.add("is-expanded");
    document.body.classList.add("no-scroll");
    this.onFullscreenChange();
  }

  onFullscreenChange() {
    const on = this.isFullscreen();
    this.fullBtn.textContent = on ? "Exit full screen" : "Full screen";
    this.layout(true);
    if (on) this.scroller.focus({ preventScroll: true });
  }
}

document.querySelectorAll(".pdf-viewer[data-pdf]").forEach((root) => new PdfViewer(root));
