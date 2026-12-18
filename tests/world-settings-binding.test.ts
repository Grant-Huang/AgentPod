import assert from 'node:assert/strict';
import { it } from 'node:test';
import { submitWorldBinding } from '../src/components/WorldSettingsPanel.tsx';

const request = { world: { id: 'b', label: '备用', domain: 'mes', url: 'https://example.org/mcp' } };

it('设置页确认前列出旧来源和受影响桌面，取消不提交，确认仅重发原候选及凭单', async (t) => {
  let commits = 0;
  t.mock.method(globalThis, 'fetch', (path: string, init: RequestInit) => {
    if (path === '/api/desktops') return Response.json({ desktops: [
      { name: '产线', worldIds: ['a'] }, { name: '仓库', worldIds: ['c'] },
    ] });
    assert.equal(path, '/api/world/connect');
    const body = JSON.parse(String(init.body));
    if (!body.confirmation) return Response.json({
      needsReplace: true, confirmation: 'ticket', conflictWorlds: [{ worldId: 'a', label: '原系统' }],
    }, { status: 409 });
    commits++;
    assert.deepEqual(body, { ...request, confirmation: 'ticket' });
    return Response.json({ configError: null, worlds: [{ worldId: 'b', status: 'ok' }] });
  });
  assert.equal(await submitWorldBinding(request, (message) => {
    assert.match(message, /原系统（a）/);
    assert.match(message, /产线/);
    assert.doesNotMatch(message, /仓库/);
    return false;
  }), undefined);
  assert.equal(commits, 0);
  assert.ok(await submitWorldBinding(request, () => true));
  assert.equal(commits, 1);
});

it('设置页拒绝把冲突、不可用或找不到候选的响应当作成功', async (t) => {
  for (const status of ['conflict', 'unavailable', 'disconnected', undefined]) {
    const mock = t.mock.method(globalThis, 'fetch', () =>
      Response.json({ configError: null, worlds: status ? [{ worldId: 'b', status }] : [] }));
    await assert.rejects(submitWorldBinding(request, () => true), /未启用/);
    mock.mock.restore();
  }
});
