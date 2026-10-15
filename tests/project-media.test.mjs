import test from 'node:test';
import assert from 'node:assert/strict';
import { projectHumanAssetIds } from '../lib/project-media.mjs';
test('Real Human trays include only project associations and preserve archived generation references', () => {
  const elements=[{id:'linked',asset:{source:{type:'human',assetId:'linked-human'}}},{id:'owned',projectId:'runner',asset:{source:{type:'human',assetId:'owned-human'}}},{id:'foreign',projectId:'other',asset:{source:{type:'human',assetId:'foreign-human'}}}];
  const p={id:'runner',draft:{assetAliases:[{source:'human',assetId:'direct'},{source:'element',elementId:'linked'}]},jobs:[{draft:{elementSnapshots:[{asset:{source:{type:'human',assetId:'archived'}}}]}}]};
  assert.deepEqual([...projectHumanAssetIds(p,elements)].sort(),['archived','direct','linked-human','owned-human']);
  assert.deepEqual([...projectHumanAssetIds({id:'singers'},elements)],[]);
});
