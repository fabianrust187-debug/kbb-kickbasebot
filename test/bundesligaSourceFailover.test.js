import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fetchOpenLigaDbGoals } from '../src/utils/openLigaDbFallback.js';

const source = readFileSync(new URL('../src/utils/bundesligaLiveFeedSchedulerV5.js', import.meta.url), 'utf8')
  .replace(/^\s*import\s*\{[\s\S]*?\}\s*from\s*["'][^"']+["'];/gm, '')
  .replace(/^\s*import\s+[^\n]+from\s*["'][^"']+["'];/gm, '')
  .replace(/\bexport\s+(?=(async\s+)?function|const|let|class)/g, '');

function createFetch(mock) {
  return new Function('process','fetch','URL','AbortController','setTimeout','clearTimeout','Date',
    source + '\nreturn {fetchEspnJson,scoreboardUrl,summaryUrl};'
  )({env:{}},mock,URL,AbortController,setTimeout,clearTimeout,Date);
}
test('ESPN web endpoint works without contacting blocked original endpoint', async () => {
  const calls=[];
  const f=createFetch(async url=>{
    calls.push(url);
    return {ok:true,json:async()=>({events:[{id:'one'}]})};
  });
  assert.equal((await f.fetchEspnJson(f.scoreboardUrl())).events.length,1);
  assert.match(calls[0],/^https:\/\/site\.web\.api\.espn\.com\//);
  assert.equal(calls.length,1);
});
test('ESPN 403 triggers alternate public endpoint and a bounded cooldown', async () => {
  const calls=[];
  const f=createFetch(async url=>{
    calls.push(url);
    if(url.includes('site.web.api.espn.com')) return {ok:false,status:403};
    return {ok:true,json:async()=>({events:[{id:'one'}]})};
  });
  await f.fetchEspnJson(f.scoreboardUrl());
  await f.fetchEspnJson(f.scoreboardUrl());
  assert.equal(calls.filter(x=>x.includes('site.web.api.espn.com')).length,1);
  assert.equal(calls.filter(x=>x.includes('site.api.espn.com')).length,2);
});
test('both ESPN endpoints down does not fabricate a scoreboard',async()=>{
  const f=createFetch(async()=>({ok:false,status:403}));
  await assert.rejects(f.fetchEspnJson(f.scoreboardUrl()),/HTTP 403/);
});
test('OpenLigaDB uses compact current matchday, preserves real scorer and never invents assist',async()=>{
  const calls=[];
  const output=await fetchOpenLigaDbGoals('20261219',async url=>{
    calls.push(url);
    if(url.endsWith('/bl1')) return [{
      matchID:1,matchDateTimeUTC:'2026-12-19T14:30:00Z',
      team1:{teamName:'FC Augsburg'},team2:{teamName:'SC Paderborn'},
      goals:[{goalID:2,scoreTeam1:1,scoreTeam2:0,matchMinute:30,goalGetterName:'Testspieler'}]
    }];
    throw Error('HTTP 503');
  });
  assert.equal(calls.length,1);
  assert.equal(output.length,1);
  assert.equal(output[0].action.assist,null);
});
test('stale current matchday falls back to the full season rather than silently dropping matches',async()=>{
  const calls=[];
  const output=await fetchOpenLigaDbGoals('20270109',async url=>{
    calls.push(url);
    if(url.endsWith('/bl1')) return [{matchDateTimeUTC:'2026-12-19T14:30:00Z'}];
    return [{
      matchID:2,matchDateTimeUTC:'2027-01-09T14:30:00Z',
      team1:{teamName:'FC Augsburg'},team2:{teamName:'SC Paderborn'},
      goals:[{goalID:3,scoreTeam1:1,scoreTeam2:0,matchMinute:15,goalGetterName:'Testspieler'}]
    }];
  });
  assert.equal(calls.length,2);
  assert.equal(output.length,1);
});
