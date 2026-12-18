export const DESKTOP_TRACE_HEADER = 'x-trace-id';

type DesktopEvent = 'load_network' | 'load_timeout' | 'canvas_ready' | 'canvas_timeout'
  | 'script_error' | 'bridge_timeout' | 'bridge_network';

export function newDesktopTraceId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function reportDesktopStage(traceId: string, event: DesktopEvent, startedAt: number): void {
  void fetch('/api/desktops/telemetry', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', [DESKTOP_TRACE_HEADER]: traceId },
    body: JSON.stringify({ event, durationMs: performance.now() - startedAt }),
    keepalive: true,
  }).catch(() => {});
}
