/**
 * 统一设置弹窗分组标签路由测试：确保 4 个分组主标签与全部 9 个历史深链 tab 都正确映射。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { resolveSettingsRoute, type ResolvedSettingsRoute, type SettingsModalTab } from '../src/shared/settingsTabs.ts';

describe('设置弹窗分组标签路由', () => {
  it('默认打开模型与密钥（gateway）且 4 个新分组与 9 个旧深链都能无损路由', () => {
    assert.deepEqual(resolveSettingsRoute(undefined), { group: 'models', section: 'gateway' });

    const cases: Array<[SettingsModalTab, ResolvedSettingsRoute]> = [
      ['models', { group: 'models', section: 'gateway' }],
      ['gateway', { group: 'models', section: 'gateway' }],
      ['keys', { group: 'models', section: 'keys' }],
      ['capabilities', { group: 'capabilities', section: 'skills' }],
      ['skills', { group: 'capabilities', section: 'skills' }],
      ['tools', { group: 'capabilities', section: 'tools' }],
      ['dag', { group: 'capabilities', section: 'dag' }],
      ['global', { group: 'capabilities', section: 'policy' }],
      ['knowledge', { group: 'knowledge', section: 'cognition' }],
      ['cognition', { group: 'knowledge', section: 'cognition' }],
      ['glossary', { group: 'knowledge', section: 'glossary' }],
      ['world', { group: 'world', section: 'world' }],
    ];

    for (const [tab, expected] of cases) {
      assert.deepEqual(resolveSettingsRoute(tab), expected, `tab=${tab}`);
    }

    const uniqueGroups = new Set(cases.map(([, r]) => r.group));
    assert.deepEqual([...uniqueGroups], ['models', 'capabilities', 'knowledge', 'world']);
  });
});
