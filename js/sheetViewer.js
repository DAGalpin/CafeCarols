import { detectKeyFromPageText } from './musicTheory.js';
import {
  DEFAULT_PAGINATION_SCROLL_STYLE,
  PAGINATION_SCROLL_STYLES,
  clampPaginationZoom,
  computeCameraTranslation,
  computeFocusFromTranslation,
  normalizePaginationScrollStyle,
} from './paginationEngine.js';

const PDFJS_CDN_URL = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.8.69/build/pdf.min.mjs';
const PDFJS_WORKER_URL = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.8.69/build/pdf.worker.min.mjs';

/**
 * Interactive zoomable, pannable, swipeable sheet music viewer with a coordinate-locked
 * high-DPI Canvas note-highlighting layer for SATB Practice Mode and tap-to-play / hold-to-jump.
 *
 * Bundled CafeCarols2026.pdf renders directly from pre-optimized lossless page images (100% offline,
 * zero CDN dependency). User-selected external PDFs load client-side via PDF.js on demand.
 */
export class SheetMusicViewer {
  constructor(stageEl, {
    onNoteTap,
    onNoteLongPress,
    onPaginationTap,
    onPaginationViewportChanged,
    onPaginationZoomPinchUpdate,
    onPaginationCameraSettled,
    onSwipePage,
    onZoomChange,
    onExternalPageKeyDetected,
  }) {
    this.stageEl = stageEl;
    this.onNoteTap = onNoteTap;
    this.onNoteLongPress = onNoteLongPress;
    this.onPaginationTap = onPaginationTap;
    this.onPaginationViewportChanged = onPaginationViewportChanged;
    this.onPaginationZoomPinchUpdate = onPaginationZoomPinchUpdate;
    this.onPaginationCameraSettled = onPaginationCameraSettled;
    this.onSwipePage = onSwipePage;
    this.onZoomChange = onZoomChange;
    this.onExternalPageKeyDetected = onExternalPageKeyDetected;

    this.frameEl = stageEl.querySelector('#sheet-page-frame');
    this.imgEl = stageEl.querySelector('#sheet-page-img');
    this.pdfCanvasEl = stageEl.querySelector('#sheet-pdf-canvas');
    this.overlayCanvasEl = stageEl.querySelector('#sheet-highlight-canvas');
    this.loadingEl = stageEl.querySelector('#sheet-loading-indicator');

    this.currentPageIndex = 0;
    this.totalPages = 52;
    this.isBundled = true;
    this.externalPdfDoc = null;
    this.externalPageCache = new Map();
    this.renderToken = 0;

    // Preloaded bundled page image cache
    this.preloadedImages = new Map();

    // Transform state (scale 1..3.5, translation in px)
    this.scale = 1;
    this.tx = 0;
    this.ty = 0;

    // Single-carol dynamic Tap-to-Paginate / Practice-Follow camera state
    this.isPaginationMode = false;
    this.enableTapToTurn = false;
    this.activePaginationStep = null;
    this.paginationZoom = 2.0;
    this.paginationScrollStyle = DEFAULT_PAGINATION_SCROLL_STYLE;
    this.didPinchInGesture = false;
    this.didManualPanInGesture = false;
    this.lastReportedViewport = { w: 0, h: 0 };

    // Highlight state
    this.highlightedNotes = [];
    this.tappedNote = null;

    // Gesture tracking
    this.pointers = new Map(); // pointerId -> { x, y }
    this.dragStart = null;
    this.pinchStartDist = null;
    this.pinchStartScale = 1;
    this.movedDuringTap = false;
    this.longPressTimer = null;
    this.longPressFired = false;
    this.lastTapTime = 0;
    this.lastTapPos = null;

    this.initEvents();
  }

