export const SCALE_KEY = 'songs:interface-scale';

export function normalizedScale(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || value == null || String(value).trim() === '') return 100;
  return Math.min(150, Math.max(85, Math.round(number)));
}

export function readScale(storage) {
  try { return normalizedScale(storage.getItem(SCALE_KEY)); }
  catch { return 100; }
}

export function applyScale(root, storage, value) {
  const scale = normalizedScale(value);
  root.style.setProperty('--interface-scale', String(scale / 100));
  root.dataset.interfaceScale = String(scale);
  updateViewport(root);
  try { storage.setItem(SCALE_KEY, String(scale)); } catch { /* Private mode still scales this page. */ }
  return scale;
}

export function updateViewport(root, width=globalThis.innerWidth, height=globalThis.innerHeight) {
  const factor=Number(root.dataset.interfaceScale||100)/100;
  if(!Number.isFinite(width)||!Number.isFinite(height))return;
  root.style.setProperty('--screen-height',`${height/factor}px`);
  root.style.setProperty('--screen-width',`${width/factor}px`);
  root.dataset.layout=width/factor<760?'compact':'wide';
  root.dataset.shortViewport=height/factor<500?'true':'false';
  root.dataset.narrowViewport=width/factor<360?'true':'false';
  root.dataset.landscape=width>height?'true':'false';
  globalThis.document?.dispatchEvent(new Event('songs:layout'));
}
