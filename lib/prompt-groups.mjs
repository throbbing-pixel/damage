import { randomUUID } from 'node:crypto';
import { assert } from './domain.mjs';
import { isActivePrompt } from '../public/project-prompts.mjs';

function members(project, ids) {
  assert(Array.isArray(ids) && ids.length > 0 && ids.length <= 500 && new Set(ids).size === ids.length, 'Choose 1–500 unique prompts.');
  const prompts = ids.map(id => project.prompts?.find(p => p.id === id && !p.deletedAt));
  assert(prompts.every(Boolean), 'A selected prompt is not in this project.', 404);
  return prompts;
}
function groupName(project, name, except) {
  assert(typeof name === 'string' && name.trim() && name.trim().length <= 100, 'Enter a group name (up to 100 characters).');
  name = name.trim();
  assert(!(project.promptGroups || []).some(g => g.id !== except && g.name.toLowerCase() === name.toLowerCase()), 'A group with this name already exists.', 409);
  return name;
}
export function createPromptGroup(project, input) {
  assert(input && typeof input === 'object' && !Array.isArray(input), 'Invalid prompt group.');
  assert(Object.keys(input).every(k => ['name','promptIds','activeOnly'].includes(k)), 'Invalid group option.');
  assert(input.activeOnly === undefined || typeof input.activeOnly === 'boolean', 'activeOnly must be true or false.');
  assert(!(input.activeOnly && input.promptIds !== undefined), 'Choose active prompts or explicit prompt IDs, not both.');
  assert((project.promptGroups || []).length < 100, 'Use up to 100 prompt groups per project.');
  const name = groupName(project, input.name);
  const prompts = members(project, input.activeOnly ? (project.prompts || []).filter(isActivePrompt).map(p => p.id) : input.promptIds);
  const group = { id: randomUUID(), name, promptIds: prompts.map(p => p.id), createdAt: new Date().toISOString() };
  (project.promptGroups ||= []).push(group);
  return { group, groups: project.promptGroups, prompts: [] };
}
export function updatePromptGroup(project, id, input) {
  const group = project.promptGroups?.find(g => g.id === id);
  assert(group, 'Prompt group not found.', 404);
  assert(input && typeof input === 'object' && !Array.isArray(input) && Object.keys(input).length && Object.keys(input).every(k => ['name','addPromptIds','active'].includes(k)), 'Invalid group update.');
  const name = input.name === undefined ? group.name : groupName(project, input.name, id);
  const additions = input.addPromptIds === undefined ? [] : members(project, input.addPromptIds).map(p => p.id);
  const ids = [...new Set([...group.promptIds, ...additions])];
  assert(ids.length <= 500, 'Use up to 500 prompts per group.');
  assert(input.active === undefined || typeof input.active === 'boolean', 'active must be true or false.');
  const prompts = input.active === undefined ? [] : (project.prompts || []).filter(p => ids.includes(p.id) && !p.deletedAt);
  // Validate everything before changing either membership or activation.
  group.name = name; group.promptIds = ids; group.updatedAt = new Date().toISOString();
  for (const prompt of prompts) {
    if (input.active) delete prompt.archivedAt;
    else prompt.archivedAt ||= group.updatedAt;
  }
  return { group, groups: project.promptGroups, prompts };
}
