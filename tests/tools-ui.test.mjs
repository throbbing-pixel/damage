import test from 'node:test';
import assert from 'node:assert/strict';
import {renderToolCatalog} from '../public/tools-ui.mjs';
const tool={id:'pitch',name:'Pitch analysis',version:'1',implementation:'evaluators/pitch/analyze.py',requirements:['Python 3','NumPy','FFmpeg'],setup:{ready:true,python:'.venv-pitch/bin/python',numpy:'2.0'}};
test('tool catalog distinguishes installation readiness from project configuration',()=>{
  const empty=renderToolCatalog([tool],[],false);assert.match(empty,/>Ready</);assert.match(empty,/data-configure-tool="pitch" disabled/);assert.match(empty,/Select a project/);
  const configured=renderToolCatalog([tool],[{name:'Note',failOverallOnFail:true,evaluator:{id:'pitch',automatic:true,targetNote:'{note}',start:.5,end:3.1,toleranceCents:50,minimumMatchPercent:80}}],true);
  assert.match(configured,/Note/);assert.match(configured,/Automatic/);assert.match(configured,/Target \{note\}/);assert.match(configured,/Fails review/);assert.match(configured,/evaluators\/pitch\/analyze.py/);
});
test('missing dependencies and tool text render safely without removing configuration access',()=>{
  const html=renderToolCatalog([{...tool,name:'<script>bad</script>',setup:{ready:false,error:'Missing <NumPy>'}}],[],true);
  assert.match(html,/Setup needed/);assert.match(html,/Missing &lt;NumPy&gt;/);assert.doesNotMatch(html,/<script>/);assert.doesNotMatch(html,/data-configure-tool="pitch" disabled/);
  assert.match(renderToolCatalog([]),/No tools are available/);
});
