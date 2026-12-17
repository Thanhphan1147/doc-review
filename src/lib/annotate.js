import { flattenSections } from './format.js';
import { buildAnnotationDraft, snapRange } from './snap.js';

const HOLD_MS = 280;
const TOUCH_SLOP = 10; // before the hold engages, moving more than this is a scroll
const MOUSE_DRAG = 4; // with the mouse button down, moving more than this starts a selection
const EDGE = 64; // auto-scroll band at the top and bottom of the sheet
const MAX_SPEED = 10;
const HEADING_SELECTOR = 'h1,h2,h3,h4,h5,h6';
const IGNORE_SELECTOR = 'button, a, input, textarea, select, label';

// When the finger drifts into a margin or a line gap, probe the nearest text
// around the point so the live preview keeps tracking instead of freezing.
const MOVE_PROBES = (() => {
  const points = [];
  for (const dy of [0, 8, -8, 16, -16, 24, -24, 32, -32]) {
    for (const dx of [0, 10, -10, 22, -22, 36, -36, 52, -52]) points.push([dx, dy]);
  }
  return points.sort((a, b) => Math.hypot(a[0], a[1]) - Math.hypot(b[0], b[1]));
})();

/**
 * The annotate gesture, in one class:
 *   quick swipe            → scroll (we never touch the event)
 *   hold, then drag        → word-snapped range selection
 *   a heading              → its whole section in annotate and delete (hold or
 *                            swipe); update edits the heading's own text only
 *   update mode            → a swipe is clamped to the section it started in:
 *                            the heading line, or that section's own content
 *                            (it stops at the next heading — one section a time)
 *   lift                   → onCommit(draft) with the offsets and quote
 *
 * Touch drives it through touch events (the move listener is non-passive so the
 * page can be held still once the hold wins); the mouse gets the same states
 * with press-drag selecting at once.
 */
export class Annotator {
  constructor({ root, map, content, enabled, onCommit, onLive = null, onError = null }) {
    this.root = root;
    this.map = map;
    this.content = content;
    this.enabled = enabled;
    this.onCommit = onCommit;
    this.onLive = onLive;
    this.onError = onError;
    this.mode = false; // annotate mode: a drag selects at once and the reader does not scroll under the finger
    this.action = 'annotate'; // 'annotate' | 'update' | 'delete' — see setMode
    this.sectionsById = new Map(flattenSections(content.sections).map((s) => [s.id, s]));

    this.state = 'idle'; // idle | pending | selecting
    this.kind = null; // touch | mouse
    this.anchor = 0;
    this.focus = 0;
    this.pointer = { x: 0, y: 0 };
    this.startX = 0;
    this.startY = 0;
    this.timer = 0;
    this.raf = 0;
    this.heading = null;
    this.sectionMode = false;
    this.clamp = null; // update mode: the content span the drag is confined to
    this.lastGestureEnd = -1e9;
    this.attached = false;

    for (const name of [
      '_onTouchStart',
      '_onTouchMove',
      '_onTouchEnd',
      '_onTouchCancel',
      '_onMouseDown',
      '_onMouseMove',
      '_onMouseUp',
    ]) {
      // Every handler reports instead of failing silently: a gesture that cannot
      // run must say why (the reader shows it as a toast).
      const raw = this[name].bind(this);
      this[name] = (e) => {
        try {
          raw(e);
        } catch (err) {
          this._abort();
          if (typeof console !== 'undefined') console.error('[annotate]', err);
          if (this.onError) this.onError(err);
        }
      };
    }
  }

  attach() {
    if (this.attached) return;
    this.attached = true;
    const { root } = this;
    root.addEventListener('touchstart', this._onTouchStart, { passive: true });
    root.addEventListener('touchmove', this._onTouchMove, { passive: false });
    root.addEventListener('touchend', this._onTouchEnd, { passive: false });
    root.addEventListener('touchcancel', this._onTouchCancel, { passive: true });
    root.addEventListener('mousedown', this._onMouseDown);
    window.addEventListener('mousemove', this._onMouseMove);
    window.addEventListener('mouseup', this._onMouseUp);
  }

  detach() {
    if (!this.attached) return;
    this.attached = false;
    const { root } = this;
    root.removeEventListener('touchstart', this._onTouchStart);
    root.removeEventListener('touchmove', this._onTouchMove);
    root.removeEventListener('touchend', this._onTouchEnd);
    root.removeEventListener('touchcancel', this._onTouchCancel);
    root.removeEventListener('mousedown', this._onMouseDown);
    window.removeEventListener('mousemove', this._onMouseMove);
    window.removeEventListener('mouseup', this._onMouseUp);
    this._abort();
  }

