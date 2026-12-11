import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const path=process.argv[2];
assert.ok(path,"Pass the benchmark Docker-stats JSONL path.");
type Tick={host:{FreePhysicalMemory:number};containers:{Name:string;CPUPerc:string;MemUsage:string}[]};
const samples=(await readFile(path,"utf8")).split(/\r?\n/).filter(s=>s.trim()).map(s=>JSON.parse(s.trim()) as Tick);
assert.ok(samples.length,"Expected at least one Docker stats sample.");
const services=new Map<string,{memory:number[];cpu:number[];}>();
function memoryMiB(value:string){
  const parsed=/^([\d.]+)\s*(B|KiB|MiB|GiB|TiB)\s*\//.exec(value);
  if(!parsed) throw Error("Unrecognized Docker memory units");
  const unit=["B","KiB","MiB","GiB","TiB"].indexOf(parsed[2]);
  return Number(parsed[1])*1024**(unit-2);
}
for(const sample of samples){
  for(const container of sample.containers){
    const name=container.Name.includes("-smoke-run-")?"benchmark-client":container.Name.replace(/^virallens-g3-[a-f0-9]{12}-/,"").replace(/-\d+$/,"");
    const current=services.get(name)??{memory:[],cpu:[]};
    current.memory.push(memoryMiB(container.MemUsage));
    current.cpu.push(Number(container.CPUPerc.replace("%","")));
    services.set(name,current);
  }
}
function percentile(data:number[],value:number){
  return data.toSorted((a,b)=>a-b)[Math.ceil(data.length*value)-1];
}
const round=(value:number)=>Number(value.toFixed(2));
console.log(JSON.stringify({samples:samples.length,hostMinFreeMiB:round(Math.min(...samples.map(s=>s.host.FreePhysicalMemory))/1024),
  services:Object.fromEntries([...services].map(([name,{memory,cpu}])=>[name,
    {samples:cpu.length,cpuP50:percentile(cpu,.5),cpuP95:percentile(cpu,.95),peakMiB:round(Math.max(...memory))}]))},null,2));
