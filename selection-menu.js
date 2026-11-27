// Selection geometry uses the visible viewport, including a mobile keyboard.
export function menuPosition(anchor, size, viewport) {
  const gap = 8;
  const left = Math.max(viewport.left + gap, Math.min(
    anchor.left + anchor.width / 2 - size.width / 2,
    viewport.left + viewport.width - size.width - gap,
  ));
  const above = anchor.top - size.height - gap;
  const top = Math.max(viewport.top + gap, Math.min(
    above >= viewport.top + gap ? above : anchor.bottom + gap,
    viewport.top + viewport.height - size.height - gap,
  ));
  return {left, top};
}

export function attachSelectionMenu({owner, area, toolbar}) {
  let range = null, dragging = false, timer, palette = null;
  const abort = new AbortController();
  const on = (target, name, fn, options = {}) => target.addEventListener(name, fn, {...options, signal: abort.signal});
  const viewport = () => {
    const v = window.visualViewport;
    return {left: v?.offsetLeft || 0, top: v?.offsetTop || 0,
      width: v?.width || innerWidth, height: v?.height || innerHeight};
  };
  const hide = () => {
    if (toolbar.matches(':popover-open')) toolbar.hidePopover();
    toolbar.hidden = true;
  };
  const place = element => {
    const box = viewport();
    const zoom = element.currentCSSZoom || parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
    element.style.maxWidth = `${Math.max(0, box.width - 16) / zoom}px`;
    element.style.maxHeight = `${Math.max(0, box.height - 16) / zoom}px`;
    const size = element.getBoundingClientRect();
    if (element === palette && matchMedia('(max-width: 700px)').matches) {
      element.style.left = `${(box.left + 8) / zoom}px`;
      element.style.top = `${(box.top + box.height - size.height - 8) / zoom}px`;
    } else if (range && area.contains(range.commonAncestorContainer)) {
      const anchor = range.getBoundingClientRect();
      const p = menuPosition(anchor, size, box);
      element.style.left = `${p.left / zoom}px`; element.style.top = `${p.top / zoom}px`;
    }
  };
  const refresh = () => {
    clearTimeout(timer);
    if (!owner.isConnected) return;
    if (palette?.open) { place(palette); return; }
    const selection = getSelection();
    if (!selection?.rangeCount || selection.isCollapsed ||
        !area.contains(selection.getRangeAt(0).commonAncestorContainer)) {
      if (!toolbar.contains(document.activeElement)) hide();
      return;
    }
    range = selection.getRangeAt(0).cloneRange();
    if (dragging) return;
    const rect = range.getBoundingClientRect(), visible = area.getBoundingClientRect();
    const box = viewport();
    if (rect.bottom < Math.max(visible.top, box.top) ||
        rect.top > Math.min(visible.bottom, box.top + box.height)) { hide(); return; }
    toolbar.hidden = false;
    if (!toolbar.matches(':popover-open')) toolbar.showPopover();
    place(toolbar);
    for (const button of toolbar.querySelectorAll('[data-command]')) {
      button.setAttribute('aria-pressed', String(document.queryCommandState(button.dataset.command)));
    }
  };
  on(document, 'selectionchange', () => { clearTimeout(timer); timer = setTimeout(refresh, 140); });
  on(area, 'pointerdown', () => { dragging = true; hide(); });
  on(document, 'pointerup', () => { dragging = false; refresh(); });
  on(document, 'pointercancel', () => { dragging = false; refresh(); });
  on(document, 'scroll', refresh, {capture: true});
  on(window, 'resize', refresh);
  if (window.visualViewport) {
    on(window.visualViewport, 'resize', refresh);
    on(window.visualViewport, 'scroll', refresh);
  }
  on(document, 'pointerdown', event => {
    if (!owner.contains(event.target)) { hide(); range = null; }
  });
  on(toolbar, 'keydown', event => {
    if (event.key === 'Escape') { hide(); area.focus({preventScroll: true}); }
  });
  // Editors are replaced during navigation. Release all global listeners.
  const observer = new MutationObserver(() => {
    if (!owner.isConnected) {
      clearTimeout(timer); abort.abort(); observer.disconnect();
      if (palette?.open) palette.close();
    }
  });
  on(area, 'focus', () => observer.observe(document.body, {childList: true, subtree: true}), {once: true});
  return {
    restore() {
      if (!owner.isConnected) return false;
      if (palette?.open) palette.close();
      area.focus({preventScroll: true});
      if (!range || !area.contains(range.commonAncestorContainer)) return false;
      const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
      return true;
    },
    changed: refresh,
    openPalette(dialog) {
      if (palette?.open) palette.close();
      palette = dialog;
      hide();
      dialog.showModal();
      place(dialog);
    },
    closePalette() { if (palette?.open) palette.close(); },
    resume(dialog) {
      if (palette !== dialog) return;
      palette = null;
      // A queued dialog close must not steal a newer selection in another field.
      const selection = getSelection();
      const active = document.activeElement;
      if ((active !== document.body && !owner.contains(active)) ||
          (selection?.rangeCount && !selection.isCollapsed && !owner.contains(selection.anchorNode))) {
        range = null; hide(); return;
      }
      this.restore(); refresh();
    },
  };
}