  /**
   * Switch a mode on or off. Off, the reader scrolls and taps only open
   * existing notes. On, swipes select immediately and scrolling waits.
   * `action` ('annotate' | 'update' | 'delete') changes how a selection
   * behaves: annotate and delete take a heading as its whole section; update
   * edits the heading's own text and clamps a content swipe to one section's
   * own content (it never crosses a heading), so one update touches one
   * section. Update and delete keep edge punctuation.
   */
  setMode(on, action = 'annotate') {
    this.mode = Boolean(on);
    this.action = action === 'delete' ? 'delete' : action === 'update' ? 'update' : 'annotate';
    if (!this.mode && (this.state === 'selecting' || this.state === 'pending')) this._abort();
  }

  /* ---------- input ---------- */

  _isIgnored(target) {
    return target instanceof Element && !!target.closest(IGNORE_SELECTOR);
  }

  _onTouchStart(e) {
    if (!this.enabled || !this.mode) return;
    if (e.touches.length !== 1) {
      this._abort();
      return;
    }
    if (this._isIgnored(e.target)) return;
    const t = e.touches[0];
    this.kind = 'touch';
    this.startX = t.clientX;
    this.startY = t.clientY;
    this.pointer = { x: t.clientX, y: t.clientY };
    this.state = 'pending';
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (this.state === 'pending' && this.kind === 'touch') this._engageNear(this.pointer.x, this.pointer.y);
    }, HOLD_MS);
  }

  _onTouchMove(e) {
    if (this.kind !== 'touch') return;
    if (e.touches.length !== 1) {
      this._abort();
      return;
    }
    const t = e.touches[0];
    this.pointer = { x: t.clientX, y: t.clientY };
    // Annotate mode: the page never scrolls under the finger, so every move is ours.
    if (this.mode && e.cancelable) e.preventDefault();
    if (this.state === 'pending') {
      const slop = this.mode ? 4 : TOUCH_SLOP;
      if (Math.hypot(t.clientX - this.startX, t.clientY - this.startY) > slop) {
        clearTimeout(this.timer);
        if (this.mode) {
          // Start where the finger began; if that was not on text (a margin, the
          // mode bar, the gap between blocks), take the first text the finger
          // reaches instead of dropping the gesture — but do not go looking for
          // text near the start point, or a swipe from the header would anchor
          // at whatever heading happens to sit above it.
          if (this._engage(this.startX, this.startY)) {
            this._moveTo(t.clientX, t.clientY);
          } else if (this._engageNear(t.clientX, t.clientY)) {
            /* anchor placed under the finger; later moves extend from here */
          }
        } else {
          this._abort();
        }
      }
      return;
    }
    if (this.state === 'selecting') {
      if (e.cancelable) e.preventDefault();
      this._moveTo(t.clientX, t.clientY);
    }
  }

  _onTouchEnd(e) {
    if (this.kind !== 'touch') return;
    if (this.state === 'pending' && this.mode) {
      // A flick fast enough to arrive with no touchmove at all still selects.
      const t = e.changedTouches && e.changedTouches[0];
      if (
        t &&
        Math.hypot(t.clientX - this.startX, t.clientY - this.startY) > 4 &&
        (this._engage(this.startX, this.startY) || this._engage(t.clientX, t.clientY))
      ) {
        this._moveTo(t.clientX, t.clientY);
        if (this.state === 'selecting') {
          if (e.cancelable) e.preventDefault();
          this._finish();
          return;
        }
      }
    }
    if (this.state === 'selecting') {
      if (e.cancelable) e.preventDefault();
      this._finish();
    } else {
      this._abort();
    }
  }

  _onTouchCancel() {
    if (this.kind === 'touch') this._abort();
  }

  _onMouseDown(e) {
    if (!this.enabled || !this.mode || e.button !== 0) return;
    if (this._isIgnored(e.target)) return;
    this.kind = 'mouse';
    this.startX = e.clientX;
    this.startY = e.clientY;
    this.pointer = { x: e.clientX, y: e.clientY };
    this.state = 'pending';
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (this.state === 'pending' && this.kind === 'mouse') this._engageNear(this.pointer.x, this.pointer.y);
    }, HOLD_MS);
  }

  _onMouseMove(e) {
    if (this.kind !== 'mouse') return;
    this.pointer = { x: e.clientX, y: e.clientY };
    if (this.state === 'pending') {
      if (Math.hypot(e.clientX - this.startX, e.clientY - this.startY) > MOUSE_DRAG) {
        clearTimeout(this.timer);
        if (this._engageNear(this.startX, this.startY)) this._moveTo(e.clientX, e.clientY);
      }
      return;
    }
    if (this.state === 'selecting') this._moveTo(e.clientX, e.clientY);
  }

  _onMouseUp() {
    if (this.kind !== 'mouse') return;
    if (this.state === 'selecting') this._finish();
    else this._abort();
  }

  /* ---------- selection ---------- */

  /** Put the anchor at (x, y). Returns false (and leaves the gesture pending) when the point is not on text. */
  _engage(x, y) {
    const caret = this.map.caretAt(x, y, this.root);
    if (!caret) return false;
    clearTimeout(this.timer);
    this.state = 'selecting';
    this.anchor = caret.offset;
    this.focus = caret.offset;
    const heading = this._headingAt(caret.node);
    if (heading) {
      // Update mode edits the heading's own text (rename), never the section.
      this.sectionMode = this.action !== 'update';
      this.heading = heading;
      this.clamp = null;
    } else {
      this.heading = null;
      this.sectionMode = false;
      // Update mode never leaves the section the drag started in: a card in
      // the content is clamped to that section's own content, so the swipe
      // stops at the next heading (a sub-section included).
      this.clamp = this.action === 'update' ? this.map.contentAt(caret.offset) : null;
    }
    this._updateLive();
    this._startAutoScroll();
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') navigator.vibrate(8);
    return true;
  }

  /**
   * Fingers are imprecise and text sits inside margins, so a point that lands
   * just off a line still finds it by probing a little up and down first.
   */
  _engageNear(x, y) {
    for (const dy of [0, 8, -8, 16, -16, 24, -24]) {
      if (this._engage(x, y + dy)) return true;
    }
    return false;
  }

  _headingAt(node) {
    const el = node.parentElement ? node.parentElement.closest(HEADING_SELECTOR) : null;
    if (!el || !this.root.contains(el)) return null;
    const sectionId = el.dataset.section;
    if (!sectionId) return null;
    const section = this.map.sectionBounds(sectionId);
    const own = this.map.boundsOf(el);
    if (!section || !own) return null;
    const info = this.sectionsById.get(sectionId);
    return {
      sectionId,
      title: info ? info.title : el.textContent.trim(),
      start: own.start,
      end: own.end,
      sectionStart: section.start,
      sectionEnd: section.end,
    };
  }

  _moveTo(x, y) {
    this.pointer = { x, y };
    let caret = this.map.caretAt(x, y, this.root);
    if (!caret) {
      for (const [dx, dy] of MOVE_PROBES) {
        if (dx === 0 && dy === 0) continue;
        caret = this.map.caretAt(x + dx, y + dy, this.root);
        if (caret) break;
      }
    }
    if (!caret) return;
    this._applyCaret(caret.offset);
  }

  _applyCaret(offset) {
    if (this.state !== 'selecting') return;
    if (this.heading) {
      if (this.action !== 'update') {
        // A heading is always its whole section (annotate and delete), drag or not.
        this.sectionMode = true;
        this._updateLive();
        return;
      }
      // Update mode edits the heading's own text: keep the drag inside the heading line.
      this.sectionMode = false;
      const { start, end } = this.heading;
      this.focus = Math.min(Math.max(offset, start), end);
      this.anchor = Math.min(Math.max(this.anchor, start), end);
    } else if (this.clamp) {
      // Update mode stays inside the section's own content.
      this.focus = Math.min(Math.max(offset, this.clamp.start), this.clamp.end);
    } else {
      this.focus = offset;
    }
    this._updateLive();
  }

  /** In delete mode, any heading a selection touches pulls in its whole section. */
  _expandToSections(sel) {
    const headings = this.map.headings || [];
    let { start, end } = sel;
    let hit = null;
    let changed = true;
    while (changed) {
      changed = false;
      for (const h of headings) {
        if (h.end <= start || h.start >= end) continue;
        if (!hit) hit = h;
        if (h.sectionStart < start) {
          start = h.sectionStart;
          changed = true;
        }
        if (h.sectionEnd > end) {
          end = h.sectionEnd;
          changed = true;
        }
      }
    }
    return hit ? { start, end, section: hit } : sel;
  }

  _selection() {
    const text = this.map.text;
    const heading = this.heading;
    if (heading && (this.sectionMode || this.action !== 'update')) {
      return { start: heading.sectionStart, end: heading.sectionEnd, section: heading };
    }
    if (heading) return snapRange(text, this.anchor, this.focus, heading.start, heading.end);
    if (this.clamp) {
      // An update swipe stops at the edge of the section's content it began in.
      return snapRange(text, this.anchor, this.focus, this.clamp.start, this.clamp.end, { keepPunctuation: true });
    }
    let sel = snapRange(text, this.anchor, this.focus, 0, text.length, {
      keepPunctuation: this.action === 'delete' || this.action === 'update',
    });
    if (this.action === 'delete') sel = this._expandToSections(sel);
    return sel;
  }

  /** What the finger is covering right now: the raw span, so the preview tracks every move. */
  _liveSelection() {
    const text = this.map.text;
    const heading = this.heading;
    if (this.sectionMode && heading) return { start: heading.sectionStart, end: heading.sectionEnd };
    let a = Math.min(this.anchor, this.focus);
    let b = Math.max(this.anchor, this.focus);
    a = Math.min(Math.max(a, 0), text.length);
    b = Math.min(Math.max(b, 0), text.length);
    while (a < b && /\s/.test(text[a])) a++;
    while (b > a && /\s/.test(text[b - 1])) b--;
    return b > a ? { start: a, end: b } : null;
  }

  _updateLive() {
    if (!this.onLive) return;
    const sel = this._liveSelection();
    if (!sel || sel.end <= sel.start) {
      this.onLive(null);
      return;
    }
    this.onLive({
      kind: this.sectionMode ? 'section' : 'range',
      text: this.map.text.slice(sel.start, sel.end),
      sectionTitle: this.sectionMode && this.heading ? this.heading.title : null,
      start: sel.start,
      end: sel.end,
    });
  }

  /** Clear the live selection preview (called when the composer closes). */
  clearLive() {
    if (this.onLive) this.onLive(null);
  }

  _finish() {
    const sel = this._selection();
    const sectionMode = this.sectionMode;
    const heading = this.heading;
    clearTimeout(this.timer);
    this._stopAutoScroll();
    this.state = 'idle';
    this.kind = null;
    this.lastGestureEnd = performance.now();
    this.anchor = 0;
    this.focus = 0;
    this.heading = null;
    this.sectionMode = false;
    this.clamp = null;
    if (!sel || sel.end <= sel.start) {
      this.clearLive();
      return;
    }
    const section = sel.section || (sectionMode && heading ? heading : null);
    const draft = section
      ? buildAnnotationDraft(this.map.text, {
          kind: 'section',
          sectionId: section.sectionId,
          sectionTitle: section.title,
          start: sel.start,
          end: sel.end,
        })
      : buildAnnotationDraft(this.map.text, { kind: 'range', start: sel.start, end: sel.end });
    // Update mode edits the visible selection, not the offset space's synthetic
    // "\\n" separators between text nodes.
    if (this.action === 'update' && draft.kind === 'range') {
      draft.quote = this.map.editText(sel.start, sel.end);
    }
    this.onCommit(draft);
  }

  _abort() {
    clearTimeout(this.timer);
    this._stopAutoScroll();
    this.state = 'idle';
    this.kind = null;
    this.anchor = 0;
    this.focus = 0;
    this.heading = null;
    this.sectionMode = false;
    this.clamp = null;
    this.clearLive();
  }

  /* ---------- edge auto-scroll ---------- */

  _startAutoScroll() {
    this._stopAutoScroll();
    if (this.kind !== 'touch') return;
    const sheet = this.root.closest('.sheet');
    if (!sheet) return;

    const step = () => {
      if (this.state !== 'selecting') return;
      const rect = sheet.getBoundingClientRect();
      const y = this.pointer.y;
      let dy = 0;
      if (y < rect.top + EDGE) dy = -Math.ceil(((rect.top + EDGE - y) / EDGE) * MAX_SPEED);
      else if (y > rect.bottom - EDGE) dy = Math.ceil(((y - (rect.bottom - EDGE)) / EDGE) * MAX_SPEED);
      if (dy !== 0) {
        const max = sheet.scrollHeight - sheet.clientHeight;
        const next = Math.min(Math.max(sheet.scrollTop + dy, 0), max);
        if (next !== sheet.scrollTop) {
          sheet.scrollTop = next;
          const clampedY = Math.min(Math.max(y, rect.top + 1), rect.bottom - 1);
          const caret = this.map.caretAt(this.pointer.x, clampedY, this.root);
          if (caret) this._applyCaret(caret.offset);
        }
      }
      this.raf = requestAnimationFrame(step);
    };
    this.raf = requestAnimationFrame(step);
  }

  _stopAutoScroll() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  /* ---------- taps ---------- */

  /** True right after a selection gesture, so its closing click is not read as a tap. */
  recentGesture() {
    return performance.now() - this.lastGestureEnd < 500;
  }

  /** Resolve a viewport point for tap hit-testing. */
  locate(x, y) {
    const caret = this.map.caretAt(x, y, this.root);
    if (!caret) return null;
    const heading = this._headingAt(caret.node);
    return { offset: caret.offset, headingSectionId: heading ? heading.sectionId : null };
  }
}
