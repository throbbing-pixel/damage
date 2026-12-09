export function validateToolSettings(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || JSON.stringify(value).length > 16000) throw Object.assign(new Error('Tool inputs must be a JSON object under 16 KB.'),{status:400});
  const check = v => { if (v && typeof v === 'object') for (const [k,x] of Object.entries(v)) { if (['__proto__','prototype','constructor'].includes(k)) throw Object.assign(new Error('Invalid tool input key.'),{status:400}); check(x); } };
  check(value); return structuredClone(value);
}
export function validateToolEvaluator(value) {
  if (!/^tool-[a-f0-9-]{36}$/.test(value?.id || '') || !/^\d+$/.test(value.version || '') || typeof value.automatic !== 'boolean') throw Object.assign(new Error('Choose a registered tool.'),{status:400});
  return {id:value.id,version:value.version,automatic:value.automatic,settings:validateToolSettings(value.settings || {})};
}
