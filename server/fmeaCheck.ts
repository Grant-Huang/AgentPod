/**
 * FMEA 现场证据核对的服务端：解析 Excel、按契约读取现场证据、给出模拟样例。
 * 上传的文件只在本次请求的内存里处理，不落盘，不进入会话，也不发给模型。
 */
import ExcelJS from 'exceljs';
import express from 'express';
import multer from 'multer';
import {
  checkFmea,
  FMEA_BASIS_LABEL,
  FMEA_KIND_LABEL,
  type ControlPlanRow,
  type FieldEvent,
  type FieldEvidence,
  type FmeaBand,
  type FmeaCheckReport,
  type FmeaFieldKind,
  type FmeaRow,
  type FmeaWorkbook,
} from '../src/shared/fmeaEvidence.ts';
import { extractCellPrimitive } from './excelToSql.ts';
import { loadAnalysisFacts } from './analysisCatalog.ts';
import { getWorldRegistry } from './world/config.ts';
import { WorldError } from './world/errors.ts';
import { ReferenceLedger } from './world/queryGuard.ts';

/** 一个 FMEA 文件的条目上限，防止误传大表拖慢服务 */
const MAX_ROWS = 2000;
/** 来源单次读取设备数据的最长窗口（分钟），即七天 */
const MAX_WINDOW_MINUTES = 10_080;
const QUALITY_CONTRACT = 'quality_yield@2';
const EQUIPMENT_CONTRACT = 'equipment_overview@2';
/** 写在样例每张表的 A1，读回时据此提示 */
const SAMPLE_MARK = '模拟数据';
export const SAMPLE_FILE_NAME = 'FMEA样例_模拟数据.xlsx';

type SheetRow = Record<string, string>;

/** 列名写法不统一，每个字段认几种常见写法 */
const FMEA_COLUMNS = {
  id: ['编号', 'FMEA编号', '序号'],
  process: ['工序', '过程步骤'],
  mode: ['失效模式'],
  effect: ['失效后果', '失效影响'],
  cause: ['失效原因', '失效起因'],
  severity: ['S', '严重度', '严重度S'],
  occurrence: ['O', '频度', '频度O', '发生度'],
  detection: ['D', '探测度', '探测度D'],
  kind: ['现场类型'],
  code: ['现场代码'],
  scope: ['适用范围'],
};
const BAND_COLUMNS = { grade: ['O', '频度', '等级'], kind: ['口径'], upper: ['频率上限', '上限'] };
const CONTROL_COLUMNS = { fmeaId: ['FMEA编号', '编号'], method: ['控制方法'], frequency: ['频次', '抽样频次'], reaction: ['反应计划'] };

/** 忽略空格、括号和大小写，“频度（O）”与“频度O”视为同一列 */
const normalize = (text: string) => text.replace(/[\s()（）]/g, '').toUpperCase();

/** 在前 15 行里找同时含有全部必需列的表头，之后逐行读成对象 */
function readSheet(sheet: ExcelJS.Worksheet, columns: Record<string, string[]>, required: string[]): SheetRow[] | null {
  const cells = (row: ExcelJS.Row) => Array.from({ length: row.cellCount }, (_, i) => {
    const value = extractCellPrimitive(row.getCell(i + 1).value);
    return value instanceof Date ? value.toISOString().slice(0, 10) : String(value ?? '');
  });
  for (let n = 1; n <= Math.min(15, sheet.rowCount); n++) {
    const header = cells(sheet.getRow(n)).map(normalize);
    const index = Object.fromEntries(Object.entries(columns).map(([key, names]) =>
      [key, header.findIndex((cell) => names.some((name) => normalize(name) === cell))]));
    if (required.some((key) => index[key] < 0)) continue;
    const rows: SheetRow[] = [];
    for (let r = n + 1; r <= sheet.rowCount; r++) {
      const values = cells(sheet.getRow(r));
      if (values.every((value) => !value)) continue;
      if (rows.length >= MAX_ROWS) throw new WorldError('INVALID_ARGUMENT', `「${sheet.name}」超过 ${MAX_ROWS} 行，请拆分后再核对`);
      rows.push(Object.fromEntries(Object.entries(index).map(([key, i]) => [key, i < 0 ? '' : values[i] ?? ''])));
    }
    return rows;
  }
  return null;
}

