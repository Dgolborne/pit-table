// public/js/digital/card-zoom.js

/**
 * Positions a fixed-position card zoom element so the whole card is always inside the viewport.
 * @param {HTMLElement} el - The zoom element to position.
 * @param {number} x - Client X coordinate (pointer position).
 * @param {number} y - Client Y coordinate (pointer position).
 */
export function placeZoom(el, x, y) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const M = 8;
  const GAP = 18;

  let w = Math.min(300, vw * 0.42, (vh - 2 * M) * 63 / 88);
  w = Math.max(Math.min(w, vw - 2 * M), 60);
  const h = w * 88 / 63;

  el.style.width = `${Math.round(w)}px`;

  let left;
  if (x + GAP + w <= vw - M) {
    left = x + GAP;
  } else if (x - GAP - w >= M) {
    left = x - GAP - w;
  } else {
    left = (vw - w) / 2;
  }

  let top = Math.min(Math.max(y - h / 2, M), vh - h - M);
  top = Math.max(top, M);

  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(top)}px`;
  el.style.right = 'auto';
  el.style.bottom = 'auto';
}

/**
 * Initializes hover zoom for read-only board mirrors (other players' digital mats inside seat tiles).
 * @param {HTMLElement} root - The root element to attach event delegation to.
 */
export function initMirrorZoom(root) {
  if (root.dataset.zoomInit === '1') return;
  root.dataset.zoomInit = '1';

  const zoom = document.createElement('div');
  zoom.id = 'dt-zoom-mirror';
  zoom.className = 'dtp-preview';
  zoom.innerHTML = '<img alt="">';
  document.body.appendChild(zoom);

  const zoomImg = zoom.querySelector('img');

  root.addEventListener('pointerover', (e) => {
    if (e.pointerType !== 'mouse') return;
    const img = e.target.closest('.dt-mirror .dt-card img');
    if (!img || !root.contains(img)) return;
    zoomImg.src = img.currentSrc || img.src;
    zoomImg.alt = img.alt;
    placeZoom(zoom, e.clientX, e.clientY);
    zoom.classList.add('is-on');
  });

  root.addEventListener('pointermove', (e) => {
    if (zoom.classList.contains('is-on') && e.target.closest('.dt-mirror .dt-card img')) {
      placeZoom(zoom, e.clientX, e.clientY);
    }
  });

  root.addEventListener('pointerout', (e) => {
    if (e.target.closest('.dt-mirror .dt-card img')) {
      zoom.classList.remove('is-on');
    }
  });

  window.addEventListener('scroll', () => zoom.classList.remove('is-on'), { capture: true, passive: true });
  window.addEventListener('blur', () => zoom.classList.remove('is-on'));
}
