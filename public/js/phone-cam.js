/**
 * Phone-as-webcam support for a video game-table web app.
 * @module phone-cam
 */

const SESSION_KEY = 'pit:phonecam';

/**
 * Detect whether the current device should be treated as a phone camera.
 * @returns {boolean} True if phone-cam mode is active, false otherwise.
 */
export function detectPhoneCam() {
  try {
    const params = new URLSearchParams(window.location.search);
    const param = params.get('phonecam');
    if (param === '1' || param === '0') {
      sessionStorage.setItem(SESSION_KEY, param);
      return param === '1';
    }
    const stored = sessionStorage.getItem(SESSION_KEY);
    if (stored === '1') return true;
    if (stored === '0') return false;
    return (
      /iPhone|iPod|Android.*Mobile/i.test(navigator.userAgent) ||
      (matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 520)
    );
  } catch {
    return false;
  }
}

/**
 * Enable or disable phone-cam mode, persist the choice, clean the URL and reload.
 * @param {boolean} on - True to enable, false to disable.
 * @returns {void}
 */
export function setPhoneCam(on) {
  try {
    sessionStorage.setItem(SESSION_KEY, on ? '1' : '0');
    const url = new URL(window.location.href);
    url.searchParams.delete('phonecam');
    history.replaceState(null, '', url.toString());
    location.reload();
  } catch {
    /* never throw */
  }
}

/**
 * Determine whether the screen is currently in portrait orientation.
 * @returns {boolean} True if the screen is portrait, false otherwise.
 */
export function isPortraitScreen() {
  try {
    if (screen.orientation && screen.orientation.type) {
      return screen.orientation.type.startsWith('portrait');
    }
    return matchMedia('(orientation: portrait)').matches;
  } catch {
    return false;
  }
}

/**
 * Watch for device orientation changes and invoke a callback with the new portrait state.
 * @param {(isPortrait: boolean) => void} cb - Callback receiving the current portrait state.
 * @returns {() => void} Unsubscribe function to stop watching.
 */
export function watchDeviceOrientation(cb) {
  try {
    let timer = null;

    const schedule = () => {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        try {
          cb(isPortraitScreen());
        } catch {
          /* never throw */
        }
      }, 700);
    };

    const onOrientationChange = () => schedule();
    const mql = matchMedia('(orientation: portrait)');
    const onMqlChange = () => schedule();

    if (screen.orientation && screen.orientation.addEventListener) {
      screen.orientation.addEventListener('change', onOrientationChange);
    }
    window.addEventListener('orientationchange', onOrientationChange);
    if (mql.addEventListener) {
      mql.addEventListener('change', onMqlChange);
    } else if (mql.addListener) {
      mql.addListener(onMqlChange);
    }

    return () => {
      try {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        if (screen.orientation && screen.orientation.removeEventListener) {
          screen.orientation.removeEventListener('change', onOrientationChange);
        }
        window.removeEventListener('orientationchange', onOrientationChange);
        if (mql.removeEventListener) {
          mql.removeEventListener('change', onMqlChange);
        } else if (mql.removeListener) {
          mql.removeListener(onMqlChange);
        }
      } catch {
        /* never throw */
      }
    };
  } catch {
    return () => {};
  }
}

/**
 * Check whether the video track's orientation mismatches the screen orientation.
 * @param {MediaStreamTrack} track - The media stream track to inspect.
 * @returns {boolean} True if the video and screen orientations are mismatched.
 */
export function trackMismatchesScreen(track) {
  try {
    const settings = track.getSettings();
    const width = Number(settings.width);
    const height = Number(settings.height);
    if (!Number.isFinite(width) || !Number.isFinite(height)) return false;

    const videoPortrait = height > width * 1.05;
    const videoLandscape = width > height * 1.05;
    const screenPortrait = isPortraitScreen();

    return (screenPortrait && videoLandscape) || (!screenPortrait && videoPortrait);
  } catch {
    return false;
  }
}

/**
 * Attempt to focus the camera at a given point of interest in video coordinates.
 * @param {MediaStreamTrack} track - The media stream track to apply constraints to.
 * @param {number} nx - Normalized x coordinate (0..1) in video space.
 * @param {number} ny - Normalized y coordinate (0..1) in video space.
 * @returns {Promise<'poi'|'none'>} Resolves with 'poi' if a point-of-interest focus was applied, 'none' otherwise.
 */