/** 1 到 10 的整数才算有效评分，其余按没填处理 */
function readGrade(text: string): number | null {
  const value = Number(text);
  return text && Number.isInteger(value) && value >= 1 && value <= 10 ? value : null;
}

function readKind(text: string, labels: Record<FmeaFieldKind, string>): FmeaFieldKind | null {
  return (Object.keys(labels) as FmeaFieldKind[]).find((kind) => normalize(labels[kind]) === normalize(text)) ?? null;
}

function readBands(raw: SheetRow[]): FmeaBand[] {
  const bands = raw.map((row, i): FmeaBand => {
    const grade = readGrade(row.grade);
    const kind = readKind(row.kind, FMEA_BASIS_LABEL);
    const upper = row.upper ? Number(row.upper) : null;
    if (grade === null || !kind || (upper !== null && !(Number.isFinite(upper) && upper >= 0))) {
      throw new WorldError('INVALID_ARGUMENT', `频度评分表第 ${i + 1} 条无法识别：O 须为 1 到 10，口径须为“${Object.values(FMEA_BASIS_LABEL).join('”或“')}”，上限须为数字，最高档可留空`);
    }
    return { grade, kind, upper };
  });
  // 等级越高上限必须越大，否则算不出每一档的范围
  for (const kind of Object.keys(FMEA_BASIS_LABEL) as FmeaFieldKind[]) {
    const ordered = bands.filter((band) => band.kind === kind).sort((a, b) => a.grade - b.grade);
    ordered.forEach((band, i) => {
      const previous = ordered[i - 1];
      if (previous && (previous.grade === band.grade || previous.upper === null || (band.upper !== null && band.upper <= previous.upper))) {
        throw new WorldError('INVALID_ARGUMENT', `频度评分表（${FMEA_BASIS_LABEL[kind]}）的上限要随等级递增且等级不能重复，请检查 O=${band.grade}`);
      }
    });
  }
  return bands;
}

export async function parseFmeaWorkbook(buffer: Buffer): Promise<FmeaWorkbook> {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    throw new WorldError('INVALID_ARGUMENT', '文件打不开，请上传 .xlsx 格式');
  }
  const find = (columns: Record<string, string[]>, required: string[]) => {
    for (const sheet of workbook.worksheets) {
      const rows = readSheet(sheet, columns, required);
      if (rows) return rows;
    }
    return null;
  };
  const raw = find(FMEA_COLUMNS, ['id', 'mode', 'occurrence']);
  if (!raw?.length) throw new WorldError('INVALID_ARGUMENT', '没找到 FMEA 条目：需要一张含“编号、失效模式、频度 O”列的表，可下载样例对照');
  const bands = find(BAND_COLUMNS, ['grade', 'kind', 'upper']);
  if (!bands?.length) throw new WorldError('INVALID_ARGUMENT', '没找到频度评分表：需要一张含“O、口径、频率上限”列的表，可下载样例对照');
  const controls = find(CONTROL_COLUMNS, ['fmeaId', 'method', 'reaction']);
  const warnings: string[] = [];
  const rows = raw.filter((row) => row.mode).map((row, i): FmeaRow => {
    const id = row.id || `第 ${i + 1} 条`;
    const grade = (key: 'severity' | 'occurrence' | 'detection', label: string) => {
      const value = readGrade(row[key]);
      if (row[key] && value === null) warnings.push(`${id} 的 ${label}「${row[key]}」不是 1 到 10 的整数，按没填处理`);
      return value;
    };
    const kind = readKind(row.kind, FMEA_KIND_LABEL);
    if (row.kind && !kind) warnings.push(`${id} 的现场类型「${row.kind}」不认识，只支持“缺陷现象”和“设备故障”`);
    return {
      id, process: row.process, mode: row.mode, effect: row.effect, cause: row.cause,
      severity: grade('severity', 'S'), occurrence: grade('occurrence', 'O'), detection: grade('detection', 'D'),
      kind, code: row.code, scope: row.scope,
    };
  });
  const sample = workbook.worksheets.some((sheet) => String(extractCellPrimitive(sheet.getCell('A1').value) ?? '').includes(SAMPLE_MARK));
  return { sample, rows, bands: readBands(bands), controls: controls as ControlPlanRow[] | null, warnings };
}

