import {activeTimedLine} from './lyrics.js?v=polish1';

// A single playback event is shared by all visible readers. Disconnected readers
// release their handlers on the next tick; manual navigation suspends scrolling.
export function attachLyricFollow({container, rows, lines, position, scrollRoot, button, events = document}) {
  let follow = true, active = null, forceNext = true;
  const stop = () => { follow = false; button.hidden = false; button.textContent = 'К текущей строке'; };
  const scroll = (row, force = false) => {
    if (!row) return;
    const rect = row.getBoundingClientRect();
    if (scrollRoot) {
      const bounds = scrollRoot.getBoundingClientRect();
      if (force || rect.top < bounds.top + 35 || rect.bottom > bounds.bottom - 35)
        scrollRoot.scrollTo({top: scrollRoot.scrollTop + rect.top - bounds.top - bounds.height * .35, behavior:'smooth'});
    } else if (force || rect.top < 100 || rect.bottom > innerHeight * .65) {
      window.scrollBy({top:rect.top - innerHeight * .35, behavior:'smooth'});
    }
  };
  const update = () => {
    if (!container.isConnected) return dispose();
    if (container.closest('[hidden]')) return;
    const seconds = position();
    const next = seconds == null ? null : activeTimedLine(lines, seconds);
    if (next === active) return;
    active = next;
    for (const [line, row] of rows) {
      row.classList.toggle('is-current-line', line === active);
      if (line === active) row.setAttribute('aria-current','true'); else row.removeAttribute('aria-current');
    }
    if (follow && active != null) {scroll(rows.get(active),forceNext);forceNext=false;}
  };
  const resume = () => { follow = true; forceNext=true; button.hidden = true; active = null; update(); };
  const gestures=scrollRoot || container, wheelTarget=scrollRoot || window;
  gestures.addEventListener('touchstart',stop,{passive:true});gestures.addEventListener('pointerdown',stop,{passive:true});wheelTarget.addEventListener('wheel',stop,{passive:true});
  const key = e => {if (['ArrowDown','ArrowUp','PageDown','PageUp','Home','End'].includes(e.key)) stop();};
  container.addEventListener('keydown', key);
  button.addEventListener('click', resume);
  events.addEventListener('songs:playback', update);
  function dispose() {
    events.removeEventListener('songs:playback',update);
    gestures.removeEventListener('touchstart',stop);gestures.removeEventListener('pointerdown',stop);wheelTarget.removeEventListener('wheel',stop);
    container.removeEventListener('keydown',key);button.removeEventListener('click',resume);
  }
  queueMicrotask(update);
  dispose.resume=resume;
  return dispose;
}
