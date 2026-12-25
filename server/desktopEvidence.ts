import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { excludedInPage } from './desktopDecisions.ts';
import { missingBlockPlaceholders, type DesktopRequiredBlock } from '../src/shared/desktopBlocks.ts';
import type { DesktopDesignSpec, SpecReadiness } from '../src/shared/desktopSpec.ts';
import type { DesktopManifest } from '../src/shared/desktopTypes.ts';

/**
 * 预览证据（#255）：固化前必须有一份由服务端签发、与本次候选严格绑定的证据。
 *
 * 签发依据不是页面自报的结果：服务端先重新读一遍真实数据（reviewDesktopScope），
 * 逐块按已确认的映射核验，再与宿主前端核验得到的结构签名比对，一致才签发。
 * 证据绑定：候选 HTML 内容、必需区块映射与计算规则、Manifest 接口范围、已确认范围凭证（来源/操作/实参/读取会话）、
 * 各区块结构签名、有效期。任一项变化（改版、换来源、改映射、跨候选复用、过期）都无法通过校验。
 *
 * 水位：签名里只含结构事实，不含数值与观测时间，所以仿真水位正常推进不会使证据失效；
 * 数据范围变化（来源指纹、读取范围）会改变范围凭证，需要重新核对。
 */
const key = randomBytes(32);
export const PREVIEW_EVIDENCE_TTL_MS = 30 * 60 * 1000;

const sha = (v: string): string => createHash('sha256').update(v).digest('hex');
const canonicalOps = (m: DesktopManifest): string =>
  JSON.stringify(m.operations.map((o) => [o.id, o.worldId, o.operationId]).sort());

export class PreviewEvidenceError extends Error {
  readonly code: string;
  readonly blockIds: string[];
  constructor(code: string, message: string, blockIds: string[] = []) {
    super(message);
    this.code = code;
    this.blockIds = blockIds;
  }
}

interface EvidencePayload {
  html: string;
  blocks: string;
  ops: string;
  scope: string;
  sigs: string;
  exp: number;
}

function bind(html: string, blocks: ReadonlyArray<DesktopRequiredBlock>, manifest: DesktopManifest, scope: string, readiness: SpecReadiness): Omit<EvidencePayload, 'exp'> {
  return {
    html: sha(html),
    blocks: sha(JSON.stringify(blocks)),
    ops: sha(canonicalOps(manifest)),
    scope,
    sigs: sha(JSON.stringify((readiness.blocks ?? []).map((b) => [b.id, b.signature]))),
  };
}

const seal = (p: EvidencePayload): string => {
  const body = Buffer.from(JSON.stringify(p)).toString('base64url');
  return body + '.' + createHmac('sha256', key).update(body).digest('base64url');
};

/** 共同前置检查：区块占位、Manifest 区块与规格一致，页面没有带回用户排除的内容。失败抛带区块 ID 的明确错误。 */
export function assertCandidateMatchesBlocks(html: string, manifest: { blocks?: unknown }, spec: DesktopDesignSpec): void {
  if (JSON.stringify(manifest.blocks ?? []) !== JSON.stringify(spec.blocks)) {
    throw new PreviewEvidenceError('BLOCKS_CHANGED', '必需区块的映射与已确认的规格不一致，请重新生成并核对');
  }
  const missing = missingBlockPlaceholders(html, spec.blocks);
  if (missing.length) {
    throw new PreviewEvidenceError(
      'BLOCK_PLACEHOLDER_MISSING',
      '页面缺少必需区块的占位：' + missing.map((b) => b.label + '（data-ap-block="' + b.id + '"）').join('、'),
      missing.map((b) => b.id),
    );
  }
  // 用户排除的内容不能经由页面代码绕过规格重新出现（#306 W2）
  const readded = excludedInPage(html, spec.decisions, spec.blocks);
  if (readded.length) {
    throw new PreviewEvidenceError('EXCLUDED_CONTENT', '页面仍包含已排除的内容：' + readded.join('、') + '。请让设计助手移除后重新核验');
  }
}

/**
 * 签发证据。clientChecks 是宿主前端核验结果（ok + 结构签名）；服务端用自己刚读到的真实数据复核。
 */
export function issuePreviewEvidence(params: {
  html: string;
  spec: DesktopDesignSpec;
  manifest: DesktopManifest;
  readiness: SpecReadiness;
  clientChecks: unknown;
  now?: number;
}): { token: string; expiresAt: number } {
  const { spec, readiness } = params;
  const client = params.clientChecks && typeof params.clientChecks === 'object' ? (params.clientChecks as Record<string, { ok?: unknown; signature?: unknown }>) : {};
  const bad: string[] = [];
  const reasons: string[] = [];
  for (const b of spec.blocks) {
    const server = readiness.blocks?.find((x) => x.id === b.id);
    const seen = client[b.id];
    if (!server?.ok) { bad.push(b.id); reasons.push(b.label + '：' + (server?.reason ?? '服务端未读到可显示的数据')); continue; }
    if (seen?.ok !== true) { bad.push(b.id); reasons.push(b.label + '：预览里没有显示出真实数据'); continue; }
    if (seen.signature !== server.signature) { bad.push(b.id); reasons.push(b.label + '：预览显示与服务端读到的结构不一致'); }
  }
  if (bad.length) throw new PreviewEvidenceError('PREVIEW_BLOCK_UNVERIFIED', '必需区块未通过核验：' + reasons.join('；'), bad);
  if (!readiness.scope) throw new PreviewEvidenceError('SCOPE_CHANGED', '接口范围未确认，请重新核对后再核验');
  const exp = (params.now ?? Date.now()) + PREVIEW_EVIDENCE_TTL_MS;
  return { token: seal({ ...bind(params.html, spec.blocks, params.manifest, readiness.scope, readiness), exp }), expiresAt: exp };
}

/** 固化前校验证据：缺失、伪造、过期、跨候选复用、映射或范围变化都拒绝。 */
export function checkPreviewEvidence(token: unknown, params: {
  html: string;
  spec: DesktopDesignSpec;
  manifest: DesktopManifest;
  readiness: SpecReadiness;
  now?: number;
}): void {
  const need = (m: string) => new PreviewEvidenceError('PREVIEW_EVIDENCE_REQUIRED', m);
  if (typeof token !== 'string' || !token.includes('.')) throw need('缺少预览核验证据：请先在预览中通过必需区块核验');
  const [body, mac] = token.split('.');
  const expect = createHmac('sha256', key).update(body).digest();
  const given = Buffer.from(mac ?? '', 'base64url');
  if (given.length !== expect.length || !timingSafeEqual(given, expect)) throw need('预览核验证据无效，请重新核验');
  let payload: EvidencePayload;
  try { payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { throw need('预览核验证据无效，请重新核验'); }
  if (!(payload.exp > (params.now ?? Date.now()))) throw need('预览核验证据已过期，请重新核验');
  const now = bind(params.html, params.spec.blocks, params.manifest, params.readiness.scope ?? '', params.readiness);
  if (now.html !== payload.html) throw need('页面内容在核验后发生了变化，请对当前候选重新核验');
  if (now.blocks !== payload.blocks) throw need('区块映射或计算规则在核验后发生了变化，请重新核验');
  if (now.ops !== payload.ops) throw need('接口范围在核验后发生了变化，请重新核验');
  if (now.scope !== payload.scope) throw need('来源、参数或读取范围已变化，请重新核验');
  if (now.sigs !== payload.sigs) throw need('区块的真实数据结构已变化，请重新核验');
}
