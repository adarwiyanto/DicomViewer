class DicomCanvasViewer {
  constructor(canvas, overlayCanvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.overlayCanvas = overlayCanvas;
    this.overlayCtx = overlayCanvas.getContext('2d');
    this.image = null;
    this.tool = 'window';
    this.windowCenter = 40;
    this.windowWidth = 400;
    this.invert = false;
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
    this.isDragging = false;
    this.last = { x: 0, y: 0 };
    this.measurements = [];
    this.pendingMeasurement = null;
    this.cobbFirstLine = null;
    this.onWindowChanged = null;
    this.onMeasurement = null;
    this.onMeasurementUpdated = null;
    this.onMeasurementContext = null;
    this.onZoomChanged = null;
    this.onMouseValue = null;
    this.onInteraction = null;
    this.referenceLines = [];
    this.dragMode = null;
    this.dragTarget = null;
    this.didDrag = false;
    this.renderCanvas = document.createElement('canvas');
    this.renderCtx = this.renderCanvas.getContext('2d');
    this.frameCanvas = document.createElement('canvas');
    this.frameCtx = this.frameCanvas.getContext('2d');
    this.renderCache = null;
    this.renderRequested = false;
    this.resize();
    window.addEventListener('resize', () => this.resize());
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(this.canvas.parentElement);
    }
    this.installEvents();
  }

  resize() {
    const rect = this.canvas.parentElement.getBoundingClientRect();
    // Hidden viewports have zero geometry; do not destroy their previous framing.
    if (rect.width < 1 || rect.height < 1) return;
    const nextRect = {width: rect.width, height: rect.height};
    if (this.lastRect && (this.lastRect.width !== rect.width || this.lastRect.height !== rect.height)) {
      const view = AdenaViewportGeometry.resizeView(this, this.lastRect, nextRect, this.image);
      if (view) {
        this.zoom = view.zoom; this.panX = view.panX; this.panY = view.panY;
        this.emitZoom();
      }
    }
    this.lastRect = nextRect;
    const dpr = window.devicePixelRatio || 1;
    const nextWidth = Math.max(1, Math.floor(rect.width * dpr));
    const nextHeight = Math.max(1, Math.floor(rect.height * dpr));
    let changed = false;
    for (const c of [this.canvas, this.overlayCanvas, this.frameCanvas]) {
      if (c.width !== nextWidth || c.height !== nextHeight) {
        c.width = nextWidth;
        c.height = nextHeight;
        changed = true;
      }
      c.style.width = `${rect.width}px`;
      c.style.height = `${rect.height}px`;
    }
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.overlayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.frameCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (changed) this.render();
  }

  setTool(tool) {
    this.tool = tool;
    this.pendingMeasurement = null;
    this.cobbFirstLine = null;
    this.updateCursor();
    this.render();
  }

  setReferenceLines(lines = []) {
    this.referenceLines = Array.isArray(lines) ? lines : [];
    this.render();
  }

  updateCursor(cursor = null) {
    if (cursor) { this.canvas.style.cursor = cursor; return; }
    const map = { window: 'crosshair', pan: 'grab', length: 'crosshair', cobb: 'crosshair', 'circle-hu': 'crosshair', circle_hu: 'crosshair' };
    this.canvas.style.cursor = map[this.tool] || 'crosshair';
  }

  setImage(payload, options = {}) {
    const meta = payload.meta;
    const rows = Number(meta.Rows);
    const columns = Number(meta.Columns);
    const samplesPerPixel = Number(meta.SamplesPerPixel || 1);
    const photometric = String(meta.PhotometricInterpretation || 'MONOCHROME2').toUpperCase();
    const previousWindowCenter = this.windowCenter;
    const previousWindowWidth = this.windowWidth;
    this.image = {
      rows,
      columns,
      samplesPerPixel,
      isColor: samplesPerPixel >= 3 || photometric === 'RGB' || photometric.startsWith('YBR'),
      slope: Number(meta.RescaleSlope ?? 1),
      intercept: Number(meta.RescaleIntercept ?? 0),
      photometric,
      pixelSpacing: this.parseSpacing(meta.PixelSpacing),
      pixels: payload.pixels,
      meta
    };
    if (options.keepWindow) {
      this.windowCenter = Number.isFinite(previousWindowCenter) ? previousWindowCenter : this.firstNumber(meta.WindowCenter, 40);
      this.windowWidth = Math.max(1, Number.isFinite(previousWindowWidth) ? previousWindowWidth : this.firstNumber(meta.WindowWidth, 400));
    } else {
      this.windowCenter = this.firstNumber(meta.WindowCenter, Number.isFinite(this.windowCenter) ? this.windowCenter : 40);
      this.windowWidth = Math.max(1, this.firstNumber(meta.WindowWidth, Number.isFinite(this.windowWidth) ? this.windowWidth : 400));
    }
    this.renderCache = null;
    if (!options.keepView) this.fitToScreen();
    if (options.clearMeasurements !== false) this.measurements = [];
    this.pendingMeasurement = null;
    this.render();
    this.emitWindow();
  }

  firstNumber(value, fallback) {
    if (Array.isArray(value)) {
      for (const item of value) {
        const n = this.firstNumber(item, NaN);
        if (Number.isFinite(n)) return n;
      }
      return fallback;
    }
    if (value === null || value === undefined || value === '') return fallback;
    const n = Number(String(value).split('\\')[0]);
    return Number.isFinite(n) ? n : fallback;
  }

  setMeasurements(rows = []) {
    this.measurements = rows.map(r => {
      let coords = [];
      try { coords = JSON.parse(r.coordinates_json || '[]'); } catch (_) { coords = []; }
      const toolType = r.tool_type || r.toolType || (coords.length === 3 || coords.length === 5 ? 'circle_hu' : 'length');
      if (toolType === 'circle_hu' || toolType === 'circle-hu') {
        const m = { id: r.id, toolType: 'circle_hu', cx: Number(coords[0]), cy: Number(coords[1]), r: Number(coords[2]), labelDx: Number(coords[3] || 0), labelDy: Number(coords[4] || 0), value: Number(r.value), unit: r.unit || 'HU', label: r.label || '' };
        return [m.cx, m.cy, m.r].every(Number.isFinite) ? m : null;
      }
      if (toolType === 'cobb') {
        const m = { id: r.id, toolType: 'cobb', x1: Number(coords[0]), y1: Number(coords[1]), x2: Number(coords[2]), y2: Number(coords[3]), x3: Number(coords[4]), y3: Number(coords[5]), x4: Number(coords[6]), y4: Number(coords[7]), labelDx: Number(coords[8] || 0), labelDy: Number(coords[9] || 0), value: Number(r.value), unit: r.unit || '°', label: r.label || '' };
        return [m.x1, m.y1, m.x2, m.y2, m.x3, m.y3, m.x4, m.y4].every(Number.isFinite) ? m : null;
      }
      const m = { id: r.id, toolType: 'length', x1: Number(coords[0]), y1: Number(coords[1]), x2: Number(coords[2]), y2: Number(coords[3]), labelDx: Number(coords[4] || 0), labelDy: Number(coords[5] || 0), value: Number(r.value), unit: r.unit || 'mm', label: r.label || '' };
      return [m.x1, m.y1, m.x2, m.y2].every(Number.isFinite) ? m : null;
    }).filter(Boolean);
    this.render();
  }

  removeMeasurement(id) {
    this.measurements = this.measurements.filter(m => Number(m.id) !== Number(id));
    this.render();
  }

  parseSpacing(s) {
    if (!s) return [1, 1];
    const parts = String(s).split('\\').map(Number).filter(Number.isFinite);
    return parts.length >= 2 ? [parts[0], parts[1]] : [1, 1];
  }

  fitToScreen() {
    if (!this.image) return;
    const rect = this.canvas.parentElement.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;
    this.lastRect = {width:rect.width, height:rect.height};
    this.zoom = Math.min(rect.width / this.image.columns, rect.height / this.image.rows) || 1;
    this.panX = (rect.width - this.image.columns * this.zoom) / 2;
    this.panY = (rect.height - this.image.rows * this.zoom) / 2;
    this.emitZoom();
  }

  reset() { this.invert = false; this.fitToScreen(); this.render(); }
  setWindow(center, width) { this.windowCenter = center; this.windowWidth = Math.max(1, width); this.render(); this.emitWindow(); }
  toggleInvert() { this.invert = !this.invert; this.renderCache = null; this.render(); }

  installEvents() {
    this.canvas.addEventListener('contextmenu', e => {
      e.preventDefault();
      if (!this.image) return;
      const hit = this.hitMeasurement(e.offsetX, e.offsetY, { includeLabels: true });
      if (hit?.measurement && this.onMeasurementContext && !this.didDrag) this.onMeasurementContext(hit.measurement, e.offsetX, e.offsetY);
    });

    this.canvas.addEventListener('mousedown', e => {
      this.notifyInteraction();
      if (!this.image) return;
      e.preventDefault();
      this.isDragging = true;
      this.didDrag = false;
      this.last = { x: e.offsetX, y: e.offsetY };
      this.dragTarget = null;

      if (e.button === 1) {
        this.dragMode = 'middle-pan';
        this.canvas.style.cursor = 'grabbing';
        return;
      }
      if (e.button === 2) {
        const hit = this.hitMeasurement(e.offsetX, e.offsetY, { includeLabels: true });
        this.dragMode = hit ? 'context' : 'right-zoom';
        this.canvas.style.cursor = hit ? 'context-menu' : 'ns-resize';
        return;
      }
      if (e.button !== 0) { this.dragMode = null; return; }

      const hit = this.hitMeasurement(e.offsetX, e.offsetY, { includeLabels: true });
      if (hit?.measurement && hit.part !== 'body') {
        this.dragMode = 'edit-measurement';
        this.dragTarget = hit;
        this.canvas.style.cursor = hit.part === 'label' ? 'move' : 'grabbing';
        return;
      }

      if (this.tool === 'length') {
        this.dragMode = 'measure-length';
        const pt = this.screenToImage(e.offsetX, e.offsetY);
        this.pendingMeasurement = { toolType: 'length', x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y, labelDx: 0, labelDy: 0 };
      } else if (this.tool === 'cobb') {
        this.dragMode = this.cobbFirstLine ? 'measure-cobb-second' : 'measure-cobb-first';
        const pt = this.screenToImage(e.offsetX, e.offsetY);
        this.pendingMeasurement = { toolType: 'cobb_line', x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y };
      } else if (this.tool === 'circle-hu' || this.tool === 'circle_hu') {
        this.dragMode = 'measure-circle';
        const pt = this.screenToImage(e.offsetX, e.offsetY);
        this.pendingMeasurement = { toolType: 'circle_hu', cx: pt.x, cy: pt.y, r: 1, labelDx: 0, labelDy: 0 };
      } else if (this.tool === 'pan') {
        this.dragMode = 'left-pan';
        this.canvas.style.cursor = 'grabbing';
      } else {
        this.dragMode = 'window';
      }
    });

    this.canvas.addEventListener('mousemove', e => {
      if (!this.image) return;
      this.emitMouseValue(e.offsetX, e.offsetY);
      const dx = e.offsetX - this.last.x;
      const dy = e.offsetY - this.last.y;
      if (this.isDragging) {
        if (Math.abs(dx) + Math.abs(dy) > 2) this.didDrag = true;
        if (this.dragMode === 'window') {
          this.windowWidth = Math.max(1, this.windowWidth + dx * 2);
          this.windowCenter += dy;
          this.renderCache = null;
          this.emitWindow();
        } else if (this.dragMode === 'left-pan' || this.dragMode === 'middle-pan') {
          this.panX += dx;
          this.panY += dy;
        } else if (this.dragMode === 'right-zoom') {
          const before = this.screenToImage(this.last.x, this.last.y);
          const factor = Math.pow(1.01, -dy);
          this.zoom = Math.max(0.05, Math.min(50, this.zoom * factor));
          this.panX = this.last.x - before.x * this.zoom;
          this.panY = this.last.y - before.y * this.zoom;
          this.emitZoom();
        } else if ((this.dragMode === 'measure-length' || this.dragMode === 'measure-cobb-first' || this.dragMode === 'measure-cobb-second') && this.pendingMeasurement) {
          const pt = this.screenToImage(e.offsetX, e.offsetY);
          this.pendingMeasurement.x2 = pt.x;
          this.pendingMeasurement.y2 = pt.y;
        } else if (this.dragMode === 'measure-circle' && this.pendingMeasurement) {
          const pt = this.screenToImage(e.offsetX, e.offsetY);
          this.pendingMeasurement.r = Math.hypot(pt.x - this.pendingMeasurement.cx, pt.y - this.pendingMeasurement.cy);
        } else if (this.dragMode === 'edit-measurement' && this.dragTarget?.measurement) {
          this.editMeasurementDrag(this.dragTarget, dx, dy, e.offsetX, e.offsetY);
        }
        this.render();
      } else {
        const hit = this.hitMeasurement(e.offsetX, e.offsetY, { includeLabels: true });
        if (hit?.part === 'label') this.updateCursor('move');
        else if (['p1','p2','p3','p4','radius'].includes(hit?.part)) this.updateCursor('grab');
        else if (hit?.part === 'center') this.updateCursor('move');
        else this.updateCursor();
      }
      this.last = { x: e.offsetX, y: e.offsetY };
    });

    this.canvas.addEventListener('mouseleave', () => { if (this.onMouseValue) this.onMouseValue(null); });
    this.canvas.addEventListener('auxclick', e => e.preventDefault());

    window.addEventListener('mouseup', () => {
      if (this.isDragging && this.pendingMeasurement) {
        const m = this.pendingMeasurement;
        if (m.toolType === 'length') {
          const length = this.measureLength(m);
          if (length > 0.5) {
            const record = { ...m, value: length, unit: 'mm' };
            this.measurements.push(record);
            if (this.onMeasurement) this.onMeasurement(record);
          }
        } else if (m.toolType === 'cobb_line') {
          const length = this.measureLength(m);
          if (length > 0.5) {
            if (this.dragMode === 'measure-cobb-first') {
              this.cobbFirstLine = { x1: m.x1, y1: m.y1, x2: m.x2, y2: m.y2 };
            } else if (this.dragMode === 'measure-cobb-second' && this.cobbFirstLine) {
              const record = { toolType: 'cobb', ...this.cobbFirstLine, x3: m.x1, y3: m.y1, x4: m.x2, y4: m.y2, labelDx: 0, labelDy: 0 };
              record.value = this.measureCobbAngle(record);
              record.unit = '°';
              record.label = `Cobb ${record.value.toFixed(1)}°`;
              this.measurements.push(record);
              this.cobbFirstLine = null;
              if (this.onMeasurement) this.onMeasurement(record);
            }
          }
        } else if (m.toolType === 'circle_hu') {
          const stats = this.measureCircleHu(m);
          if (stats && m.r > 1) {
            const record = { ...m, ...stats, value: stats.mean, unit: 'HU', label: `mean:${stats.mean.toFixed(1)} min:${stats.min.toFixed(1)} max:${stats.max.toFixed(1)}` };
            this.measurements.push(record);
            if (this.onMeasurement) this.onMeasurement(record);
          }
        }
        this.pendingMeasurement = null;
        this.render();
      } else if (this.isDragging && this.dragMode === 'edit-measurement' && this.didDrag && this.dragTarget?.measurement) {
        const m = this.dragTarget.measurement;
        this.recalculateMeasurement(m);
        if (this.onMeasurementUpdated && m.id) this.onMeasurementUpdated(m);
      }
      this.isDragging = false;
      this.dragMode = null;
      this.dragTarget = null;
      this.updateCursor();
    });

    this.canvas.addEventListener('wheel', e => {
      if (!this.image || !e.ctrlKey) return;
      // Slice navigation is owned by the viewport container. The canvas handles
      // only Ctrl+wheel zoom so input responsibilities do not overlap.
      this.notifyInteraction();
      e.preventDefault();
      e.stopPropagation();
      const factor = e.deltaY < 0 ? 1.1 : 0.9;
      const before = this.screenToImage(e.offsetX, e.offsetY);
      this.zoom = Math.max(0.05, Math.min(50, this.zoom * factor));
      this.panX = e.offsetX - before.x * this.zoom;
      this.panY = e.offsetY - before.y * this.zoom;
      this.emitZoom(); this.render();
    }, { passive: false });
  }

  notifyInteraction() { if (this.onInteraction) this.onInteraction(); }
  screenToImage(x, y) { return { x: (x - this.panX) / this.zoom, y: (y - this.panY) / this.zoom }; }
  imageToScreen(x, y) { return { x: x * this.zoom + this.panX, y: y * this.zoom + this.panY }; }

  pixelAtImage(x, y) {
    if (!this.image) return null;
    const ix = Math.floor(x), iy = Math.floor(y);
    if (ix < 0 || iy < 0 || ix >= this.image.columns || iy >= this.image.rows) return null;
    const idx = iy * this.image.columns + ix;
    if (this.image.isColor) {
      const p = idx * 3;
      return { x: ix, y: iy, raw: '-', hu: null, rgb: [this.image.pixels[p], this.image.pixels[p + 1], this.image.pixels[p + 2]] };
    }
    const raw = this.image.pixels[idx];
    const hu = raw * this.image.slope + this.image.intercept;
    return { x: ix, y: iy, raw, hu };
  }

  emitMouseValue(screenX, screenY) {
    if (!this.onMouseValue) return;
    const pt = this.screenToImage(screenX, screenY);
    this.onMouseValue(this.pixelAtImage(pt.x, pt.y));
  }

  measureLength(m) {
    const [rowSpacing, colSpacing] = this.image.pixelSpacing || [1, 1];
    const dx = (m.x2 - m.x1) * colSpacing;
    const dy = (m.y2 - m.y1) * rowSpacing;
    return Math.sqrt(dx * dx + dy * dy);
  }

  measureCobbAngle(m) {
    if (!m) return 0;
    const [rowSpacing, colSpacing] = this.image?.pixelSpacing || [1, 1];
    const ax = (m.x2 - m.x1) * colSpacing;
    const ay = (m.y2 - m.y1) * rowSpacing;
    const bx = (m.x4 - m.x3) * colSpacing;
    const by = (m.y4 - m.y3) * rowSpacing;
    const a = Math.atan2(ay, ax);
    const b = Math.atan2(by, bx);
    let deg = Math.abs((a - b) * 180 / Math.PI);
    while (deg > 180) deg -= 180;
    if (deg > 90) deg = 180 - deg;
    return Math.abs(deg);
  }

  measureCircleHu(m) {
    if (!this.image || this.image.isColor) return null;
    const cx = m.cx, cy = m.cy, r = Math.max(1, m.r || 0), r2 = r * r;
    const x0 = Math.max(0, Math.floor(cx - r));
    const y0 = Math.max(0, Math.floor(cy - r));
    const x1 = Math.min(this.image.columns - 1, Math.ceil(cx + r));
    const y1 = Math.min(this.image.rows - 1, Math.ceil(cy + r));
    let min = Infinity, max = -Infinity, sum = 0, count = 0;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        if ((x - cx) * (x - cx) + (y - cy) * (y - cy) > r2) continue;
        const raw = this.image.pixels[y * this.image.columns + x];
        const hu = raw * this.image.slope + this.image.intercept;
        min = Math.min(min, hu); max = Math.max(max, hu); sum += hu; count++;
      }
    }
    if (!count) return null;
    return { min, max, mean: sum / count, count };
  }

  recalculateMeasurement(m) {
    if (!m) return;
    if (m.toolType === 'circle_hu') {
      const stats = this.measureCircleHu(m);
      if (stats) Object.assign(m, stats, { value: stats.mean, unit: 'HU', label: `mean:${stats.mean.toFixed(1)} min:${stats.min.toFixed(1)} max:${stats.max.toFixed(1)}` });
    } else if (m.toolType === 'cobb') {
      m.value = this.measureCobbAngle(m);
      m.unit = '°';
      m.label = `Cobb ${m.value.toFixed(1)}°`;
    } else {
      m.value = this.measureLength(m);
      m.unit = 'mm';
    }
  }

  editMeasurementDrag(hit, dx, dy, screenX, screenY) {
    const m = hit.measurement;
    if (hit.part === 'label') {
      m.labelDx = Number(m.labelDx || 0) + dx;
      m.labelDy = Number(m.labelDy || 0) + dy;
      return;
    }
    const pt = this.screenToImage(screenX, screenY);
    if (m.toolType === 'length') {
      if (hit.part === 'p1') { m.x1 = pt.x; m.y1 = pt.y; }
      else if (hit.part === 'p2') { m.x2 = pt.x; m.y2 = pt.y; }
      else if (hit.part === 'body') {
        const ix = dx / this.zoom, iy = dy / this.zoom;
        m.x1 += ix; m.x2 += ix; m.y1 += iy; m.y2 += iy;
      }
    } else if (m.toolType === 'cobb') {
      if (hit.part === 'p1') { m.x1 = pt.x; m.y1 = pt.y; }
      else if (hit.part === 'p2') { m.x2 = pt.x; m.y2 = pt.y; }
      else if (hit.part === 'p3') { m.x3 = pt.x; m.y3 = pt.y; }
      else if (hit.part === 'p4') { m.x4 = pt.x; m.y4 = pt.y; }
      else if (hit.part === 'body') {
        const ix = dx / this.zoom, iy = dy / this.zoom;
        m.x1 += ix; m.x2 += ix; m.x3 += ix; m.x4 += ix; m.y1 += iy; m.y2 += iy; m.y3 += iy; m.y4 += iy;
      }
    } else if (m.toolType === 'circle_hu') {
      if (hit.part === 'center') { m.cx += dx / this.zoom; m.cy += dy / this.zoom; }
      else if (hit.part === 'radius') { m.r = Math.max(1, Math.hypot(pt.x - m.cx, pt.y - m.cy)); }
    }
    this.recalculateMeasurement(m);
  }

  hitMeasurement(screenX, screenY, options = {}) {
    let best = null;
    let bestDist = 18;
    for (const m of this.measurements) {
      if (options.includeLabels) {
        const rect = this.measurementLabelRect(m);
        if (rect && screenX >= rect.x && screenX <= rect.x + rect.w && screenY >= rect.y && screenY <= rect.y + rect.h) return { measurement: m, part: 'label', distance: 0 };
      }
      if (m.toolType === 'circle_hu') {
        const c = this.imageToScreen(m.cx, m.cy);
        const centerDist = Math.hypot(screenX - c.x, screenY - c.y);
        const radiusDist = Math.abs(centerDist - m.r * this.zoom);
        if (centerDist < 9) return { measurement: m, part: 'center', distance: centerDist };
        if (radiusDist < bestDist) { bestDist = radiusDist; best = { measurement: m, part: 'radius', distance: radiusDist }; }
      } else if (m.toolType === 'cobb') {
        const pts = [this.imageToScreen(m.x1, m.y1), this.imageToScreen(m.x2, m.y2), this.imageToScreen(m.x3, m.y3), this.imageToScreen(m.x4, m.y4)];
        for (let i = 0; i < pts.length; i++) {
          const dpt = Math.hypot(screenX - pts[i].x, screenY - pts[i].y);
          if (dpt < 10) return { measurement: m, part: `p${i + 1}`, distance: dpt };
        }
        const d1 = this.pointLineDistance(screenX, screenY, pts[0].x, pts[0].y, pts[1].x, pts[1].y);
        const d2 = this.pointLineDistance(screenX, screenY, pts[2].x, pts[2].y, pts[3].x, pts[3].y);
        const d = Math.min(d1, d2);
        if (d < bestDist) { bestDist = d; best = { measurement: m, part: 'body', distance: d }; }
      } else {
        const a = this.imageToScreen(m.x1, m.y1);
        const b = this.imageToScreen(m.x2, m.y2);
        const da = Math.hypot(screenX - a.x, screenY - a.y);
        const db = Math.hypot(screenX - b.x, screenY - b.y);
        const d = this.pointLineDistance(screenX, screenY, a.x, a.y, b.x, b.y);
        if (da < 10) return { measurement: m, part: 'p1', distance: da };
        if (db < 10) return { measurement: m, part: 'p2', distance: db };
        if (d < bestDist) { bestDist = d; best = { measurement: m, part: 'body', distance: d }; }
      }
    }
    return best;
  }

  pointLineDistance(px, py, x1, y1, x2, y2) {
    const A = px - x1, B = py - y1, C = x2 - x1, D = y2 - y1;
    const lenSq = C * C + D * D;
    let t = lenSq ? (A * C + B * D) / lenSq : 0;
    t = Math.max(0, Math.min(1, t));
    const x = x1 + t * C, y = y1 + t * D;
    return Math.hypot(px - x, py - y);
  }

  render() {
    if (this.renderRequested) return;
    this.renderRequested = true;
    requestAnimationFrame(() => {
      this.renderRequested = false;
      this.drawFrame();
    });
  }

  drawFrame() {
    const rect = this.canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    if (!this.image) {
      this.clearBackingCanvas(this.ctx, this.canvas);
      this.clearBackingCanvas(this.overlayCtx, this.overlayCanvas);
      return;
    }

    this.ensureRenderedImage();

    // Compose the new image frame offscreen first, then copy it in one operation.
    // Backing-pixel clear + copy avoids ghost frames during rapid zoom/pan/scroll.
    this.frameCtx.save();
    this.frameCtx.setTransform(1, 0, 0, 1, 0, 0);
    this.frameCtx.clearRect(0, 0, this.frameCanvas.width, this.frameCanvas.height);
    this.frameCtx.restore();
    this.frameCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.frameCtx.imageSmoothingEnabled = false;
    this.frameCtx.drawImage(this.renderCanvas, this.panX, this.panY, this.image.columns * this.zoom, this.image.rows * this.zoom);

    this.ctx.save();
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.globalCompositeOperation = 'copy';
    this.ctx.imageSmoothingEnabled = false;
    this.ctx.drawImage(this.frameCanvas, 0, 0);
    this.ctx.globalCompositeOperation = 'source-over';
    this.ctx.restore();

    this.clearBackingCanvas(this.overlayCtx, this.overlayCanvas);
    this.overlayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.drawReferenceLines();
    this.drawMeasurements();
  }

  clearBackingCanvas(ctx, canvas) {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
  }

  ensureRenderedImage() {
    const { rows, columns, pixels, slope, intercept, photometric, isColor } = this.image;
    const cacheKey = isColor
      ? `color:${rows}x${columns}:${pixels?.length}`
      : `${rows}x${columns}:${this.windowCenter}:${this.windowWidth}:${this.invert}:${photometric}:${pixels?.length}`;
    if (this.renderCache === cacheKey && this.renderCanvas.width === columns && this.renderCanvas.height === rows) return;

    this.renderCanvas.width = columns;
    this.renderCanvas.height = rows;
    const img = this.renderCtx.createImageData(columns, rows);
    if (isColor) {
      for (let i = 0, p = 0; i < rows * columns; i++, p += 3) {
        const o = i * 4;
        img.data[o] = pixels[p] || 0;
        img.data[o + 1] = pixels[p + 1] || 0;
        img.data[o + 2] = pixels[p + 2] || 0;
        img.data[o + 3] = 255;
      }
    } else {
      const mono1 = photometric === 'MONOCHROME1';
      const invert = mono1 ? !this.invert : this.invert;
      for (let i = 0; i < pixels.length; i++) {
        const hu = pixels[i] * slope + intercept;
        const gray = this.windowGray(hu, invert);
        const o = i * 4;
        img.data[o] = gray; img.data[o + 1] = gray; img.data[o + 2] = gray; img.data[o + 3] = 255;
      }
    }
    this.renderCtx.putImageData(img, 0, 0);
    this.renderCache = cacheKey;
  }

  windowGray(hu, invert) {
    const c = this.windowCenter, w = Math.max(1, this.windowWidth);
    const min = c - 0.5 - (w - 1) / 2, max = c - 0.5 + (w - 1) / 2;
    let out = hu <= min ? 0 : hu > max ? 255 : ((hu - (c - 0.5)) / (w - 1) + 0.5) * 255;
    out = Math.max(0, Math.min(255, out));
    return invert ? 255 - out : out;
  }

  drawReferenceLines() {
    if (!this.referenceLines?.length) return;
    const rect = this.canvas.parentElement.getBoundingClientRect();
    const ctx = this.overlayCtx;
    ctx.save();
    ctx.setLineDash([8, 6]);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.9)';
    ctx.fillStyle = 'rgba(250, 204, 21, 0.95)';
    ctx.font = '11px Consolas, monospace';
    for (const line of this.referenceLines) {
      if (Array.isArray(line.imagePoints) && line.imagePoints.length >= 2) {
        const p1 = this.imageToScreen(Number(line.imagePoints[0].x), Number(line.imagePoints[0].y));
        const p2 = this.imageToScreen(Number(line.imagePoints[1].x), Number(line.imagePoints[1].y));
        if ([p1.x, p1.y, p2.x, p2.y].every(Number.isFinite)) {
          ctx.beginPath();
          ctx.moveTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y);
          ctx.stroke();
          const labelX = Math.max(6, Math.min(rect.width - 72, Math.min(p1.x, p2.x) + 8));
          const labelY = Math.max(14, Math.min(rect.height - 8, Math.min(p1.y, p2.y) - 5));
          ctx.fillText(line.label || 'REF', labelX, labelY);
          continue;
        }
      }
      const ratio = Math.max(0, Math.min(1, Number(line.ratio ?? 0)));
      const axis = line.axis || 'horizontal';
      ctx.beginPath();
      if (axis === 'vertical') {
        const x = ratio * rect.width;
        ctx.moveTo(x, 0); ctx.lineTo(x, rect.height);
        ctx.stroke();
        ctx.fillText(line.label || 'REF', Math.min(rect.width - 42, x + 5), 16);
      } else {
        const y = ratio * rect.height;
        ctx.moveTo(0, y); ctx.lineTo(rect.width, y);
        ctx.stroke();
        ctx.fillText(line.label || 'REF', 8, Math.max(14, y - 5));
      }
    }
    ctx.restore();
  }

  measurementLabelInfo(m) {
    if (!m) return null;
    let x, y, text;
    if (m.toolType === 'circle_hu') {
      const c = this.imageToScreen(m.cx, m.cy);
      const stats = Number.isFinite(m.mean) ? m : this.measureCircleHu(m);
      if (!stats) return null;
      text = `Mean ${stats.mean.toFixed(1)} HU | Min ${stats.min.toFixed(1)} | Max ${stats.max.toFixed(1)}`;
      x = c.x + 12 + Number(m.labelDx || 0);
      y = c.y - 12 + Number(m.labelDy || 0);
    } else if (m.toolType === 'cobb') {
      const a = this.imageToScreen(m.x1, m.y1), b = this.imageToScreen(m.x2, m.y2);
      const c = this.imageToScreen(m.x3, m.y3), d = this.imageToScreen(m.x4, m.y4);
      const value = Number.isFinite(m.value) ? m.value : this.measureCobbAngle(m);
      text = `Cobb ${value.toFixed(1)}°`;
      x = (a.x + b.x + c.x + d.x) / 4 + 8 + Number(m.labelDx || 0);
      y = (a.y + b.y + c.y + d.y) / 4 - 8 + Number(m.labelDy || 0);
    } else {
      const a = this.imageToScreen(m.x1, m.y1), b = this.imageToScreen(m.x2, m.y2);
      const value = Number.isFinite(m.value) ? m.value : this.measureLength(m);
      text = `${value.toFixed(1)} mm`;
      x = (a.x + b.x) / 2 + 8 + Number(m.labelDx || 0);
      y = (a.y + b.y) / 2 - 8 + Number(m.labelDy || 0);
    }
    return { x, y, text };
  }

  measurementLabelRect(m) {
    const info = this.measurementLabelInfo(m);
    if (!info) return null;
    const ctx = this.overlayCtx;
    ctx.save();
    ctx.font = 'bold 13px Consolas, monospace';
    const w = Math.ceil(ctx.measureText(info.text).width) + 12;
    ctx.restore();
    return { x: info.x - 6, y: info.y - 16, w, h: 22 };
  }

  drawLabel(text, x, y) {
    const ctx = this.overlayCtx;
    const rect = this.canvas.parentElement.getBoundingClientRect();
    ctx.save();
    ctx.font = 'bold 13px Consolas, monospace';
    const w = Math.ceil(ctx.measureText(text).width) + 12;
    const h = 22;
    const bx = Math.max(4, Math.min(rect.width - w - 4, x - 6));
    const by = Math.max(4, Math.min(rect.height - h - 4, y - 16));
    ctx.fillStyle = 'rgba(2, 6, 23, 0.78)';
    ctx.strokeStyle = 'rgba(187, 247, 208, 0.95)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(bx, by, w, h, 5);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#dcfce7';
    ctx.fillText(text, bx + 6, by + 15);
    ctx.restore();
  }

  drawMeasurements() {
    const ctx = this.overlayCtx;
    ctx.save();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#22c55e';
    ctx.fillStyle = '#bbf7d0';
    ctx.font = '12px Consolas';
    const drawLine = (m, p1 = 'x1', q1 = 'y1', p2 = 'x2', q2 = 'y2') => {
      const a = this.imageToScreen(m[p1], m[q1]), b = this.imageToScreen(m[p2], m[q2]);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      ctx.beginPath(); ctx.arc(a.x, a.y, 4, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(b.x, b.y, 4, 0, Math.PI * 2); ctx.fill();
    };
    for (const m of [...this.measurements, this.cobbFirstLine ? { ...this.cobbFirstLine, toolType: 'cobb_first' } : null, this.pendingMeasurement].filter(Boolean)) {
      if (m.toolType === 'circle_hu') {
        const c = this.imageToScreen(m.cx, m.cy);
        ctx.beginPath(); ctx.arc(c.x, c.y, Math.max(1, (m.r || 1) * this.zoom), 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(c.x - 4, c.y); ctx.lineTo(c.x + 4, c.y); ctx.moveTo(c.x, c.y - 4); ctx.lineTo(c.x, c.y + 4); ctx.stroke();
        const edge = { x: c.x + (m.r || 1) * this.zoom, y: c.y };
        ctx.beginPath(); ctx.arc(edge.x, edge.y, 4, 0, Math.PI * 2); ctx.fill();
        const info = this.measurementLabelInfo(m);
        if (info) this.drawLabel(info.text, info.x, info.y);
      } else if (m.toolType === 'cobb') {
        drawLine(m, 'x1', 'y1', 'x2', 'y2');
        drawLine(m, 'x3', 'y3', 'x4', 'y4');
        const info = this.measurementLabelInfo(m);
        if (info) this.drawLabel(info.text, info.x, info.y);
      } else if (m.toolType === 'cobb_first' || m.toolType === 'cobb_line') {
        drawLine(m);
      } else {
        drawLine(m);
        const info = this.measurementLabelInfo(m);
        if (info) this.drawLabel(info.text, info.x, info.y);
      }
    }
    ctx.restore();
  }

  exportImageDataUrl(type = 'image/jpeg', quality = 0.92) {
    if (!this.image) return null;
    this.ensureRenderedImage();
    return this.renderCanvas.toDataURL(type, quality);
  }

  emitWindow() { if (this.onWindowChanged) this.onWindowChanged(this.windowCenter, this.windowWidth); }
  emitZoom() { if (this.onZoomChanged) this.onZoomChanged(this.zoom); }
}
window.DicomCanvasViewer = DicomCanvasViewer;
