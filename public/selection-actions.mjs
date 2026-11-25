import { attachLibraryElement, isReferenceRoleSection, toggleOwnedSection } from './prompt-state.mjs';

export function selectedSection(draft, selection) {
  const section = draft.sections.find(s => s.id === selection.sectionId);
  if (!section || section.text !== selection.original || selection.start < 0 || selection.end > section.text.length || selection.start >= selection.end || section.text.slice(selection.start, selection.end) !== selection.text) throw new Error('The selected text changed. Select it again.');
  return section;
}
export function replaceSelectedText(draft, selection, replacement) {
  selectedSection(draft, selection);
  const next = structuredClone(draft), section = next.sections.find(s => s.id === selection.sectionId);
  section.text = section.text.slice(0, selection.start) + replacement + section.text.slice(selection.end);
  return next;
}
export function elementFromSelection(draft, selection, element, { asRole = false } = {}) {
  const source = selectedSection(draft, selection);
  // Extraction is local to this prompt; do not delete content from an existing source element.
  const base = source.elementBindingId ? toggleOwnedSection(draft, source.id, false) : structuredClone(draft);
  if (asRole && !isReferenceRoleSection(source)) {
    const next = attachLibraryElement(base, element);
    return replaceSelectedText(next, selection, '@' + next.assetAliases.at(-1).id);
  }
  const remaining = base.sections.find(s => s.id === source.id);
  const index = base.sections.indexOf(remaining);
  const before = source.text.slice(0, selection.start), after = source.text.slice(selection.end);
  const pieces = [];
  if (before.trim()) pieces.push({ ...remaining, text: before });
  if (after.trim()) pieces.push({ ...remaining, id: before.trim() ? crypto.randomUUID() : remaining.id, title: before.trim() && !isReferenceRoleSection(source) ? '' : remaining.title, text: after });
  base.sections.splice(index, 1, ...pieces);
  const next = attachLibraryElement(base, element);
  const alias = next.assetAliases.at(-1);
  const inserted = next.sections.filter(s => s.elementBindingId === alias.bindingId);
  next.sections = next.sections.filter(s => s.elementBindingId !== alias.bindingId);
  next.sections.splice(index + (before.trim() ? 1 : 0), 0, ...inserted);
  return next;
}
