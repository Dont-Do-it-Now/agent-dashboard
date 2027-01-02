/** Synthetic local transcript I/O races; no live session access. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdir, writeFile, appendFile, rename, rm, utimes } from 'fs/promises';
import type { FileHandle } from 'fs/promises';
import os from 'os';
import path from 'path';

const io = vi.hoisted(() => ({
  before: null as null | ((file: unknown) => Promise<void>),
  after: null as null | ((file: unknown, handle: FileHandle) => Promise<void>),
  opens: 0,
  paths: [] as unknown[],
}));
vi.mock('fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('fs/promises')>();
  return {...actual, open: async (...args: Parameters<typeof actual.open>) => {
    io.opens++;
    io.paths.push(args[0]);
    await io.before?.(args[0]);
    const handle = await actual.open(...args);
    await io.after?.(args[0], handle);
    return handle;
  }};
});
const DIR = path.join(os.tmpdir(),'agent-dashboard-transcript-snapshot-test');
const FILE = path.join(DIR,'synthetic.jsonl');
const record = (prompt: string, second: number) => JSON.stringify({type:'user',timestamp:new Date(Date.UTC(2026,0,1,0,0,second)).toISOString(),message:{content:prompt}})+'\n';
const parse = async () => (await import('../utils/transcript-parser.js')).parseTranscript(FILE);
describe('local transcript snapshot consistency', () => {
  beforeEach(async () => {
    vi.resetModules(); io.before=null; io.after=null; io.opens=0;io.paths=[];
    await mkdir(DIR,{recursive:true});vi.spyOn(os,'homedir').mockReturnValue(DIR);
  });
  afterEach(async () => {
    io.before=null;io.after=null;vi.restoreAllMocks();await rm(DIR,{recursive:true,force:true});
  });
  it('refuses a replaced descriptor even with matching head before mutating the old cached state', async () => {
    const head=record('x'.repeat(2000),0);
    await writeFile(FILE,head+record('old',1));
    expect((await parse())?.turnCount).toBe(2);
    await appendFile(FILE,record('new suffix',2));
    await writeFile(FILE+'.new',head+record('replacement',1)+record('new suffix',2));
    io.before=async file=>{
      if(file!==FILE)return;
      io.before=null;
      await rename(FILE+'.new',FILE);
    };
    expect(await parse()).toBeNull();
    const next=(await parse())!;
    expect(next.turnCount).toBe(3);
    expect(next.turns.slice(-2).map(t=>t.prompt)).toEqual(['replacement','new suffix']);
  });
  it('refuses equal-size in-place edits after open before publishing a result', async () => {
    await writeFile(FILE,record('old',1));
    io.after=async file=>{
      if(file!==FILE)return;
      io.after=null;
      await writeFile(FILE,record('new',1));
      await utimes(FILE,new Date(),new Date(Date.now()+2000));
    };
    expect(await parse()).toBeNull();
    expect((await parse())?.turns.map(t=>t.prompt)).toEqual(['new']);
  });
  it('refuses a path replacement after descriptor open instead of publishing old rows under a new path', async () => {
    await writeFile(FILE,record('old',1));
    await writeFile(FILE+'.new',record('new',1));
    io.after=async file=>{
      if(file!==FILE)return;
      io.after=null;
      await rename(FILE+'.new',FILE);
    };
    expect(await parse()).toBeNull();
    expect((await parse())?.turns.map(t=>t.prompt)).toEqual(['new']);
  });
  it('does not publish a complete prefix from an unexpectedly short EOF', async () => {
    const first=record('first',1);
    await writeFile(FILE,first+record('second',2));
    io.after=async (file,fd)=>{
      if(file!==FILE)return;
      io.after=null;
      const read=fd.read.bind(fd) as (...args:any[])=>Promise<any>;
      let calls=0;
      (fd as any).read=(buffer:Buffer,offset:number,length:number,position:number)=>
        calls++===0?read(buffer,offset,Math.min(length,Buffer.byteLength(first)),position):Promise.resolve({bytesRead:0,buffer});
    };
    expect(await parse()).toBeNull();
    expect((await parse())?.turns.map(t=>t.prompt)).toEqual(['first','second']);
  });
  it('reads short successful chunks up to the exact observed budget', async () => {
    await writeFile(FILE,record('first',1)+record('second',2));
    io.after=async (file,fd)=>{
      if(file!==FILE)return;
      const read=fd.read.bind(fd) as (...args:any[])=>Promise<any>;
      (fd as any).read=(buffer:Buffer,offset:number,length:number,position:number)=>read(buffer,offset,Math.min(length,7),position);
    };
    expect((await parse())?.turns.map(t=>t.prompt)).toEqual(['first','second']);
    expect(io.paths.filter(file=>file===FILE)).toHaveLength(1);
  });
  it('rejects equal-size edits within an already-grown descriptor', async () => {
    await writeFile(FILE,record('old',1));
    io.after=async (file,fd)=>{
      if(file!==FILE)return;
      io.after=null;
      await appendFile(FILE,record('second',2));
      const read=fd.read.bind(fd) as (...args:any[])=>Promise<any>;
      let changed=false;
      (fd as any).read=async (...args:any[])=>{
        const result=await read(...args);
        if(!changed){
          changed=true;
          await writeFile(FILE,record('new',1)+record('second',2));
          await utimes(FILE,new Date(),new Date(Date.now()+2000));
        }
        return result;
      };
    };
    expect(await parse()).toBeNull();
    expect((await parse())?.turns.map(t=>t.prompt)).toEqual(['new','second']);
  });
  it('preserves append-only growth after open and unchanged stat-only cache hits', async () => {
    await writeFile(FILE,record('first',1));
    io.after=async file=>{
      if(file!==FILE)return;
      io.after=null;await appendFile(FILE,record('second',2));
    };
    expect((await parse())?.turns.map(t=>t.prompt)).toEqual(['first']);
    expect((await parse())?.turns.map(t=>t.prompt)).toEqual(['first','second']);
    const opens=io.opens;
    expect((await parse())?.turnCount).toBe(2);
    expect(io.opens).toBe(opens);
  });
});
