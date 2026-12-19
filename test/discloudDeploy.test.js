import test from 'node:test';
import assert from 'node:assert/strict';
import { APP_ID, deployDiscloud } from '../scripts/deploy-discloud.mjs';

const commit = 'a'.repeat(40);
const version = '0.8.14';
const marker = `KBB_DEPLOY_READY version=${version} commit=${commit}`;
const zip = Buffer.from([80,75,3,4]);
function mock({ identity = APP_ID, starts = ['old','new','new'], logs = [marker,marker], commitStatus = 'ok' } = {}) {
  const calls = [];
  let i = 0, j = 0;
  const fetchImpl = async (url, opts) => {
    assert.equal(url.startsWith(`https://api.discloud.app/v2/app/${APP_ID}`), true);
    assert.equal(opts.headers['api-token'], 'test-only');
    assert.equal(opts.redirect, 'error');
    calls.push({url, opts});
    const result = url.endsWith('/status') ? { apps: {id: APP_ID, container: 'Online', startedAt: starts[Math.min(i++,starts.length-1)]} }
      : url.endsWith('/logs') ? { apps: {id: APP_ID, terminal: {small: logs[Math.min(j++,logs.length-1)]}} }
      : url.endsWith('/commit') ? {status:commitStatus} : {apps:{id:identity}};
    return {ok:true, json:async()=>({status:'ok',...result})};
  };
  return {calls, run: (overrides = {}) => deployDiscloud({token:'test-only', zip, version, commit, fetchImpl, polls:3, wait:async()=>{}, log:()=>{}, ...overrides})};
}
test('missing secret stops before any access', async()=>{
  const m=mock();
  await assert.rejects(m.run({token:''}), /Missing GitHub Actions secret/);
  assert.equal(m.calls.length,0);
});
test('wrong app cannot receive a ZIP', async()=>{
  const m=mock({identity:'different'});
  await assert.rejects(m.run(), /identity mismatch/);
  assert.equal(m.calls.length,1);
});
test('one commit and two matching ready checks verify deployment', async()=>{
  const m=mock();
  assert.deepEqual(await m.run(),{ok:true,version,commit});
  const writes=m.calls.filter(x=>x.opts.method==='PUT');
  assert.equal(writes.length,1);
  assert.equal(writes[0].opts.body.get('kbb-deploy.zip').name,'kbb-deploy.zip');
  assert.equal(m.calls.filter(x=>x.url.endsWith('/logs')).length,2);
});
test('old start cannot count as new runtime', async()=>{
  const m=mock({starts:['old']});
  await assert.rejects(m.run(), /could not be verified/);
  assert.equal(m.calls.filter(x=>x.url.endsWith('/logs')).length,0);
});
test('wrong commit marker cannot be verified', async()=>{
  const m=mock({logs:['KBB_DEPLOY_READY version=0.8.14 commit='+'b'.repeat(40)]});
  await assert.rejects(m.run(), /could not be verified/);
  assert.equal(m.calls.filter(x=>x.opts.method==='PUT').length,1);
});
test('rejected update does not retry or report success', async()=>{
  const m=mock({commitStatus:'error'});
  await assert.rejects(m.run(), /rejected PUT/);
  assert.equal(m.calls.filter(x=>x.opts.method==='PUT').length,1);
});
test('repeated process restarts do not constitute stable readiness',async()=>{
  const m=mock({starts:['old','new1','new2','new3']});
  await assert.rejects(m.run(), /could not be verified/);
});
