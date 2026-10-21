export const pitchDefaults = { id: 'pitch', version: '1', automatic: false, targetNote: '{note}', start: 0.5, end: 3.1, toleranceCents: 50, minimumMatchPercent: 80, minimumVoicedPercent: 50 };
export function validatePitchSettings(value) {
  const bad = message => { throw Object.assign(new Error(message), {status:400}); };
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !Object.hasOwn(pitchDefaults,k))) bad('Invalid pitch evaluator settings.');
  const c = {...pitchDefaults,...value};
  if (c.id !== 'pitch' || c.version !== '1' || typeof c.automatic !== 'boolean') bad('Choose the supported pitch evaluator.');
  if (typeof c.targetNote !== 'string' || !c.targetNote.trim() || c.targetNote.length>160) bad('Set a target note or {note}.');
  if (![c.start,c.end,c.toleranceCents,c.minimumMatchPercent,c.minimumVoicedPercent].every(Number.isFinite) || c.start<0 || c.end<=c.start || c.end>120 || c.end-c.start<.2 || c.toleranceCents<=0 || c.toleranceCents>600 || c.minimumMatchPercent<0 || c.minimumMatchPercent>100 || c.minimumVoicedPercent<1 || c.minimumVoicedPercent>100) bad('Use a valid interval (0–120 seconds, at least 0.2s), tolerance (0–600 cents), and percentages.');
  return c;
}
export function resolvedPitchSettings(settings, draft) {
  const c=validatePitchSettings(settings), values=new Map((draft.variables||[]).map(v=>[v.name,v.value||v.defaultValue||'']));
  const note=c.targetNote.replace(/\{([a-zA-Z][a-zA-Z0-9_-]*)\}/g,(_,name)=>values.get(name)||'').trim();
  const match=/^([A-Ga-g])([#b♯♭]?)(-?\d)(?:\s*\(\s*\d+(?:\.\d+)?\s*Hz\s*\))?$/i.exec(note);
  if (!match) throw Object.assign(new Error('The recorded take needs a target note such as C4 or C#4 (277.18 Hz).'),{status:400});
  const midi=(Number(match[3])+1)*12+({C:0,D:2,E:4,F:5,G:7,A:9,B:11}[match[1].toUpperCase()])+(['#','♯'].includes(match[2])?1:['b','♭'].includes(match[2])?-1:0);
  const hz=440*2**((midi-69)/12);
  if(hz<50||hz>1200) throw Object.assign(new Error('Pitch analysis supports target frequencies from 50 to 1200 Hz.'),{status:400});
  return {...c,targetNote:note,targetMidi:midi,targetHz:hz};
}