// ── 现场证据 ───────────────────────────────────────────────

const asRecord = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {});
const asList = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.map(asRecord) : []);
const asText = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);
const asCount = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

function missing(reason: string): FieldEvidence {
  return { reason, exposure: {}, events: [], from: null, to: null };
}

/** 往 events 里累加一次发生 */
function addEvent(events: Map<string, FieldEvent>, kind: FmeaFieldKind, code: string, name: string, scope: string, count: number): void {
  const event = events.get(code) ?? { kind, code, name, byScope: {} };
  event.byScope[scope] = (event.byScope[scope] ?? 0) + count;
  events.set(code, event);
}

/** 缺陷现象：分母是首检次数，按产品分 */
export function readPhenomena(data: Record<string, unknown>): FieldEvidence {
  const products = asRecord(asRecord(data.phenomena).layers).product;
  if (!Array.isArray(products)) return missing('来源没有给出按产品分的缺陷现象');
  const exposure: Record<string, number> = {};
  const events = new Map<string, FieldEvent>();
  for (const layer of asList(products)) {
    const product = asText(layer.key) ?? '未登记产品';
    exposure[product] = asCount(layer.first_inspections);
    for (const item of asList(layer.pareto)) {
      const code = asText(item.phenomenon_code);
      if (code) addEvent(events, 'phenomenon', code, asText(item.phenomenon_name) ?? code, product, asCount(item.defect_count));
    }
  }
  return { reason: null, exposure, events: [...events.values()], from: asText(data.from), to: asText(data.to) };
}

const FAULT_TYPE_LABEL: Record<string, string> = { wear: '磨损', random: '随机故障' };

/** 设备故障：分母是运行小时，按设备分。没有故障历史的设备不计入，避免把“没记录”当成“没故障” */
export function readFaults(items: Record<string, unknown>[], window: { from: unknown; to: unknown }): FieldEvidence {
  const exposure: Record<string, number> = {};
  const events = new Map<string, FieldEvent>();
  for (const item of items) {
    const reliability = asRecord(item.reliability);
    const equipment = asText(item.equipment_id);
    if (!equipment || reliability.fault_history_available !== true) continue;
    exposure[equipment] = asCount(reliability.operating_minutes) / 60;
    for (const fault of asList(reliability.faults)) {
      // 部件按台编号（SPINDLE-01、SPINDLE-02），去掉末尾序号才能跨设备归到同一种失效
      const component = (asText(fault.component_id) ?? '未登记部件').replace(/-\d+$/, '');
      const type = asText(fault.fault_type) ?? '未分类';
      addEvent(events, 'fault', `${component}/${type}`, `${component} ${FAULT_TYPE_LABEL[type] ?? type}`, equipment, 1);
    }
  }
  if (Object.keys(exposure).length === 0) return missing('来源没有任何设备的故障历史');
  return { reason: null, exposure, events: [...events.values()], from: asText(window.from), to: asText(window.to) };
}

