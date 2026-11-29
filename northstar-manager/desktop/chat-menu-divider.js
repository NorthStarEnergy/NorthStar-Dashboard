/* Shared by the dashboard chat and the packaged development window. */
(() => {
  'use strict';
  const script = document.currentScript;
  const desktop = script.dataset.surface === 'desktop';
  const stylesheet = document.createElement('link');
  stylesheet.rel = 'stylesheet';
  stylesheet.href = new URL('chat-menu-divider.css', script.src).href;
  document.head.append(stylesheet);

  const body = document.body;
  const key = desktop ? 'northstar-development-menu-width' : 'northstar-dashboard-chat-menu-width';
  const grip = document.createElement('div');
  grip.className = 'ns-chat-menu-divider';
  grip.tabIndex = 0;
  grip.setAttribute('role', 'separator');
  grip.setAttribute('aria-label', 'Resize chat menu');
  grip.setAttribute('aria-orientation', 'vertical');
  grip.title = 'Resize chat menu';
  if (desktop) {
    body.classList.add('ns-development-window');
    document.querySelector('main').prepend(grip);
  } else {
    body.append(grip);
  }

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'ns-chat-menu-toggle';
  toggle.innerHTML = '<svg aria-hidden="true" width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2" y="3" width="16" height="14" rx="2"/><path d="M8 3v14"/><path class="ns-chat-menu-chevron" d="m14 7-3 3 3 3"/></svg>';
  grip.after(toggle);
  const collapsedKey = key.replace('-width', '-collapsed');
  let collapsed = false;
  try { collapsed = localStorage.getItem(collapsedKey) === 'true'; } catch {}
  function showMenuState() {
    body.classList.toggle('ns-chat-menu-collapsed', collapsed);
    const label = collapsed ? 'Open chat menu' : 'Collapse chat menu';
    toggle.title = label;
    toggle.setAttribute('aria-label', label);
    toggle.setAttribute('aria-expanded', String(!collapsed));
  }
  toggle.onclick = () => {
    collapsed = !collapsed;
    showMenuState();
    try { localStorage.setItem(collapsedKey, String(collapsed)); } catch {}
    refresh();
  };
  showMenuState();

  let preferred = 0;
  try { preferred = Number(localStorage.getItem(key)); } catch {}
  let drag;
  function limits() {
    const max = Math.min(600, Math.floor(document.documentElement.clientWidth * 0.55));
    return {min: Math.min(128, max), max};
  }
  function refresh() {
    const {min, max} = limits();
    if (Number.isFinite(preferred) && preferred > 0) {
      const width = Math.max(min, Math.min(max, Math.round(preferred)));
      body.style.setProperty('--ns-chat-menu-width', width + 'px');
      body.classList.add('ns-chat-menu-sized');
    }
    grip.setAttribute('aria-valuemin', String(min));
    grip.setAttribute('aria-valuemax', String(max));
    grip.setAttribute('aria-valuenow', String(Math.round(grip.getBoundingClientRect().left)));
  }
  function resize(width) {
    const {min, max} = limits();
    preferred = Math.round(Math.max(min, Math.min(max, width)));
    refresh();
  }
  function save() {
    try { localStorage.setItem(key, String(preferred)); } catch {}
  }
  grip.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    grip.focus({preventScroll:true});
    drag = {id:event.pointerId, offset:event.clientX - grip.getBoundingClientRect().left, previous:preferred};
    grip.setPointerCapture(event.pointerId);
    body.classList.add('ns-chat-menu-dragging');
  };
  grip.onpointermove = event => {
    if (drag?.id === event.pointerId) resize(event.clientX - drag.offset);
  };
  grip.onpointerup = event => {
    if (drag?.id !== event.pointerId) return;
    resize(event.clientX - drag.offset);
    save();
    drag = null;
    body.classList.remove('ns-chat-menu-dragging');
    grip.releasePointerCapture(event.pointerId);
  };
  grip.onlostpointercapture = () => {
    if (!drag) return;
    preferred = drag.previous;
    drag = null;
    body.classList.remove('ns-chat-menu-dragging');
    if (!preferred) body.classList.remove('ns-chat-menu-sized');
    refresh();
  };
  grip.onkeydown = event => {
    const {min, max} = limits();
    const width = grip.getBoundingClientRect().left;
    const widths = {ArrowLeft: width - 12, ArrowRight: width + 12, Home: min, End: max};
    if (!Object.hasOwn(widths, event.key)) return;
    event.preventDefault();
    resize(widths[event.key]);
    save();
  };
  stylesheet.addEventListener('load', refresh);
  grip.addEventListener('focus', refresh);
  window.addEventListener('resize', refresh);
  refresh();
})();
