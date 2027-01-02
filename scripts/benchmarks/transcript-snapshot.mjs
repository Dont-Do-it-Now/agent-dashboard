// Actual parser append/hit timings with disposable synthetic JSONL only.
import { build } from 'esbuild';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
const pairs=Number(process.argv[3]||'20');
if(!Number.isInteger(pairs)||pairs<1||pairs>200)throw Error('pairs must be between 1 and 200');
const previous=resolve(process.argv[2]);
const root=process.cwd();
const temp=mkdtempSync(join(tmpdir(),'dashboard-snapshot-bench-'));
try{
 const bundles=await Promise.all([previous,root].map(async (repo,i)=>{
  const outfile=join(temp,`side-${i}.mjs`);
  await build({stdin:{contents:`
   import {parseTranscript} from ${JSON.stringify(join(repo,'scripts/utils/transcript-parser.ts'))};
   import {writeFileSync,appendFileSync} from 'node:fs';
   const file=process.argv[2];
   const line=i=>JSON.stringify({type:'user',timestamp:new Date(1704067200000+i*1000).toISOString(),message:{content:'synthetic '+i+' '+('x'.repeat(120))}})+'\\n';
   writeFileSync(file,line(0));
   let result=await parseTranscript(file);
   let appendMs=0;
   for(let i=1;i<=80;i++){
    appendFileSync(file,line(i));
    let start=performance.now();result=await parseTranscript(file);appendMs+=performance.now()-start;
    if(result?.turnCount!==i+1)throw Error('append count');
   }
   const start=performance.now();
   for(let i=0;i<200;i++){result=await parseTranscript(file);if(result?.turnCount!==81)throw Error('hit count');}
   console.log(JSON.stringify({appendMs,hitMs:performance.now()-start,summary:[result.turnCount,result.turns.length,result.turns.at(-1)?.prompt]}));
  `,resolveDir:repo},outfile,bundle:true,format:'esm',platform:'node',define:{__VERSION__:'"bench"'},logLevel:'silent'});
  return outfile;
 }));
 const samples=[[],[]];let round=0;
 for(let i=-3;i<pairs;i++){
  for(const side of i%2===0?[0,1]:[1,0]){
   const run=join(temp,'run-'+round++);mkdirSync(run);
   const result=spawnSync(process.execPath,[bundles[side],join(run,'synthetic.jsonl')],{env:{PATH:process.env.PATH,HOME:run},encoding:'utf8',timeout:10000});
   assert.equal(result.status,0,result.stderr);const report=JSON.parse(result.stdout);
   assert.deepEqual(report.summary,[81,50,('synthetic 80 '+'x'.repeat(120)).slice(0,120)+'…']);
   if(i>=0)samples[side].push(report);rmSync(run,{recursive:true,force:true});
  }
 }
 const summary=(values)=>{values.sort((a,b)=>a-b);return [.5,.95,.99].map(p=>values[Math.ceil(p*values.length)-1]);};
 console.log(new Date().toISOString(),pairs,'paired 80 appends + 200 stat-only hits',JSON.stringify(samples.map(x=>({appendMs:summary(x.map(y=>y.appendMs)),hitMs:summary(x.map(y=>y.hitMs))}))));
}finally{rmSync(temp,{recursive:true,force:true});}
