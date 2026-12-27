/**
 * 小模型版：自部署推理服务偶尔整段时间不出字（网关报 524/502/503 或直接断连），几分钟后自行恢复。
 * 长文写到一半遇到这种情况时等一等再试，不让已写好的章节作废。只对本地服务生效，其他错误照常抛出。
 */
import { invokeGatewayModel } from '../../gateway.ts';
import { throwIfAborted } from '../abort.ts';

const TRIES = 8;
const WAIT_MS = 30_000;
const MAX_LOCAL_OUTPUT = 8192;
type Params = Parameters<typeof invokeGatewayModel>[0];

export async function invokePatiently(params: Params): ReturnType<typeof invokeGatewayModel> {
  const local = params.endpoint.provider === 'local';
  // 不设上限的请求取消后可能仍在推理服务里占着算力
  const request = local && !params.maxOutputTokens ? { ...params, maxOutputTokens: MAX_LOCAL_OUTPUT } : params;
  for (let i = 1; ; i++) {
    try {
      return await invokeGatewayModel(request);
    } catch (error) {
      throwIfAborted(params.signal);
      const status = Number((error as { status?: number }).status) || 0;
      const transient = status >= 502 || /terminated|fetch failed|ECONNRESET|socket/i.test(String(error));
      if (!local || !transient || i >= TRIES) throw error;
      console.log('[small] 本地模型暂时不可用（' + (status || String(error).slice(0, 60)) + '），' + WAIT_MS / 1000 + ' 秒后第 ' + i + ' 次重试');
      await new Promise((r) => setTimeout(r, WAIT_MS));
      throwIfAborted(params.signal);
    }
  }
}
