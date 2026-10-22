// Generated takes stay available to history and references, outside the library.
export function importedAssets(project) {
  const generated = new Set((project?.jobs || []).map(j => j.assetId).filter(Boolean));
  return (project?.assets || []).filter(a => !a.generation && a.folder !== 'generations' && !generated.has(a.id));
}
export function libraryPage(items, limit = 48) { return items.slice(0, limit); }
