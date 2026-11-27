// Keep the range in sync even if a touch gesture is cancelled or the source changes.
export function attachProgress(audio, {seek, current, duration, format, onUpdate = () => {}, canSeek = () => true, win = window}) {
  let dragging = false;
  const ready = () => canSeek() && Number.isFinite(audio.duration) && audio.duration > 0 && audio.readyState > 0;
  function sync() {
    seek.disabled = !ready();
    duration.textContent = format(ready() ? audio.duration : 0);
    if (dragging) return;
    const time = ready() ? Math.max(0, Math.min(audio.duration, audio.currentTime || 0)) : 0;
    seek.value = ready() ? Math.round(time / audio.duration * 1000) : 0;
    seek.style.setProperty('--p', `${Number(seek.value) / 10}%`);
    current.textContent = format(time);
    onUpdate();
  }
  function seekTo(time) {
    if (!ready() || !Number.isFinite(time)) { reset(); return false; }
    try { audio.currentTime = Math.max(0, Math.min(audio.duration, time)); return true; }
    catch { return false; }
    finally { dragging = false; sync(); }
  }
  function reset() { dragging = false; sync(); }
  function commit() {
    if (dragging) seekTo(Number(seek.value) / 1000 * audio.duration);
    else sync();
  }
  seek.addEventListener('input', () => {
    if (!ready()) return reset();
    dragging = true;
    current.textContent = format(Number(seek.value) / 1000 * audio.duration);
    seek.style.setProperty('--p', `${Number(seek.value) / 10}%`);
  });
  for (const name of ['change', 'pointerup', 'blur']) seek.addEventListener(name, commit);
  for (const name of ['pointercancel', 'touchcancel']) seek.addEventListener(name, reset);
  win.addEventListener('blur', reset);
  for (const name of ['loadedmetadata', 'durationchange', 'timeupdate', 'seeked', 'ended']) audio.addEventListener(name, sync);
  audio.addEventListener('emptied', reset);
  sync();
  return {reset, sync, seekTo};
}

// A waveform is the visible timeline. It shares the existing progress
// controller, so dragging never replaces a source or changes play/pause state.
export function attachWaveformSeek(audio, surface, timeline, {canSeek = () => true} = {}) {
  let pointer = null;
  const ready = () => canSeek() && Number.isFinite(audio.duration) && audio.duration > 0 && audio.readyState > 0;
  const sync = () => {
    surface.setAttribute('aria-disabled', String(!ready()));
    surface.setAttribute('aria-valuemax', String(ready() ? audio.duration : 0));
    surface.setAttribute('aria-valuenow', String(ready() ? audio.currentTime : 0));
  };
  const at = event => {
    const rect = surface.getBoundingClientRect();
    if (ready() && rect.width > 0) timeline.seekTo(Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) * audio.duration);
    sync();
  };
  surface.tabIndex = 0;
  surface.setAttribute('role', 'slider');
  surface.setAttribute('aria-label', 'Позиция воспроизведения');
  surface.setAttribute('aria-valuemin', '0');
  surface.addEventListener('pointerdown', event => {
    if (!ready() || event.button != null && event.button !== 0) return;
    event.preventDefault(); pointer = event.pointerId;
    surface.setPointerCapture?.(pointer); at(event);
  });
  surface.addEventListener('pointermove', event => { if (pointer === event.pointerId) at(event); });
  surface.addEventListener('pointerup', event => {
    if (pointer !== event.pointerId) return;
    at(event); pointer = null;
    if (surface.hasPointerCapture?.(event.pointerId)) surface.releasePointerCapture(event.pointerId);
  });
  for (const name of ['pointercancel', 'lostpointercapture']) surface.addEventListener(name, () => { pointer = null; sync(); });
  surface.addEventListener('keydown', event => {
    if (!ready() || !['ArrowLeft','ArrowRight','Home','End','PageUp','PageDown'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? audio.duration
      : audio.currentTime + ({ArrowLeft:-5,ArrowRight:5,PageUp:15,PageDown:-15}[event.key]);
    timeline.seekTo(next); sync();
  });
  for (const name of ['timeupdate','loadedmetadata','durationchange','seeked','emptied']) audio.addEventListener(name, sync);
  sync();
}
