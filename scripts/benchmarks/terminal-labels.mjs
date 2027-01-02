// Exact local terminal-label and todo-pane comparison; no transcripts or providers.
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

const previous = resolve(process.argv[2] ?? '.');
const pairs = Number(process.argv[3] ?? 100);
if (!Number.isInteger(pairs) || pairs < 1 || pairs > 200) throw Error('pairs must be 1–200');
const workspace = mkdtempSync(join(tmpdir(), 'dashboard-label-bench-'));
const originalHome = process.env.HOME, originalProfile = process.env.USERPROFILE;
const quantiles = values => [0.5,0.95,0.99].map(p => values.slice().sort((a,b)=>a-b)[Math.ceil(p*values.length)-1].toFixed(4));
try {
  process.env.HOME = workspace;
  process.env.USERPROFILE = workspace;
  assert.equal(resolve(homedir()), resolve(workspace));
  const modules = [];
  for (const [index, source] of [previous,resolve('.')].entries()){
    const outfile=join(workspace,'views-'+index+'.mjs');
    await build({stdin:{contents:`export {terminalLabel} from "./scripts/utils/formatters.ts";
      export {renderTodos} from "./scripts/views/todos.ts";`,resolveDir:source,loader:'ts'},
      bundle:true,platform:'node',format:'esm',define:{__VERSION__:'"0.1.8"'},outfile,logLevel:'silent'});
    modules.push(await import(pathToFileURL(outfile).href));
  }
  const ordinary=Array.from({length:10000},(_,i)=>'일반 synthetic label '+i);
  const mixed=ordinary.map((s,i)=>i%3===0?'\x1b[2J'+s+'\x07\n tail':s);
  const fixture=size=>({transcript:{tasks:new Map(Array.from({length:size},(_,i)=>[
    String(i),{subject:'synthetic 한글 '+i,status:i%5===0?'pending':'completed'}
  ]))},theme:{bold:'',dim:'',secondary:'',accent:''},t:{todos:'Todos',emptyTodos:'No todos'}});
  const cases=[
    ['ordinary 10k labels',m=>ordinary.map(m.terminalLabel),1],
    ['mixed 10k labels',m=>mixed.map(m.terminalLabel),1],
    ['20-row valid pane',m=>m.renderTodos(fixture20),500],
    ['1000-row valid pane',m=>m.renderTodos(fixture1000),30],
  ];
  const fixture20=fixture(20),fixture1000=fixture(1000);
  for(const [name,fn,repetitions] of cases){
    const expected=fn(modules[0]);assert.deepEqual(fn(modules[1]),expected);
    const wall=[[],[]],cpu=[[],[]];let checksum=0;
    for(let i=-10;i<pairs;i++)for(const side of [i&1,1-(i&1)]){
      const cpuStart=process.cpuUsage(),start=performance.now();let actual;
      for(let n=0;n<repetitions;n++){actual=fn(modules[side]);checksum+=actual.length;}
      const elapsed=performance.now()-start,used=process.cpuUsage(cpuStart);
      assert.deepEqual(actual,expected);
      if(i>=0){wall[side].push(elapsed);cpu[side].push((used.user+used.system)/1000);}
    }
    console.log(name,repetitions,'wall P50/P95/P99 ms',wall.map(quantiles),'CPU ms',cpu.map(quantiles),checksum);
  }
} finally {
  if(originalHome===undefined)delete process.env.HOME;else process.env.HOME=originalHome;
  if(originalProfile===undefined)delete process.env.USERPROFILE;else process.env.USERPROFILE=originalProfile;
  rmSync(workspace,{recursive:true,force:true});
}
