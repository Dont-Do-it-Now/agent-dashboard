// Paired exact-output comparison of the actual local file-history view.
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

const prior=resolve(process.argv[2]);
const pairs=Number(process.argv[3]??100);
if(!Number.isInteger(pairs)||pairs<1||pairs>200)throw Error('pairs must be 1–200');
const workspace=mkdtempSync(join(tmpdir(),'dashboard-files-bench-'));
const oldHome=process.env.HOME,oldProfile=process.env.USERPROFILE;
const quant=values=>[.5,.95,.99].map(p=>values.slice().sort((a,b)=>a-b)[Math.ceil(p*values.length)-1].toFixed(4));
try {
  process.env.HOME=workspace;process.env.USERPROFILE=workspace;
  assert.equal(resolve(homedir()),resolve(workspace));
  const modules=[];
  for(const [side,source] of [prior,resolve('.')].entries()){
    const outfile=join(workspace,'views-'+side+'.mjs');
    await build({entryPoints:[join(source,'scripts/views/files.ts')],bundle:true,platform:'node',format:'esm',
      define:{__VERSION__:'"0.1.8"'},outfile,logLevel:'silent'});
    modules.push(await import(pathToFileURL(outfile).href));
  }
  const fixture=(size,mode,merged=false)=>{
    const folder=join(workspace,'synthetic');
    const main=new Map(Array.from({length:size},(_,i)=>[join(folder,'file-'+i),{
      edits:mode==='reverse'?i+1:mode==='ordered'?size-i:mode==='ties'?1:(i*67)%101+1,
      lastAt:mode==='ties'?0:(i*73)%97
    }]));
    const agent=new Map(Array.from({length:Math.floor(size/2)},(_,i)=>[join(folder,'file-'+(i+Math.floor(size*.75))),{
      edits:(i*13)%71+1,lastAt:(i*17)%97
    }]));
    return [{transcript:{touchedFiles:main},ctx:{stdin:{workspace:{project_dir:folder}}},t:{files:'Files',emptyFiles:'No files',main:'main',agentsSuffix:'agents'},
      theme:{bold:'',secondary:'',accent:'',folder:''}},merged?[{touchedFiles:agent}]:[]];
  };
  const copyCounts=[];
  for(const module of modules){
    const args=fixture(5000,'random');
    const set=Map.prototype.set;
    let copied=0;
    Map.prototype.set=function(key,value){
      if(value && typeof value==='object' && 'mainEdits' in value)copied++;
      return set.call(this,key,value);
    };
    try { module.renderFiles(...args); } finally { Map.prototype.set=set; }
    copyCounts.push(copied);
  }
  assert.deepEqual(copyCounts,[5000,0]);
  console.log('main-only duplicate map entries',copyCounts);
  for(const [size,mode,merged,repetitions] of [
    [20,'random',false,100],[1000,'random',false,10],
    [20000,'random',true,1],[20000,'ordered',false,1],
    [20000,'reverse',false,1],[20000,'ties',false,1]
  ]){
    const args=fixture(size,mode,merged);
    const expected=modules[0].renderFiles(...args);
    assert.deepEqual(modules[1].renderFiles(...args),expected);
    const wall=[[],[]],cpu=[[],[]];
    let checksum=0;
    for(let i=-10;i<pairs;i++)for(const side of [i&1,1-(i&1)]){
      const start=performance.now(),used=process.cpuUsage();
      let actual;
      for(let n=0;n<repetitions;n++){actual=modules[side].renderFiles(...args);checksum+=actual.length;}
      const elapsed=performance.now()-start,consumed=process.cpuUsage(used);
      assert.deepEqual(actual,expected);
      if(i>=0){wall[side].push(elapsed);cpu[side].push((consumed.user+consumed.system)/1000);}
    }
    console.log(size,mode,merged,repetitions,'wall P50/P95/P99 ms',wall.map(quant),'CPU',cpu.map(quant),checksum);
  }
} finally {
  if(oldHome===undefined)delete process.env.HOME;else process.env.HOME=oldHome;
  if(oldProfile===undefined)delete process.env.USERPROFILE;else process.env.USERPROFILE=oldProfile;
  rmSync(workspace,{recursive:true,force:true});
}
