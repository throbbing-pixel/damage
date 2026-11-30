export const isActivePrompt = prompt => !prompt.deletedAt && !prompt.archivedAt;

export function selectPromptRange(rows, selected, anchor, id, { shiftKey = false, metaKey = false, ctrlKey = false } = {}) {
  const ids = rows.map(row => row.id), next = new Set(selected.filter(id => ids.includes(id)));
  if (shiftKey && ids.includes(anchor)) {
    const from = ids.indexOf(anchor), to = ids.indexOf(id);
    if (!metaKey && !ctrlKey) next.clear();
    for (const key of ids.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(key);
  } else if (metaKey || ctrlKey) {
    if (next.has(id)) next.delete(id); else next.add(id);
    anchor = id;
  } else { next.clear(); next.add(id); anchor = id; }
  return { selected: [...next], anchor };
}

export function promptGroupState(group, prompts) {
  const members = prompts.filter(p => !p.deletedAt && group.promptIds.includes(p.id));
  const active = members.filter(isActivePrompt).length;
  return { total: members.length, active, checked: members.length > 0 && active === members.length, mixed: active > 0 && active < members.length };
}
