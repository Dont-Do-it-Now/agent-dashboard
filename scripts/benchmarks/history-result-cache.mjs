// Actual synthetic local history cache sizing and hit/miss timing.
import { build } from 'esbuild';
import { mkdtempSync,mkdirSync,writeFileSync,rmSync } from 'node:fs';
import { tmpdir,homedir } from 'node:os';
import { join,resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

const previous=resolve(process.argv[2]);
const pairs=Number(process.argv[3]??100);
if(!Number.isInteger(pairs)||pairs<1||pairs>200)throw Error('pairs must be 1–200');
const workspace=mkdtempSync(join(tmpdir(),'dashboard-history-cache-'));
const old=Object.fromEntries(['HOME','USERPROFILE','CLAUDE_CONFIG_DIR'].map(k=>[k,process.env[k]]));
const quant=v=>[.5,.95,.99].map(p=>v.slice().sort((a,b)=>a-b)[Math.ceil(p*v.length)-1].toFixed(4));
try{
  process.env.HOME=workspace;process.env.USERPROFILE=workspace;
  assert.equal(resolve(homedir()),resolve(workspace));
  const modules=[];
  for(const [i,root] of [previous,resolve('.')].entries()){
    const outfile=join(workspace,'reader-'+i+'.mjs');
    await build({entryPoints:[join(root,'scripts/utils/history-parser.ts')],outfile,bundle:true,platform:'node',format:'esm',logLevel:'silent'});
    modules.push(await import(pathToFileURL(outfile).href));
  }
  const fixture=JSON.stringify({sessionId:'active',display:'Expected',timestamp:'time'});
  const dirs=[0,1,2].map(i=>{const d=join(workspace,'fixture-'+i);mkdirSync(d);writeFileSync(join(d,'history.jsonl'),fixture);return d;});
  const highest=[];
  for(const mod of modules){
    process.env.CLAUDE_CONFIG_DIR=dirs[2];
    const set=Map.prototype.set;
    let largest=0;
    Map.prototype.set=function(key,value){
      const result=set.call(this,key,value);
      if(typeof key==='string'&&key.startsWith('bound-miss-'))largest=Math.max(largest,this.size);
      return result;
    };
    try{
      for(let i=0;i<1000;i++)assert.equal(await mod.getLastUserPrompt('bound-miss-'+i),null);
    }finally{Map.prototype.set=set;}
    highest.push(largest);
  }
  assert.deepEqual(highest,[1000,128]);
  console.log('queried 1000 distinct missing IDs; maximum result-map entries',highest);
  for(const [name,repetitions] of [['hot-hit',200],['cold-hit',1],['cold-miss',1]]){
    const wall=[[],[]],cpu=[[],[]];
    for(let i=-10;i<pairs;i++){
      process.env.CLAUDE_CONFIG_DIR=dirs[i&1];
      if(name==='hot-hit')for(const mod of modules)assert.deepEqual(await mod.getLastUserPrompt('active'),{text:'Expected',timestamp:'time'});
      const expected=name==='cold-miss'?null:{text:'Expected',timestamp:'time'};
      for(const side of [i&1,1-(i&1)]){
        const start=performance.now(),used=process.cpuUsage();
        let actual;
        for(let n=0;n<repetitions;n++)actual=await modules[side].getLastUserPrompt(name==='cold-miss'?'absent':'active');
        const elapsed=performance.now()-start,consumed=process.cpuUsage(used);
        assert.deepEqual(actual,expected);
        if(i>=0){wall[side].push(elapsed);cpu[side].push((consumed.user+consumed.system)/1000);}
      }
    }
    console.log(name,repetitions,'wall P50/P95/P99 ms',wall.map(quant),'CPU',cpu.map(quant));
  }
}finally{
 for(const [k,v] of Object.entries(old)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
 rmSync(workspace,{recursive:true,force:true});
}
