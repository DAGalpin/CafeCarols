/**
 * Screen Wake Lock controller for keeping the display awake while a carol or pitch sequence is
 * actively playing, with automatic re-acquisition when returning to a visible tab and safe
 * async race protection when playback stops before acquisition resolves.
 */
export class ScreenWakeLockController {
  constructor({
    nav = typeof navigator !== 'undefined' ? navigator : null,
    doc = typeof document !== 'undefined' ? document : null,
  } = {}) {
    this.nav = nav;
    this.doc = doc;
    this.sentinel = null;
    this.desired = false;
    this.requestInFlight = false;

    this.boundVisibilityChange = () => {
      if (this.desired && this.doc?.visibilityState === 'visible') {
        this.acquire();
      }
    };

    if (this.doc && typeof this.doc.addEventListener === 'function') {
      this.doc.addEventListener('visibilitychange', this.boundVisibilityChange);
    }
  }

  get isSupported() {
    return Boolean(this.nav?.wakeLock && typeof this.nav.wakeLock.request === 'function');
  }

  get isHeld() {
    return Boolean(this.sentinel && !this.sentinel.released);
  }

  setActive(active) {
    const next = Boolean(active);
    this.desired = next;
    if (next) {
      return this.acquire();
    }
    return this.release();
  }

  async acquire() {
    if (!this.desired || !this.isSupported) return false;
    if (this.doc && this.doc.visibilityState === 'hidden') return false;
    if (this.isHeld || this.requestInFlight) return this.isHeld;

    this.requestInFlight = true;
    try {
      const sentinel = await this.nav.wakeLock.request('screen');
      if (!this.desired) {
        // Playback stopped while the request was pending — release immediately so no lock leaks.
        await sentinel.release().catch(() => {});
        return false;
      }
      this.sentinel = sentinel;
      if (typeof sentinel.addEventListener === 'function') {
        sentinel.addEventListener('release', () => {
          if (this.sentinel === sentinel) {
            this.sentinel = null;
          }
        });
      }
      return true;
    } catch {
      // Browser denied wake lock (e.g. battery saver, non-HTTPS context, unsupported browser)
      return false;
    } finally {
      this.requestInFlight = false;
    }
  }

  async release() {
    const current = this.sentinel;
    this.sentinel = null;
    if (!current || current.released) return;
    try {
      await current.release();
    } catch {
      // ignore release errors
    }
  }

  dispose() {
    this.desired = false;
    if (this.doc && typeof this.doc.removeEventListener === 'function') {
      this.doc.removeEventListener('visibilitychange', this.boundVisibilityChange);
    }
    return this.release();
  }
}
