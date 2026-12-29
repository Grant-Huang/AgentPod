import { readFileSync } from 'node:fs';
import { score, assessTrace } from './score.ts';
const args=process.argv.slice(2);
const traces=args[0]==='--traces';
if(traces) args.shift();
const [input,labels,count,...reports]=args;
if(!reports.length) throw Error('用法：npm run eval:semantic -- 原文 标注.json 预期批数 报告.html ...');
const read=(file:string)=>readFileSync(file,'utf8').replace(/\r\n/g,'\n');
const source=read(input), rules=JSON.parse(read(labels));
const results=reports.map(file=>{
  const result=score(source,read(file),rules,Number(count));
  const trace=traces ? assessTrace(JSON.parse(read(file.replace(/\.html$/i,'.json'))),Number(count)) : undefined;
  return {file,...result,trace,pass:result.pass && (!trace || (trace.complete && trace.reconciled))};
});
console.log(JSON.stringify(results,null,2));
if(results.some(r=>!r.pass)) process.exitCode=1;
