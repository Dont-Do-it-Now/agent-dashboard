// Compare offline dashboard status extraction and retained synthetic metadata.
import { build } from 'esbuild';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

const previous = resolve(process.argv[2] ?? '.');
const pairs = Number(process.argv[3] ?? 100);
if (!Number.isInteger(pairs) || pairs < 1 || pairs > 200) throw Error('pairs must be 1–200');
const workspace = mkdtempSync(join(tmpdir(), 'dashboard-agent-status-bench-'));
const old = Object.fromEntries(['HOME','USERPROFILE','CLAUDE_CONFIG_DIR'].map(k => [k, process.env[k]]));
const quant = values => [.5,.95,.99].map(p => values.slice().sort((a,b)=>a-b)[Math.ceil(p*values.length)-1].toFixed(4));
try {
  process.env.HOME=workspace;
  process.env.USERPROFILE=workspace;
  assert.equal(resolve(homedir()),resolve(workspace));
  process.env.CLAUDE_CONFIG_DIR=join(workspace,'config');
  mkdirSync(process.env.CLAUDE_CONFIG_DIR);
  const modules=[];
  for (const [side,source] of [previous,resolve('.')].entries()) {
    const outfile=join(workspace,'parser-'+side+'.mjs');
    await build({entryPoints:[join(source,'scripts/utils/transcript-parser.ts')],bundle:true,
      platform:'node',format:'esm',define:{__VERSION__:'"0.1.8"'},outfile,logLevel:'silent'});
    modules.push(await import(pathToFileURL(outfile).href));
  }
  const parse=async (side,name,inputs)=>{
    const file=join(workspace,name+'-'+side+'.jsonl');
    writeFileSync(file,JSON.stringify({type:'assistant',message:{content:inputs.map((input,i)=>({
      type:'tool_use',id:String(i),name:i%2?'Task':'Agent',input
    }))}})+'\n');
    return await modules[side].parseTranscript(file);
  };
  for (const [size,repetitions] of [[0,20000],[1,20000],[5,20000],[1000,120]]) {
    const inputs=Array.from({length:size},(_,i)=>({
      subagent_type:i%2?'Explore':'Plan',description:'synthetic '+i,model:i%3?'sonnet':undefined
    }));
    const data=await Promise.all(modules.map((_,side)=>parse(side,'valid-'+size,inputs)));
    const expected=modules[0].extractAgentStatus(data[0]);
    assert.deepEqual(modules[1].extractAgentStatus(data[1]),expected);
    const wall=[[],[]],cpu=[[],[]];
    let checksum=0;
    for(let i=-10;i<pairs;i++) for(const side of [i&1,1-(i&1)]) {
      const start=performance.now(),usage=process.cpuUsage();
      let actual;
      for(let n=0;n<repetitions;n++) {
        actual=modules[side].extractAgentStatus(data[side]);checksum+=actual.active.length;
      }
      const elapsed=performance.now()-start,used=process.cpuUsage(usage);
      assert.deepEqual(actual,expected);
      if(i>=0){wall[side].push(elapsed);cpu[side].push((used.user+used.system)/1000);}
    }
    console.log(size,repetitions,'wall ms',wall.map(quant),'CPU ms',cpu.map(quant),checksum);
  }
  const oversized={nested:'x'.repeat(8192)};
  const malformed=Array.from({length:50},()=>({subagent_type:oversized,description:[oversized],model:oversized}));
  const data=await Promise.all(modules.map((_,side)=>parse(side,'malformed',malformed)));
  const retained=data.map(d=>Buffer.byteLength(JSON.stringify([...d.toolUses.values()].map(t=>t.input))));
  assert.throws(()=>modules[0].extractAgentStatus(data[0]), TypeError);
  assert.deepEqual(modules[1].extractAgentStatus(data[1]).active,malformed.map(()=>({
    name:'Agent',description:undefined,model:undefined
  })));
  console.log('malformed retained input JSON bytes',retained);
} finally {
  for(const [key,value] of Object.entries(old)) {
    if(value===undefined) delete process.env[key];else process.env[key]=value;
  }
  rmSync(workspace,{recursive:true,force:true});
}