  initEvents() {
    this.imgEl.addEventListener('load', () => {
      this.loadingEl.classList.add('is-hidden');
      this.syncOverlayCanvasSize();
      this.reportViewportMetrics();
      if (this.isPaginationMode && this.activePaginationStep) {
        this.applyPaginationCamera(false);
      }
      this.drawHighlights();
    });

    // ResizeObserver keeps highlight canvas & dynamic pagination windows synced on resize/rotation
    this.resizeObserver = new ResizeObserver(() => {
      this.syncOverlayCanvasSize();
      this.reportViewportMetrics();
      if (this.isPaginationMode && this.activePaginationStep) {
        this.applyPaginationCamera(false);
      } else {
        this.clampTranslation();
        this.applyTransform();
      }
      this.drawHighlights();
    });
    this.resizeObserver.observe(this.frameEl);
    this.resizeObserver.observe(this.stageEl);

    // Wheel zoom (Ctrl+wheel or trackpad pinch)
    this.stageEl.addEventListener('wheel', (e) => {
      if (e.ctrlKey) {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.12 : 0.89;
        if (this.isPaginationMode) {
          const nextZoom = clampPaginationZoom(this.scale * factor);
          this.setZoom(nextZoom, e.clientX, e.clientY);
          const focus = this.getCurrentNormalizedFocus();
          if (this.onPaginationCameraSettled) {
            this.onPaginationCameraSettled(this.scale, focus.focusX, focus.focusY, true);
          }
        } else {
          this.setZoom(this.scale * factor, e.clientX, e.clientY);
        }
      }
    }, { passive: false });

    // Pointer Events for tap, long-press, double-tap zoom, pinch zoom, pan, and swipe
    this.stageEl.addEventListener('pointerdown', (e) => this.handlePointerDown(e));
    window.addEventListener('pointermove', (e) => this.handlePointerMove(e));
    window.addEventListener('pointerup', (e) => this.handlePointerUp(e));
    window.addEventListener('pointercancel', (e) => this.handlePointerUp(e));

    // Context menu (right-click) on sheet music jumps practice playhead to clicked note!
    this.frameEl.addEventListener('contextmenu', (e) => {
      const coords = this.clientToNormalized(e.clientX, e.clientY);
      if (coords && this.isBundled) {
        e.preventDefault();
        this.onNoteLongPress(this.currentPageIndex, coords.nx, coords.ny);
      }
    });
  }

  useBundledSongbook(pageCount) {
    this.isBundled = true;
    this.totalPages = pageCount;
    this.externalPdfDoc = null;
    this.externalPageCache.clear();
    this.pdfCanvasEl.classList.add('is-hidden');
    this.imgEl.classList.remove('is-hidden');
  }

  async loadExternalPdfFile(file) {
    const buffer = await file.arrayBuffer();
    let pdfjs;
    try {
      pdfjs = await import(/* @vite-ignore */ PDFJS_CDN_URL);
      pdfjs.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
    } catch {
      throw new Error('Opening custom external PDFs requires an internet connection to load PDF.js. The bundled CafeCarols2026.pdf works 100% offline.');
    }

    const loadingTask = pdfjs.getDocument({ data: new Uint8Array(buffer) });
    const pdfDoc = await loadingTask.promise;

    this.isBundled = false;
    this.externalPdfDoc = pdfDoc;
    this.totalPages = pdfDoc.numPages;
    this.externalPageCache.clear();
    this.imgEl.classList.add('is-hidden');
    this.pdfCanvasEl.classList.remove('is-hidden');

    return {
      title: file.name.replace(/\.pdf$/i, ''),
      pageCount: pdfDoc.numPages,
    };
  }

  bundledPageUrl(pageIndex) {
    const num = String(pageIndex + 1).padStart(2, '0');
    return `assets/pages/page-${num}.png`;
  }

  prewarmBundledPage(pageIndex) {
    if (!this.isBundled || pageIndex < 0 || pageIndex >= this.totalPages) return;
    if (this.preloadedImages.has(pageIndex)) return;
    const img = new Image();
    img.src = this.bundledPageUrl(pageIndex);
    this.preloadedImages.set(pageIndex, img);
  }

