/**
 * 统一设置弹窗分组标签路由测试：确保 4 个分组主标签、扁平二级视图与全部历史深链都能无损路由。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  readLegacySettingsTab,
  resolveSettingsRoute,
  resolveSettingsSurface,
  type ResolvedSettingsRoute,
  type SettingsModalTab,
} from '../src/shared/settingsTabs.ts';

describe('设置弹窗分组标签路由', () => {
  it('默认打开模型（gateway）且 5 个分组、扁平子视图与历史深链都能无损路由', () => {
    assert.deepEqual(resolveSettingsRoute(undefined), { group: 'models', section: 'gateway' });

    const cases: Array<[SettingsModalTab, ResolvedSettingsRoute]> = [
      ['models', { group: 'models', section: 'gateway' }],
      ['gateway', { group: 'models', section: 'gateway' }],
      ['keys', { group: 'models', section: 'keys' }],
      ['agent', { group: 'models', section: 'agent' }],
      ['execution', { group: 'execution', section: 'routing' }],
      ['routing', { group: 'execution', section: 'routing' }],
      ['advanced', { group: 'execution', section: 'advanced' }],
      ['tools', { group: 'execution', section: 'advanced' }],
      ['global', { group: 'execution', section: 'advanced' }],
      ['capabilities', { group: 'capabilities', section: 'skills' }],
      ['skills', { group: 'capabilities', section: 'skills' }],
      ['dag', { group: 'capabilities', section: 'dag' }],
      ['knowledge', { group: 'knowledge', section: 'memory' }],
      ['cognition', { group: 'knowledge', section: 'memory' }],
      ['memory', { group: 'knowledge', section: 'memory' }],
      ['soul', { group: 'knowledge', section: 'soul' }],
      ['taste', { group: 'knowledge', section: 'taste' }],
      ['glossary', { group: 'knowledge', section: 'glossary' }],
      ['world', { group: 'world', section: 'world' }],
    ];

    for (const [tab, expected] of cases) {
      assert.deepEqual(resolveSettingsRoute(tab), expected, `tab=${tab}`);
    }

    const uniqueGroups = new Set(cases.map(([, r]) => r.group));
    assert.deepEqual([...uniqueGroups], ['models', 'execution', 'capabilities', 'knowledge', 'world']);
  });

  it('业务连接、技能和工作流旧链接进入资产中心，模型、路由与权限仍留在设置', () => {
    assert.equal(resolveSettingsSurface('world'), 'assets');
    assert.equal(resolveSettingsSurface('skills'), 'assets');
    assert.equal(resolveSettingsSurface('dag'), 'assets');
    assert.equal(resolveSettingsSurface('capabilities'), 'assets');
    assert.equal(resolveSettingsSurface('gateway'), 'settings');
    assert.equal(resolveSettingsSurface('execution'), 'settings');
    assert.equal(resolveSettingsSurface('routing'), 'settings');
    assert.equal(resolveSettingsSurface('advanced'), 'settings');
    assert.equal(resolveSettingsSurface('tools'), 'settings');
    assert.equal(resolveSettingsSurface('global'), 'settings');
    assert.equal(resolveSettingsSurface('cognition'), 'settings');
    assert.equal(readLegacySettingsTab('?settings=skills', ''), 'skills');
    assert.equal(readLegacySettingsTab('', '#settings=world'), 'world');
    assert.equal(readLegacySettingsTab('', '#dag'), 'dag');
    assert.equal(readLegacySettingsTab('?settings=unknown', ''), null);
  });
});
