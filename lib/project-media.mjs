// Provider assets belong in a project's tray only when associated with it.
export function projectHumanAssetIds(project, elements = []) {
  const ids = new Set(project.humanAssetIds || []);
  const usedElements = new Set();
  for (const draft of [project.draft, ...(project.jobs || []).map(j => j.draft), ...(project.shots || [])]) {
    for (const alias of draft?.assetAliases || []) {
      if (alias.source === 'human') ids.add(alias.assetId);
      if (alias.elementId) usedElements.add(alias.elementId);
    }
    for (const snapshot of draft?.elementSnapshots || []) if (snapshot.asset?.source?.type === 'human') ids.add(snapshot.asset.source.assetId);
  }
  for (const element of elements) if (element.asset?.source?.type === 'human' && (element.projectId === project.id || usedElements.has(element.id))) ids.add(element.asset.source.assetId);
  return ids;
}