export async function focusAt(track, nx, ny) {
  try {
    const caps = track.getCapabilities ? track.getCapabilities() : {};
    const sup = navigator.mediaDevices.getSupportedConstraints
      ? navigator.mediaDevices.getSupportedConstraints()
      : {};

    const c = {};
    if (sup.pointsOfInterest) {
      c.pointsOfInterest = [{ x: nx, y: ny }];
    }
    if (Array.isArray(caps.focusMode)) {
      c.focusMode = caps.focusMode.includes('single-shot') ? 'single-shot' : 'continuous';
    }

    if (Object.keys(c).length === 0) return 'none';

    try {
      await track.applyConstraints({ advanced: [c] });
      return 'poi';
    } catch {
      return 'none';
    }
  } catch {
    return 'none';
  }
}

/**
 * Build focus and zoom control descriptors from a media stream track's capabilities.
 * @param {MediaStreamTrack} track - The media stream track to inspect.
 * @returns {{focus: null | {min: number, max: number, step: number, value: number}, zoom: null | {min: number, max: number, step: number, value: number}}} Control descriptors for focus and zoom.
 */
export function cameraControls(track) {
  try {
    const caps = track.getCapabilities ? track.getCapabilities() : {};
    const settings = track.getSettings();

    const buildControl = (capsEntry, currentValue) => {
      if (!capsEntry || typeof capsEntry.min !== 'number' || typeof capsEntry.max !== 'number') {
        return null;
      }
      if (!(capsEntry.max > capsEntry.min)) return null;
      const min = capsEntry.min;
      const max = capsEntry.max;
      let step = capsEntry.step;
      if (typeof step !== 'number' || step === 0) {
        step = (max - min) / 100;
      }
      const value = typeof currentValue === 'number' ? currentValue : min;
      return { min, max, step, value };
    };

    const focus = buildControl(caps.focusDistance, settings.focusDistance);
    const zoom = buildControl(caps.zoom, settings.zoom);

    return { focus, zoom };
  } catch {
    return { focus: null, zoom: null };
  }
}

/**
 * Set the manual focus distance on a media stream track.
 * @param {MediaStreamTrack} track - The media stream track to apply constraints to.
 * @param {number} v - The desired focus distance value.
 * @returns {Promise<boolean>} True if the constraint was applied successfully, false otherwise.
 */
export async function setFocusDistance(track, v) {
  try {
    const num = Number(v);
    try {
      await track.applyConstraints({ advanced: [{ focusMode: 'manual', focusDistance: num }] });
      return true;
    } catch {
      try {
        await track.applyConstraints({ advanced: [{ focusDistance: num }] });
        return true;
      } catch {
        return false;
      }
    }
  } catch {
    return false;
  }
}

/**
 * Set the zoom level on a media stream track.
 * @param {MediaStreamTrack} track - The media stream track to apply constraints to.
 * @param {number} v - The desired zoom value.
 * @returns {Promise<boolean>} True if the constraint was applied successfully, false otherwise.
 */
export async function setZoom(track, v) {
  try {
    await track.applyConstraints({ advanced: [{ zoom: Number(v) }] });
    return true;
  } catch {
    return false;
  }
}

/**
 * Display a temporary focus ring at the given client coordinates within a tile element.
 * @param {HTMLElement} tileEl - The tile element to append the focus ring to.
 * @param {number} clientX - The client X coordinate of the tap/click.
 * @param {number} clientY - The client Y coordinate of the tap/click.
 * @returns {void}
 */
export function showFocusRing(tileEl, clientX, clientY) {
  try {
    const rect = tileEl.getBoundingClientRect();
    const ring = document.createElement('div');
    ring.className = 'focus-ring';
    ring.style.position = 'absolute';
    ring.style.left = `${clientX - rect.left}px`;
    ring.style.top = `${clientY - rect.top}px`;
    tileEl.appendChild(ring);
    setTimeout(() => {
      try {
        if (ring.parentNode) ring.parentNode.removeChild(ring);
      } catch {
        /* never throw */
      }
    }, 900);
  } catch {
    /* never throw */
  }
}
