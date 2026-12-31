import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { defaultPolicy, parsePolicy } from '@control-tower/shared/safe-room/policy.ts';
import { compareFeedback, evaluateFeedback } from './feedback.ts';

const suite = JSON.parse(readFileSync(new URL('./feedback.json', import.meta.url), 'utf8'));
const result = evaluateFeedback(suite);
const row = (id: string) => result.rows.find(r => r.id === id)!;

test('REQ-0036: identical inputs, identical results and no future data in earlier ranks', () => {
  assert.deepEqual(evaluateFeedback(suite), result);
  const first = suite[0];
  assert.deepEqual(evaluateFeedback([{ source: first.source, steps: first.steps.slice(0, 1) }]).rows[0], result.rows[0]);
  assert.deepEqual(row('refund-before').fixed, row('refund-before').adjusted);
  assert.deepEqual(result.gained, ['refund-after']);
  assert.deepEqual(result.lost, []);
  assert.equal(result.fixed.hits, 4);
  assert.equal(result.adjusted.hits, 5);
  for (const mode of ['fixed','adjusted'] as const) {
    assert.ok(!row('refund-after')[mode].top.some(t => t.path === 'tc.md'));
    assert.ok(!row('reject-loss')[mode].top.some(t => t.path === 'old.md'));
  }
});

test('REQ-0036: prevent cross-signal transfer, undo, duplicate votes and confusion rows', () => {
  assert.equal(row('path-reuse').adjusted.top.find(t => t.path === 'b.md')?.adjustment, 0);
  assert.deepEqual(row('reject-undo').adjusted, row('reject-before').adjusted);
  assert.equal(row('single').adjusted.predicted, 'other');
  assert.equal(row('duplicate').adjusted.predicted, 'other');
  assert.equal(result.adjusted.confusion[result.categories.indexOf('product')]![result.categories.indexOf('quality')], 0);
  assert.equal(result.fixed.errors, 3);
  assert.equal(result.adjusted.errors, 2);
});

test('REQ-0036: mask direct labels, separate empty and unknown, score first relevant rank', () => {
  const data = evaluateFeedback([{ source: 's.md', steps: [
    { id:'A', put:{ 's.md':'#환불\n<!-- safe-room-category: product -->', 'a.md':'#환불', 'b.md':'#환불' },
      relevant:['b.md'], category:'product' },
    { id:'B', relevant:[] }, { id:'C', relevant:null }
  ] }]);
  assert.equal(data.rows[0]!.fixed.predicted, 'other');
  assert.equal(data.fixed.mrrAt5, 0.5);
  assert.equal(data.scored, 1);
  assert.equal(data.noAnswer, 1);
  assert.equal(data.unjudged, 1);
  assert.equal(data.fixed.falseOffers, 1);
  assert.equal(evaluateFeedback([suite[3]]).fixed.hitAt5, null);
});

test('REQ-0036: reject missing or excluded targets and ambiguous identifiers', () => {
  const put = { 's.md':'#환불', 'a.md':'#환불' };
  const run = (step: object) => evaluateFeedback([{source:'s.md', steps:[{id:'A',put,...step}]}]);
  assert.throws(() => run({relevant:['future.md']}));
  assert.throws(() => run({reject:'a.md', relevant:['a.md']}));
  assert.throws(() => run({approve:{target:'a.md', from:'absent', to:'#환불'}}));
  assert.throws(() => run({approve:{target:'a.md', from:'#환불', to:'#환불'}, relevant:['a.md']}));
  assert.throws(() => evaluateFeedback([suite[0], suite[0]]));
});

test('REQ-0037: replay only the selected signal and stop on replacement', () => {
  const {rows} = evaluateFeedback([{source: 's.md', steps: [
    { id:'start', put:{'s.md':'FR-102 #환불', 'a.md':'과거 FR-102 #환불','b.md':'#환불','c.md':'FR-102'} },
    { id:'choose', reject:'a.md', penalize:'#환불' },
    { id:'replace', put:{'a.md':'새 사례 FR-102 #환불'} },
    { id:'undo', undo:'a.md', put:{'a.md':'과거 FR-102 #환불'} }
  ]}]);
  assert.deepEqual(rows[1].adjusted.top.map(t => [t.path,t.adjustment]), [['c.md',0],['b.md',-1]]);
  assert.deepEqual(rows[2].adjusted, rows[2].fixed);
  assert.deepEqual(rows[3].adjusted, rows[0].adjusted);
});

test('REQ-0038: policy validation rejects invalid and incomplete inputs by field', () => {
  assert.ok(Object.isFrozen(defaultPolicy));
  for (const [field,value] of Object.entries({version:2,name:'',limit:0,tag:1.1,identifier:101,
    minExamples:1,majorityPercent:100,perPeer:0,maxAdjustment:-1,reference:null,typo:1})) {
    assert.throws(() => parsePolicy({...defaultPolicy,[field]:value}), (error: unknown) => error instanceof Error && error.message.includes(field));
  }
  assert.throws(() => parsePolicy({version:1,name:'test'}), /identifier/);
});

test('REQ-0038: independent votes only, conflicting copies abstain and manual labels survive', () => {
  const sample = (name: string, label: string) => name + ' #환불\n<!-- safe-room-category: ' + label + ' -->';
  const data = evaluateFeedback([{source:'draft.md',steps:[
    {id:'one',put:{'draft.md':'#환불','1.md':sample('가','quality'),'2.md':sample('나','quality')}},
    {id:'copy',put:{'3.md':sample('가','quality').replace(/\n/g,'\r\n')}},
    {id:'conflict',put:{'3.md':sample('가','product')}},
    {id:'manual',put:{'draft.md':sample('가','both')}}
  ]}]);
  assert.deepEqual(data.rows.map(r=>r.adjusted.predicted),['quality','quality','other','both']);
});

test('REQ-0038: one approved peer contributes once across signals and duplicate bodies', () => {
  const q = 'FR-102 #환불';
  const data = [{source:'s.md',steps:[
    {id:'first',put:{'s.md':q,'a.md':q,'b.md':q,'c.md':'시험 '+q},approve:{target:'a.md',from:q,to:q}},
    {id:'copy',approve:{target:'b.md',from:q,to:q}}
  ]}];
  const wider = parsePolicy({...defaultPolicy,name:'wide',perPeer:2,maxAdjustment:4});
  const r = compareFeedback(data,defaultPolicy,wider);
  assert.equal(r.before.rows[1].adjusted.top[0].adjustment,1);
  assert.equal(r.after.rows[1].adjusted.top[0].adjustment,2);
});

test('REQ-0038: display limit cannot change evaluation cutoff and replay is reversible', () => {
  const data = [{source:'s.md',steps:[{id:'rank',put:{'s.md':'#환불','a.md':'#환불','b.md':'#환불'},relevant:['b.md']}]}];
  const short = parsePolicy({...defaultPolicy,name:'short',limit:1});
  const r = compareFeedback(data,defaultPolicy,short);
  assert.equal(r.before.adjusted.visibleHits,1);
  assert.equal(r.after.adjusted.visibleHits,0);
  assert.equal(r.after.adjusted.mrrAt5,0.5);
  assert.equal(r.after.scored,r.before.scored);
  const strict = parsePolicy(JSON.parse(readFileSync(new URL('./policy.example.json',import.meta.url),'utf8')));
  const diff = compareFeedback(suite,defaultPolicy,strict);
  assert.deepEqual(diff.worse,['refund-after']);
  assert.deepEqual(diff.newErrors,['correction']);
  assert.deepEqual(compareFeedback(suite,strict,defaultPolicy).after,result);
});