/** 设备窗口与质量窗口对齐；质量窗口超过来源单次上限时，只取最近一段 */
function alignedFrom(quality: FieldEvidence): string | undefined {
  if (!quality.from || !quality.to) return undefined;
  const offset = /(Z|[+-]\d{2}:\d{2})$/.exec(quality.from)?.[1];
  const from = Date.parse(quality.from);
  const earliest = Date.parse(quality.to) - MAX_WINDOW_MINUTES * 60_000;
  if (!offset || Number.isNaN(from) || Number.isNaN(earliest)) return undefined;
  if (from >= earliest) return quality.from;
  // 沿用来源给出的时区偏移，只平移时刻，不自行推算站点时区
  const shift = offset === 'Z' ? 0 : (offset[0] === '-' ? -1 : 1) * (Number(offset.slice(1, 3)) * 60 + Number(offset.slice(4)));
  return new Date(earliest + shift * 60_000).toISOString().slice(0, 19) + offset;
}

async function loadEvidence(): Promise<{ evidence: Record<FmeaFieldKind, FieldEvidence>; source: string }> {
  const registry = getWorldRegistry();
  const world = (await loadAnalysisFacts()).worlds.find((item) => item.domain === 'mes');
  if (!world) throw new WorldError('ACCESS_DENIED', '尚未接入制造执行（mes）来源，没有现场数据可以核对');
  if (world.status !== 'ok') throw new WorldError('ACCESS_DENIED', '业务来源当前不可用，请恢复后再试');
  if (world.verification !== 'passed') throw new WorldError('ACCESS_DENIED', '来源还没有通过连接验证，请先在「接入管理」里点“测试”');
  const refs = new ReferenceLedger();
  /** 按契约找操作并读取；没有、被关闭或读取失败都返回原因，由另一类证据继续 */
  const read = async (contract: string, label: string, run: (operation: string) => Promise<FieldEvidence>): Promise<FieldEvidence> => {
    const operation = world.operations.find((item) => item.produces === contract && item.status !== 'not_connected');
    if (!operation) return missing(`来源没有提供${label}`);
    if (operation.disabledByPolicy) return missing(`${label}查询已被关闭`);
    try {
      return await run(operation.id);
    } catch (error) {
      return missing(error instanceof WorldError ? `${label}读取失败：${error.message}` : `${label}读取失败`);
    }
  };
  const query = async (operation: string, args: Record<string, string>) => {
    const result = await registry.query(world.worldId, { operation, arguments: args }, { refs });
    // 截断的数据会少算次数，不能拿来核对
    if (result.truncated) throw new WorldError('INVALID_ARGUMENT', '来源返回的数据不完整');
    return result.data;
  };
  const phenomenon = await read(QUALITY_CONTRACT, '缺陷现象', async (operation) => readPhenomena(await query(operation, {})));
  const fault = await read(EQUIPMENT_CONTRACT, '设备故障', async (operation) => {
    const from = alignedFrom(phenomenon);
    const items: Record<string, unknown>[] = [];
    let window: { from: unknown; to: unknown } = { from: null, to: null };
    let cursor: string | null = null;
    for (let page = 0; page < 20; page++) {
      const data = await query(operation, { ...(from && { from }), ...(cursor && { cursor }) });
      if (page === 0) window = { from: data.from, to: data.to };
      items.push(...asList(data.items));
      cursor = asText(data.next_cursor);
      if (!cursor) return readFaults(items, window);
    }
    throw new WorldError('INVALID_ARGUMENT', '设备太多，没有读完');
  });
  return { evidence: { phenomenon, fault }, source: world.label };
}

// ── 模拟样例 ───────────────────────────────────────────────

