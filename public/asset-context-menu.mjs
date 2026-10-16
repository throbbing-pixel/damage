export function setupAssetContextMenu({ resolveTarget, api, toast }) {
  const menu = document.getElementById('asset-context-menu'), action = document.getElementById('reveal-asset-finder'), hint = document.getElementById('asset-context-hint');
  let selected, origin;
  const close = () => { menu.hidden = true; selected = null; };
  document.addEventListener('contextmenu', event => {
    if (event.target.closest('input,textarea,[contenteditable=true]')) return;
    const target = resolveTarget(event.target);
    if (!target) return close();
    event.preventDefault(); selected = target; origin = event.target.closest('[tabindex],button') || event.target;
    action.disabled = !target.url;
    hint.textContent = target.reason || ''; hint.hidden = !target.reason;
    menu.hidden = false;
    menu.style.left = Math.max(6, Math.min(event.clientX, innerWidth - menu.offsetWidth - 6)) + 'px';
    menu.style.top = Math.max(6, Math.min(event.clientY, innerHeight - menu.offsetHeight - 6)) + 'px';
    (action.disabled ? menu : action).focus();
  });
  action.onclick = async () => {
    const target = selected; close(); if (!target?.url) return;
    try { await api(target.url, 'POST', {}); toast('Revealed in Finder.'); }
    catch (error) { toast(error.message, true); }
  };
  document.addEventListener('pointerdown', event => { if (!menu.contains(event.target)) close(); }, {capture:true});
  document.addEventListener('keydown', event => { if (!menu.hidden && (event.key === 'Escape' || event.key === 'Tab')) { close(); if (event.key === 'Escape') origin?.focus(); } });
  document.addEventListener('scroll', close, {capture:true,passive:true});
  window.addEventListener('resize', close);
}
