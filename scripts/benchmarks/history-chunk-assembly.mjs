// Compare exact source readers with temporary synthetic history records only.
import { build } from 'esbuild';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

const before=resolve(process.argv[2]);
const pairs=Number(process.argv[3]??100);
if (!Number.isInteger(pairs)||pairs<1||pairs>200)throw Error('pairs must be 1–200');
const workspace=mkdtempSync(join(tmpdir(),'dashboard-chunks-bench-'));
const old=Object.fromEntries(['HOME','USERPROFILE','CLAUDE_CONFIG_DIR'].map(k=>[k,process.env[k]]));
const target='session-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const entry=(id,display)=>JSON.stringify({sessionId:id,display,timestamp:'time'});
const big='한글😀'.repeat(22000);
const giant=JSON.stringify({sessionId:target,display:'[Pasted text #1]',pastedContents:{'1':{content:big}},timestamp:'time'});
const ordinary=Array.from({length:800},(_,i)=>entry('other-'+i,'synthetic prompt '.repeat(12)));
const cases=[
  ['old-match',[entry(target,'Expected'),...ordinary].join('\n'),'Expected'],
  ['recent-match',[...ordinary,entry(target,'Expected')].join('\n'),'Expected'],
  ['escaped-mixed',[entry(target,'Expected'),...ordinary.map((s,i)=>i%5?s:s.replace('other-','\\u006fther-'))].join('\n'),'Expected'],
  ['giant-match',giant,big],
  ['giant-unrelated',[entry(target,'Expected'),entry('other',big)].join('\n'),'Expected'],
  ['tail-cut',[entry(target,'Too old'),entry('other','x'.repeat(300000))].join('\n'),null],
];
const quant=v=>[.5,.95,.99].map(p=>v.slice().sort((a,b)=>a-b)[Math.ceil(p*v.length)-1].toFixed(4));
try{
  process.env.HOME=workspace;process.env.USERPROFILE=workspace;
  assert.equal(resolve(homedir()),resolve(workspace));
  const modules=[];
  for(const [i,root] of [before,resolve('.')].entries()){
    const outfile=join(workspace,'reader-'+i+'.mjs');
    await build({entryPoints:[join(root,'scripts/utils/history-parser.ts')],outfile,bundle:true,
      format:'esm',platform:'node',logLevel:'silent'});
    modules.push(await import(pathToFileURL(outfile).href));
  }
  for(const [name,fixture,text] of cases){
    const expected=text===null?null:{text,timestamp:'time'};
    const dirs=[0,1,2].map(i=>{const d=join(workspace,name+'-'+i);mkdirSync(d);writeFileSync(join(d,'history.jsonl'),fixture);return d;});
    const bytes=[];
    for(const module of modules){
      process.env.CLAUDE_CONFIG_DIR=dirs[2];
      const concat=Buffer.concat;let copied=0;
      Buffer.concat=function(buffers,...args){copied+=buffers.reduce((n,b)=>n+b.length,0);return concat.call(Buffer,buffers,...args);};
      try{assert.deepEqual(await module.getLastUserPrompt(target),expected);}finally{Buffer.concat=concat;}
      bytes.push(copied);
    }
    const wall=[[],[]],cpu=[[],[]];
    for(let i=-10;i<pairs;i++){
      process.env.CLAUDE_CONFIG_DIR=dirs[i&1];
      for(const side of [i&1,1-(i&1)]){
        const start=performance.now(), used=process.cpuUsage();
        const value=await modules[side].getLastUserPrompt(target);
        const elapsed=performance.now()-start,consumed=process.cpuUsage(used);
        assert.deepEqual(value,expected);
        if(i>=0){wall[side].push(elapsed);cpu[side].push((consumed.user+consumed.system)/1000);}
      }
    }
    console.log(name,Buffer.byteLength(fixture),'concat bytes',bytes,'wall P50/P95/P99 ms',wall.map(quant),'CPU',cpu.map(quant));
  }
}finally{
  for(const [k,v] of Object.entries(old)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
  rmSync(workspace,{recursive:true,force:true});
}
