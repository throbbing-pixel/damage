import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, rename, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../lib/store.mjs';
import { importedAssets, libraryPage } from '../public/library-assets.mjs';
async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'damage-generation-storage-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const store = new Store(root), project = await store.create('Media');
  return {store,project};
}
test('generated outputs use separate storage while imported media remains in inbox', async t => {
  const {store,project} = await fixture(t);
  const imported = await store.addAsset(project,{name:'source.mp4',mime:'video/mp4',bytes:Buffer.from('source')});
  const generated = await store.addAsset(project,{name:'take.mp4',mime:'video/mp4',bytes:Buffer.from('take'),generation:{prompt:'Original prompt'}});
  assert.equal(imported.folder,'inbox'); assert.equal(generated.folder,'generations');
  assert.equal((await readFile(store.assetPath(project,generated))).toString(),'take');
  assert.deepEqual(importedAssets(project).map(a=>a.id),[imported.id]);
});
test('migration preserves IDs, job links, references and bytes, backs up metadata and is repeatable', async t => {
  const {store,project} = await fixture(t);
  const source = await store.addAsset(project,{name:'source.mp4',mime:'video/mp4',bytes:Buffer.from('source')});
  const take = await store.addAsset(project,{name:'take.mp4',mime:'video/mp4',bytes:Buffer.from('take')});
  project.jobs=[{id:'job',assetId:take.id}]; project.draft.references=[take.id]; await store.save(project);
  const before = await readFile(path.join(store.dir(project.id),'project.json'));
  assert.equal(await store.migrateGenerationAssets(project),1);
  const saved=await store.get(project.id);
  assert.equal(saved.assets.find(a=>a.id===take.id).folder,'generations');
  assert.deepEqual(saved.jobs,project.jobs); assert.deepEqual(saved.draft.references,[take.id]);
  assert.equal((await readFile(store.assetPath(saved,saved.assets[1]))).toString(),'take');
  assert.equal((await readFile(store.assetPath(saved,source))).toString(),'source');
  assert.deepEqual(await readFile(path.join(store.dir(project.id),'project.before-generation-storage.json')),before);
  assert.equal(await store.migrateGenerationAssets(saved),0);
});
test('migration recovers files moved before metadata was saved', async t => {
  const {store,project} = await fixture(t);
  const take=await store.addAsset(project,{name:'take.mp4',mime:'video/mp4',bytes:Buffer.from('take')});
  project.jobs=[{assetId:take.id}]; await store.save(project);
  await mkdir(path.join(store.dir(project.id),'generations'));
  await rename(store.assetPath(project,take),store.assetPath(project,{...take,folder:'generations'}));
  assert.equal(await store.migrateGenerationAssets(await store.get(project.id)),1);
});
test('library excludes generated takes even before migration and limits initial cards', () => {
  const assets=Array.from({length:500},(_,i)=>({id:String(i),folder:'inbox'}));
  assets[0].generation={}; assets[1].folder='generations';
  const project={assets,jobs:[{assetId:'2'}]};
  assert.equal(importedAssets(project).length,497);
  assert.equal(libraryPage(importedAssets(project)).length,48);
  assert.equal(libraryPage(importedAssets(project),96).length,96);
});