/** 样例里的条目、评分和分档都是编的，只用来演示格式和各种核对结果 */
export async function buildSampleWorkbook(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const add = (name: string, header: string[], rows: (string | number | null)[][]) => {
    const sheet = workbook.addWorksheet(name);
    sheet.addRow([`${name}（${SAMPLE_MARK}，不能用于实际质量决策）`]);
    sheet.addRow(header).font = { bold: true };
    sheet.addRows(rows);
    sheet.columns.forEach((column) => { column.width = 18; });
  };
  add('FMEA', ['编号', '工序', '失效模式', '失效后果', '失效原因', '严重度 S', '频度 O', '探测度 D', '现场类型', '现场代码', '适用范围'], [
    ['PF-01', '铣削', '边缘毛刺', '装配划手、卡滞', '刀具磨损', 5, 4, 4, '缺陷现象', 'BURR', 'WA-PART'],
    ['PF-02', '搬运', '表面划伤', '外观拒收', '工件碰撞', 4, 7, 5, '缺陷现象', 'SCRATCH', null],
    ['PF-03', '铣削', '主轴磨损停机', '停线', '超过保养周期', 6, 7, 3, '设备故障', 'SPINDLE/wear', null],
    ['PF-04', '铣削', '裂纹', '断裂', '材料缺陷', 9, 2, 6, '缺陷现象', 'CRACK', null],
    ['PF-05', '清洗', '清洁度不足', '装配污染', '清洗液浓度偏低', 5, 3, 6, null, null, null],
  ]);
  const limits: [FmeaFieldKind, (number | null)[]][] = [
    ['phenomenon', [0.1, 1, 5, 10, 20, 50, 100, 200, 500, null]],
    ['fault', [0.01, 0.1, 0.5, 1, 2, 5, 10, 20, 50, null]],
  ];
  add('频度评分表', ['O', '口径', '频率上限'], limits.flatMap(([kind, uppers]) => uppers.map((upper, i) => [i + 1, FMEA_BASIS_LABEL[kind], upper])));
  add('控制计划', ['FMEA编号', '控制方法', '频次', '反应计划'], [
    ['PF-01', '目视加触感检查', '每批首件', '隔离并换刀'],
    ['PF-02', '目视检查', '每批 5 件', null],
    ['PF-03', '主轴振动点检', '每班', '停机报修'],
    ['PF-09', '扭矩抽检', '每班', '复紧'],
  ]);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

/** file 为空时用模拟样例 */
export async function runFmeaCheck(file: { buffer: Buffer; name: string } | null): Promise<FmeaCheckReport> {
  const book = await parseFmeaWorkbook(file?.buffer ?? await buildSampleWorkbook());
  const { evidence, source } = await loadEvidence();
  const window = ({ from, to, reason }: FieldEvidence) => ({ from, to, reason });
  return {
    ...checkFmea(book, evidence),
    sample: book.sample,
    fileName: file?.name ?? SAMPLE_FILE_NAME,
    source,
    warnings: book.warnings,
    windows: { phenomenon: window(evidence.phenomenon), fault: window(evidence.fault) },
  };
}

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } });

export function fmeaRouter(): express.Router {
  const router = express.Router();
  router.get('/sample', async (_req, res) => {
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="fmea-sample.xlsx"; filename*=UTF-8''${encodeURIComponent(SAMPLE_FILE_NAME)}`);
    res.send(await buildSampleWorkbook());
  });
  router.post('/check', (req, res) => {
    // 自己接上传错误，才能给出“文件太大”这样的说明
    upload.single('file')(req, res, async (uploadError: unknown) => {
      try {
        if (uploadError) throw new WorldError('INVALID_ARGUMENT', '文件上传失败，单个文件不能超过 5 MB');
        const sample = req.query.sample === '1';
        if (!req.file && !sample) throw new WorldError('INVALID_ARGUMENT', '请先选择 FMEA 文件');
        // 浏览器把中文文件名按 latin1 传来，转回 UTF-8
        const name = req.file ? Buffer.from(req.file.originalname, 'latin1').toString('utf8') : '';
        res.json(await runFmeaCheck(req.file ? { buffer: req.file.buffer, name } : null));
      } catch (error) {
        const code = error instanceof WorldError ? error.code : '';
        const status = code === 'ACCESS_DENIED' ? 403 : code === 'INVALID_ARGUMENT' ? 400 : 502;
        res.status(status).json({ error: error instanceof WorldError ? error.message : 'FMEA 核对失败，请稍后再试' });
      }
    });
  });
  return router;
}
