import { readFileSync, statSync } from 'node:fs';
import { isWorldInstant } from '../../src/shared/worldTime.ts';
import { WorldError } from './errors.ts';
import type { CardOperation, QueryRequest, QueryResult, WorldCard } from './types.ts';

type Args = QueryRequest['arguments'];
type Dictionary = {
  world: string; system: string; instance: string; revision: string;
  operation: string; parameter: string; label: string; code: string;
};
type Source = Pick<WorldCard,'source'|'cardRevision'>;
const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const short = (x: unknown): x is string => typeof x === 'string' && !!x.trim() && x.length <= 256;
const normalize = (v:string) => v.trim().normalize('NFKC').toLowerCase();
const invalid = (message:string): never => { throw new WorldError('INVALID_ARGUMENT',message); };

function dictionary(): Dictionary[] {
  const path = process.env.AGENTPOD_QUERY_DICTIONARY_FILE?.trim();
  if (!path) return [];
  try {
    const info = statSync(path);
    if (info.isFile() && info.size <= 512_000) {
      const rows = JSON.parse(readFileSync(path,'utf8'));
      if (Array.isArray(rows) && rows.every(row => object(row) &&
        ['world','system','instance','revision','operation','parameter','label','code'].every(k => short(row[k])))) return rows;
    }
  } catch { /* Do not disclose paths or file contents. */ }
  return invalid('查询字典不可用，请管理员检查配置。');
}

// A zero-valued business metric alone does not prove that the query returned no rows.
export function emptyResult(data: QueryResult['data']) {
  const arrays = ['items','rows','records','results'].map(k=>data[k]).filter(Array.isArray);
  if (arrays.some(a=>a.length) || [data.total,data.count].some(x=>typeof x==='number' && x>0)) return false;
  if (arrays.length || data.total === 0 || data.count === 0) return true;
  return Array.isArray(data.gaps) && data.gaps.some(g=>typeof g==='string' && /^no_.+_in_window$/.test(g))
    && Object.entries(data).some(([k,v])=>k.endsWith('_count') && v===0);
}

export type QueryAudit = { mapped: number; corrections: number; empty: boolean; verified: boolean };

// A window extending past the business cutoff cannot establish data absence.
// Do not substitute capturedAt, or move an explicit historical range to find non-empty rows.
function beyondCutoff(args: Args, result: QueryResult) {
  const cutoff = result.timeContext?.businessAsOf;
  if (!isWorldInstant(cutoff)) return false;
  return [args.from, args.to].some(value => isWorldInstant(value) && Date.parse(value) > Date.parse(cutoff));
}

// State belongs to one run. Every read, including a correction, goes through registry validation.
export class QueryResolution {
  private rows?: Dictionary[];
  private emptyKeys = new Set<string>();
  private remaining = 2;

  async execute<T extends QueryResult & {sourceChanged?: boolean}>(
    world:string, card:Source, op:CardOperation, input:Args,
    read:(args:Args)=>Promise<T>, canRetry:()=>boolean
  ) {
    const {system,instance} = card.source;
    const scope = [world,system,instance,card.cardRevision,op.id];
    const aliases = (this.rows ??= dictionary()).filter(d=>d.world===world && d.system===system &&
      d.instance===instance && d.revision===card.cardRevision && d.operation===op.id);
    const args = {...input};
    const confirmed = new Set<string>();
    const audit:QueryAudit = {mapped:0,corrections:0,empty:false,verified:false};
    const fields = (op.parameters ?? []).filter(p=>p.type==='string' && !p.from && Object.hasOwn(args,p.name));
    for (const p of fields) {
      const value = args[p.name];
      if (!short(value)) continue;
      const entries = aliases.filter(d=>d.parameter===p.name);
      const codes = new Set([...(p.enum ?? []).filter(short),...entries.map(d=>d.code)]);
      if (p.enum?.includes(value)) { confirmed.add(p.name); continue; }
      const options = new Set([...codes].filter(c=>normalize(c)===normalize(value)));
      for (const d of entries) if (normalize(d.label)===normalize(value)) options.add(d.code);
      if (options.size>1) invalid('参数 '+p.name+' 对应多个编码，请用户确认，勿猜测或登记缺口。');
      if (options.size===1) {
        args[p.name]=[...options][0];
        confirmed.add(p.name);
        if (args[p.name] !== value) audit.mapped++;
      } else if (p.enum) {
        invalid('参数 '+p.name+' 未匹配枚举，请查卡片核对合法值或询问用户，勿登记缺口。');
      }
    }
    const key = () => JSON.stringify([...scope,Object.keys(args).sort().map(k=>[k,args[k]])]);
    const once = async () => {
      if (this.emptyKeys.has(key())) invalid('相同条件已返回空结果，勿重复查询。请核对参数及窗口，不能自行扩大范围。');
      const res = await read({...args});
      audit.empty = !res.truncated && !res.sourceChanged && emptyResult(res.data);
      if (audit.empty) this.emptyKeys.add(key());
      return res;
    };
    let result = await once();
    // Only an explicit, declared label/code pair for this exact filter can correct an empty read.
    // A bare value buried in a study, note or another operation is never a translation.
    if (audit.empty && !beyondCutoff(args, result) && this.remaining>0 && canRetry() && object(result.data.options)) {
      const changes: [string,string][] = [];
      for (const p of fields) {
        const v = args[p.name];
        if (confirmed.has(p.name) || !short(v) ||
            !op.fields?.some(f=>f.name==='options' || f.name==='options.'+p.name)) continue;
        const options = result.data.options[p.name];
        if (!Array.isArray(options) || options.length>256) continue;
        const matches = new Set<string>();
        for (const item of options) {
          if (object(item) && short(item.label) && short(item.code) && normalize(item.label)===normalize(v))
            matches.add(item.code);
        }
        if (matches.size>1) { changes.length=0; break; }
        if (matches.size===1 && !matches.has(v)) changes.push([p.name,[...matches][0]]);
      }
      if (changes.length===1) {
        const [name,code] = changes[0];
        args[name]=code;
        confirmed.add(name);
        this.remaining--;
        audit.corrections++;
        result = await once();
      }
    }
    const windowMismatch = audit.empty && beyondCutoff(args, result);
    audit.verified = !windowMismatch && Object.keys(args).every(k=>confirmed.has(k));
    return {result,args,audit,windowMismatch};
  }
}