  async showPage(pageIndex, { slideDirection = 0 } = {}) {
    const clamped = Math.max(0, Math.min(this.totalPages - 1, pageIndex));
    this.currentPageIndex = clamped;
    this.resetZoom(false);
    const token = ++this.renderToken;
    const useSmoothSlide = slideDirection !== 0 &&
      this.paginationScrollStyle === PAGINATION_SCROLL_STYLES.FAST_SMOOTH;

    if (this.isBundled) {
      this.pdfCanvasEl.classList.add('is-hidden');
      this.imgEl.classList.remove('is-hidden');
      const url = this.bundledPageUrl(clamped);
      const cached = this.preloadedImages.get(clamped);
      if (!cached || !cached.complete) {
        this.loadingEl.classList.remove('is-hidden');
      }
      this.imgEl.alt = `Cafe Carols 2026 — Page ${clamped + 1}`;
      if (this.imgEl.getAttribute('src') !== url) {
        this.imgEl.src = url;
      } else {
        this.loadingEl.classList.add('is-hidden');
      }
      // Pre-warm adjacent pages for instant page turns
      this.prewarmBundledPage(clamped + 1);
      this.prewarmBundledPage(clamped - 1);
      if (this.isPaginationMode && this.activePaginationStep) {
        this.applyPaginationCamera(false, { slideDirection: useSmoothSlide ? slideDirection : 0 });
      }
      this.drawHighlights();
      return;
    }

    // Render external PDF page client-side
    if (!this.externalPdfDoc) return;
    this.loadingEl.classList.remove('is-hidden');
    try {
      const page = await this.externalPdfDoc.getPage(clamped + 1);
      if (token !== this.renderToken) return;

      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const baseViewport = page.getViewport({ scale: 1 });
      const targetWidth = Math.min(1600, Math.max(900, this.stageEl.clientWidth * dpr));
      const scale = targetWidth / baseViewport.width;
      const viewport = page.getViewport({ scale });

      this.pdfCanvasEl.width = Math.round(viewport.width);
      this.pdfCanvasEl.height = Math.round(viewport.height);
      const ctx = this.pdfCanvasEl.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, this.pdfCanvasEl.width, this.pdfCanvasEl.height);

      await page.render({ canvasContext: ctx, viewport }).promise;
      if (token !== this.renderToken) return;

      this.loadingEl.classList.add('is-hidden');
      this.syncOverlayCanvasSize();
      if (this.isPaginationMode && this.activePaginationStep) {
        this.applyPaginationCamera(false, { slideDirection: useSmoothSlide ? slideDirection : 0 });
      }
      this.drawHighlights();

      // Client-side key detection from PDF text & annotations!
      try {
        const [textContent, annotations] = await Promise.all([
          page.getTextContent(),
          page.getAnnotations(),
        ]);
        const annotText = annotations
          .map((a) => a.contentsObj?.str || a.contents || '')
          .filter(Boolean)
          .join('\n');
        const bodyText = textContent.items.map((it) => it.str || '').join(' ');
        const detected = detectKeyFromPageText(`${annotText}\n${bodyText}`);
        if (detected && this.onExternalPageKeyDetected) {
          this.onExternalPageKeyDetected(clamped, detected);
        }
      } catch {
        // Key detection on external PDFs is best-effort
      }
    } catch (err) {
      console.error('Failed to render external PDF page', err);
      this.loadingEl.classList.add('is-hidden');
    }
  }

  getAvailableViewportMetrics() {
    const stageStyle = window.getComputedStyle(this.stageEl);
    const padX = (parseFloat(stageStyle.paddingLeft) || 0) + (parseFloat(stageStyle.paddingRight) || 0);
    const padY = (parseFloat(stageStyle.paddingTop) || 0) + (parseFloat(stageStyle.paddingBottom) || 0);
    const availW = Math.max(100, this.stageEl.clientWidth - padX);
    const availH = Math.max(100, this.stageEl.clientHeight - padY);
    const pageW = Math.max(1, this.frameEl.clientWidth);
    const pageH = Math.max(1, this.frameEl.clientHeight);
    return { availW, availH, pageW, pageH };
  }

  reportViewportMetrics() {
    if (!this.onPaginationViewportChanged) return;
    const { availW, availH } = this.getAvailableViewportMetrics();
    if (
      Math.abs(availW - this.lastReportedViewport.w) >= 4 ||
      Math.abs(availH - this.lastReportedViewport.h) >= 4
    ) {
      this.lastReportedViewport = { w: availW, h: availH };
      this.onPaginationViewportChanged(availW, availH);
    }
  }

  setPaginationMode(enabled, { enableTapToTurn = true } = {}) {
    this.isPaginationMode = Boolean(enabled);
    this.enableTapToTurn = Boolean(enabled && enableTapToTurn);
    this.stageEl.classList.toggle('is-pagination-mode', this.enableTapToTurn);
    if (!this.isPaginationMode) {
      this.activePaginationStep = null;
      this.frameEl.classList.remove('is-slice-animating');
      this.resetZoom(true);
    }
    this.drawHighlights();
  }

  setPaginationScrollStyle(style) {
    this.paginationScrollStyle = normalizePaginationScrollStyle(style);
    if (this.paginationScrollStyle !== PAGINATION_SCROLL_STYLES.FAST_SMOOTH) {
      this.frameEl.classList.remove('is-slice-animating');
    }
  }

  setPaginationCamera(step, zoom, { animate = true } = {}) {
    this.activePaginationStep = step || null;
    this.paginationZoom = clampPaginationZoom(zoom);
    if (this.isPaginationMode && this.activePaginationStep) {
      this.applyPaginationCamera(animate);
    }
    this.drawHighlights();
  }

  applyPaginationCamera(animate = false, { slideDirection = 0 } = {}) {
    if (!this.isPaginationMode || !this.activePaginationStep) return;
    const { availW, availH, pageW, pageH } = this.getAvailableViewportMetrics();
    const targetZoom = clampPaginationZoom(this.paginationZoom);
    const { tx, ty } = computeCameraTranslation(
      this.activePaginationStep.focusX,
      this.activePaginationStep.focusY,
      targetZoom,
      pageW,
      pageH,
      availW,
      availH
    );
    const allowSmooth = this.paginationScrollStyle === PAGINATION_SCROLL_STYLES.FAST_SMOOTH;
    this.scale = targetZoom;
    this.tx = tx;
    this.ty = ty;

    if (allowSmooth && slideDirection !== 0) {
      const leadOffset = (slideDirection > 0 ? 1 : -1) * Math.min(64, Math.max(36, availW * 0.12));
      this.frameEl.classList.remove('is-slice-animating');
      this.frameEl.style.transform = `translate3d(${tx + leadOffset}px, ${ty}px, 0) scale(${targetZoom})`;
      void this.frameEl.offsetWidth;
      this.frameEl.classList.add('is-slice-animating');
      this.applyTransform();
    } else {
      const shouldAnimate = Boolean(animate) && allowSmooth;
      const wasAnimating = this.frameEl.classList.contains('is-slice-animating');
      if (shouldAnimate && !wasAnimating) {
        void this.frameEl.offsetWidth;
      }
      this.frameEl.classList.toggle('is-slice-animating', shouldAnimate);
      this.applyTransform();
    }
    if (this.onZoomChange) this.onZoomChange(this.scale);
  }

  getCurrentNormalizedFocus() {
    const { pageW, pageH } = this.getAvailableViewportMetrics();
    return computeFocusFromTranslation(this.tx, this.ty, this.scale, pageW, pageH);
  }

  setHighlights(soundingNotes, tappedNote) {
    this.highlightedNotes = soundingNotes || [];
    this.tappedNote = tappedNote || null;
    this.drawHighlights();
  }

  syncOverlayCanvasSize() {
    const rect = this.frameEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    // Measure unscaled logical box dimensions (clientWidth/Height)
    const w = this.frameEl.clientWidth;
    const h = this.frameEl.clientHeight;
    if (!w || !h) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cw = Math.round(w * dpr);
    const ch = Math.round(h * dpr);
    if (this.overlayCanvasEl.width !== cw || this.overlayCanvasEl.height !== ch) {
      this.overlayCanvasEl.width = cw;
      this.overlayCanvasEl.height = ch;
    }
  }

  drawHighlights() {
    this.syncOverlayCanvasSize();
    const canvas = this.overlayCanvasEl;
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    // 0. Active-system focus veil & left accent bar when zoomed in Tap-to-Paginate mode
    const step = this.activePaginationStep;
    if (
      this.isPaginationMode &&
      step &&
      step.pageIndex === this.currentPageIndex &&
      step.highlightActiveBand &&
      this.scale > 1.06
    ) {
      const y0 = Math.max(0, Math.min(h, step.activeBandY0 * h));
      const y1 = Math.max(y0, Math.min(h, step.activeBandY1 * h));
      const stripeW = Math.max(4, Math.round(w * 0.007));
      ctx.save();
      if (y0 > 2) {
        ctx.fillStyle = 'rgba(22, 41, 28, 0.11)';
        ctx.fillRect(0, 0, w, y0);
        ctx.strokeStyle = 'rgba(243, 218, 158, 0.45)';
        ctx.lineWidth = Math.max(1.2, w * 0.0018);
        ctx.beginPath();
        ctx.moveTo(0, y0);
        ctx.lineTo(w, y0);
        ctx.stroke();
      }
      if (y1 < h - 2) {
        ctx.fillStyle = 'rgba(22, 41, 28, 0.11)';
        ctx.fillRect(0, y1, w, h - y1);
        ctx.strokeStyle = 'rgba(243, 218, 158, 0.45)';
        ctx.lineWidth = Math.max(1.2, w * 0.0018);
        ctx.beginPath();
        ctx.moveTo(0, y1);
        ctx.lineTo(w, y1);
        ctx.stroke();
      }
      ctx.fillStyle = 'rgba(243, 218, 158, 0.86)';
      ctx.fillRect(0, y0, stripeW, Math.max(4, y1 - y0));
      ctx.restore();
    }

    const pageNotes = this.highlightedNotes.filter((n) => n.pageIndex === this.currentPageIndex);
    const tapped = this.tappedNote && this.tappedNote.pageIndex === this.currentPageIndex ? this.tappedNote : null;
    if (!pageNotes.length && !tapped) return;

    // 1. Subtle vertical column guide linking simultaneously sounding SATB voices
    if (pageNotes.length >= 2) {
      const avgX = (pageNotes.reduce((sum, n) => sum + n.nx, 0) / pageNotes.length) * w;
      const minY = Math.min(...pageNotes.map((n) => n.ny)) * h - w * 0.018;
      const maxY = Math.max(...pageNotes.map((n) => n.ny)) * h + w * 0.018;
      ctx.save();
      ctx.strokeStyle = 'rgba(243, 218, 158, 0.42)';
      ctx.lineWidth = Math.max(2, w * 0.0024);
      ctx.setLineDash([6, 5]);
      ctx.beginPath();
      ctx.moveTo(avgX, minY);
      ctx.lineTo(avgX, maxY);
      ctx.stroke();
      ctx.restore();
    }

    // 2. Color-coded glowing halos around each active SATB notehead
    for (const note of pageNotes) {
      const cx = note.nx * w;
      const cy = note.ny * h;
      const r = Math.max(8, note.radius * w * 1.48);
      const color = note.part.color;

      ctx.save();
      // Outer warm aura
      ctx.beginPath();
      ctx.arc(cx, cy, r * 1.65, 0, Math.PI * 2);
      ctx.fillStyle = note.part.glowColor;
      ctx.fill();

      // Inner vibrant tint over notehead
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = color + '66';
      ctx.fill();

      // Crisp ring (with warm fairy-gold outer accent on active triplet notes!)
      ctx.lineWidth = Math.max(2.2, w * 0.0028);
      ctx.strokeStyle = color;
      ctx.stroke();

      if (note.isTriplet) {
        ctx.beginPath();
        ctx.arc(cx, cy, r * 1.34, 0, Math.PI * 2);
        ctx.lineWidth = Math.max(1.8, w * 0.0022);
        ctx.strokeStyle = 'rgba(243, 218, 158, 0.9)';
        ctx.stroke();
      }
      ctx.restore();
    }

    // 3. Tapped note highlight (golden festive ring + voice-colored inner aura)
    if (tapped) {
      const cx = tapped.nx * w;
      const cy = tapped.ny * h;
      const r = Math.max(10, tapped.radius * w * 1.9);

      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, r * 1.4, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(243, 218, 158, 0.36)';
      ctx.fill();

      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = tapped.part.color + '55';
      ctx.fill();

      ctx.lineWidth = Math.max(2.8, w * 0.0032);
      ctx.strokeStyle = '#F3DA9E';
      ctx.stroke();
      ctx.restore();
    }
  }

  // --- Zoom, Pan, Tap & Swipe Gestures ---

  setZoom(nextScale, pivotX = null, pivotY = null) {
    const clamped = Math.max(1, Math.min(3.5, nextScale));
    if (clamped <= 1.02) {
      this.scale = 1;
      this.tx = 0;
      this.ty = 0;
      this.frameEl.classList.remove('is-slice-animating');
      this.applyTransform();
      this.drawHighlights();
      if (this.onZoomChange) this.onZoomChange(this.scale);
      return;
    }

    if (pivotX !== null && pivotY !== null) {
      const rect = this.stageEl.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const ratio = clamped / this.scale;
      this.tx = (this.tx - (pivotX - cx)) * ratio + (pivotX - cx);
      this.ty = (this.ty - (pivotY - cy)) * ratio + (pivotY - cy);
    }

    this.scale = clamped;
    this.frameEl.classList.remove('is-slice-animating');
    this.clampTranslation();
    this.applyTransform();
    this.drawHighlights();
    if (this.onZoomChange) this.onZoomChange(this.scale);
  }

  zoomIn() {
    this.setZoom(this.scale * 1.35);
  }

  zoomOut() {
    this.setZoom(this.scale / 1.35);
  }

  resetZoom(notify = true) {
    this.scale = 1;
    this.tx = 0;
    this.ty = 0;
    this.frameEl.classList.remove('is-slice-animating');
    this.applyTransform();
    this.drawHighlights();
    if (notify && this.onZoomChange) this.onZoomChange(this.scale);
  }

  clampTranslation() {
    if (this.scale <= 1.02) {
      this.tx = 0;
      this.ty = 0;
      return;
    }
    if (this.isPaginationMode) {
      const { availW, availH, pageW, pageH } = this.getAvailableViewportMetrics();
      const maxX = Math.max(0, (pageW * this.scale - availW) / 2);
      const maxY = Math.max(0, (pageH * this.scale - availH) / 2);
      this.tx = Math.max(-maxX, Math.min(maxX, this.tx));
      this.ty = Math.max(-maxY, Math.min(maxY, this.ty));
      return;
    }
    const maxX = (this.frameEl.clientWidth * (this.scale - 1)) / 2 + 40;
    const maxY = (this.frameEl.clientHeight * (this.scale - 1)) / 2 + 180;
    this.tx = Math.max(-maxX, Math.min(maxX, this.tx));
    this.ty = Math.max(-maxY, Math.min(maxY, this.ty));
  }

  applyTransform() {
    this.frameEl.style.transform = `translate3d(${this.tx}px, ${this.ty}px, 0) scale(${this.scale})`;
    this.stageEl.classList.toggle('is-zoomed', !this.isPaginationMode && this.scale > 1.02);
  }

  clientToNormalized(clientX, clientY) {
    const rect = this.frameEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) {
      return null;
    }
    return {
      nx: Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)),
      ny: Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)),
    };
  }

  clearLongPress() {
    if (this.longPressTimer !== null) {
      clearTimeout(this.longPressTimer);
      this.longPressTimer = null;
    }
  }

  handlePointerDown(e) {
    if (e.button === 2) return; // handled by contextmenu
    if (e.target.closest('button, input, label, .floating-panel, .pagination-bar, .floating-launchers')) return;

    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (this.pointers.size === 1) {
      this.dragStart = {
        x: e.clientX,
        y: e.clientY,
        tx: this.tx,
        ty: this.ty,
        time: performance.now(),
        shiftKey: e.shiftKey,
      };
      this.movedDuringTap = false;
      this.longPressFired = false;
      this.didPinchInGesture = false;
      this.didManualPanInGesture = false;

      // Schedule long-press (jump playhead to note!)
      this.clearLongPress();
      const startX = e.clientX;
      const startY = e.clientY;
      this.longPressTimer = setTimeout(() => {
        if (this.pointers.size === 1 && !this.movedDuringTap) {
          const coords = this.clientToNormalized(startX, startY);
          if (coords) {
            this.longPressFired = true;
            this.onNoteLongPress(this.currentPageIndex, coords.nx, coords.ny);
          }
        }
      }, 480);
    } else if (this.pointers.size === 2) {
      this.clearLongPress();
      const [p1, p2] = Array.from(this.pointers.values());
      this.pinchStartDist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      this.pinchStartScale = this.scale;
    }
  }

  handlePointerMove(e) {
    if (!this.pointers.has(e.pointerId)) return;
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (this.pointers.size === 2 && this.pinchStartDist) {
      const [p1, p2] = Array.from(this.pointers.values());
      const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      const midX = (p1.x + p2.x) / 2;
      const midY = (p1.y + p2.y) / 2;
      this.didPinchInGesture = true;
      this.setZoom(this.pinchStartScale * (dist / this.pinchStartDist), midX, midY);
      if (this.isPaginationMode && this.onPaginationZoomPinchUpdate) {
        this.onPaginationZoomPinchUpdate(this.scale);
      }
      this.movedDuringTap = true;
      return;
    }

    if (this.pointers.size === 1 && this.dragStart) {
      const dx = e.clientX - this.dragStart.x;
      const dy = e.clientY - this.dragStart.y;
      const slop = this.isPaginationMode ? 14 : 8;
      if (Math.hypot(dx, dy) > slop) {
        this.movedDuringTap = true;
        this.clearLongPress();
      }
      if (this.scale > 1.02 && (!this.isPaginationMode || this.movedDuringTap)) {
        this.didManualPanInGesture = true;
        this.frameEl.classList.remove('is-slice-animating');
        this.tx = this.dragStart.tx + dx;
        this.ty = this.dragStart.ty + dy;
        this.clampTranslation();
        this.applyTransform();
      }
    }
  }

  handlePointerUp(e) {
    if (!this.pointers.has(e.pointerId)) return;
    this.pointers.delete(e.pointerId);
    this.clearLongPress();

    if (this.pointers.size < 2) {
      this.pinchStartDist = null;
    }

    if (this.pointers.size === 0 && this.dragStart) {
      const dx = e.clientX - this.dragStart.x;
      const dy = e.clientY - this.dragStart.y;
      const elapsed = performance.now() - this.dragStart.time;
      const shiftKey = this.dragStart.shiftKey;
      this.dragStart = null;

      // If user pinched or panned in Tap-to-Paginate mode, recompute dynamic windows around their
      // new focus & zoom while keeping their visual framing intact until their next tap!
      if (this.isPaginationMode && (this.didPinchInGesture || this.didManualPanInGesture)) {
        const persistZoom = this.didPinchInGesture;
        this.didPinchInGesture = false;
        this.didManualPanInGesture = false;
        const focus = this.getCurrentNormalizedFocus();
        if (this.onPaginationCameraSettled) {
          this.onPaginationCameraSettled(this.scale, focus.focusX, focus.focusY, persistZoom);
        }
        return;
      }

      // Horizontal swipe page turn when not zoomed (disabled in single-carol Tap Flow so user stays on carol)
      if (!this.isPaginationMode && this.scale <= 1.02 && elapsed < 520 && Math.abs(dx) > 58 && Math.abs(dx) > Math.abs(dy) * 1.45) {
        this.onSwipePage(dx < 0 ? 1 : -1);
        return;
      }

      // Single / double tap when finger didn't drag and long-press didn't already trigger
      if (!this.movedDuringTap && !this.longPressFired) {
        // In standalone Tap-to-Paginate mode, fire single taps immediately (0 ms delay!) at ANY zoom level;
        // when Practice Mode is following pagination (enableTapToTurn === false), taps play notes cleanly!
        if (this.isPaginationMode) {
          this.lastTapTime = 0;
          this.lastTapPos = null;
          if (this.enableTapToTurn) {
            if (shiftKey) {
              const coords = this.clientToNormalized(e.clientX, e.clientY);
              if (coords) this.onNoteLongPress(this.currentPageIndex, coords.nx, coords.ny);
            } else if (this.onPaginationTap) {
              const stageRect = this.stageEl.getBoundingClientRect();
              const nx = stageRect.width > 0
                ? Math.max(0, Math.min(1, (e.clientX - stageRect.left) / stageRect.width))
                : 0.5;
              this.onPaginationTap(nx);
            }
          } else {
            const coords = this.clientToNormalized(e.clientX, e.clientY);
            if (coords) {
              if (shiftKey) {
                this.onNoteLongPress(this.currentPageIndex, coords.nx, coords.ny);
              } else {
                this.onNoteTap(this.currentPageIndex, coords.nx, coords.ny);
              }
            }
          }
          return;
        }

        const now = performance.now();
        const isDoubleTap =
          this.lastTapPos &&
          now - this.lastTapTime < 290 &&
          Math.hypot(e.clientX - this.lastTapPos.x, e.clientY - this.lastTapPos.y) < 32;

        if (isDoubleTap) {
          this.lastTapTime = 0;
          this.lastTapPos = null;
          if (this.scale > 1.08) {
            this.resetZoom(true);
          } else {
            this.setZoom(2.0, e.clientX, e.clientY);
          }
          return;
        }

        this.lastTapTime = now;
        this.lastTapPos = { x: e.clientX, y: e.clientY };

        const coords = this.clientToNormalized(e.clientX, e.clientY);
        if (coords) {
          if (shiftKey) {
            this.onNoteLongPress(this.currentPageIndex, coords.nx, coords.ny);
          } else {
            this.onNoteTap(this.currentPageIndex, coords.nx, coords.ny);
          }
        }
      }
    }
  }
}
