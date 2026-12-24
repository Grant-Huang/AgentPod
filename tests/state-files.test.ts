/**
 * 本机状态文件：损坏时保留原件并拒绝写入，修好后无需重启；写入失败要报错；密钥文件只有本人可读。
 * 技能与 DAG 的文件路径取自启动目录，所以先切到临时目录再加载模块。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

const root = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'state-files-'));
process.chdir(dir);
const skills = await import('../server/skills.ts');
const dags = await import('../server/dagEngine.ts');
const gateway = await import('../server/gateway.ts');
const worlds = await import('../server/world/config.ts');
after(() => {
  process.chdir(root);
  fs.rmSync(dir, { recursive: true, force: true });
});

const SKILLS = '.sheetflow_custom_skills.json';
const TOOLS = '.agentpod_custom_tools.json';
const DAGS = '.agentpod_dags.json';
const BROKEN = '[{"id":"mine","name":"我的技能"},';
const mode = (file: string) => fs.statSync(file).mode & 0o777;
/** 让写入失败：把目标换成非空目录，改名必然失败（root 也一样） */
function blockWrites(file: string, run: () => void) {
  fs.renameSync(file, file + '.keep');
  fs.mkdirSync(path.join(file, 'x'), { recursive: true });
  try {
    run();
  } finally {
    fs.rmSync(file, { recursive: true });
    fs.renameSync(file + '.keep', file);
  }
}
const skill = (name: string) => ({ name, description: name, triggers: [name], instructions: '按步骤完成任务' });

describe('状态文件保护', () => {
  it('技能文件损坏：内置技能照常可用，写入被拒且原件不变；修好后恢复', () => {
    fs.writeFileSync(SKILLS, BROKEN);
    assert.ok(skills.listAllSkills().length > 0);
    const builtIn = skills.listAllSkills()[0].id;
    assert.throws(() => skills.installCustomSkill(skill('新技能')), /自定义技能文件损坏/);
    assert.throws(() => skills.toggleSkillEnabled(builtIn, false), /自定义技能文件损坏/);
    assert.equal(skills.listAllSkills()[0].enabled, true, '保存失败时开关不变');
    assert.equal(fs.readFileSync(SKILLS, 'utf8'), BROKEN);

    fs.writeFileSync(SKILLS, JSON.stringify([{ id: 'mine', ...skill('我的技能'), tools: [], enabled: true }]));
    skills.installCustomSkill(skill('另一个完全不同的能力'));
    assert.equal(JSON.parse(fs.readFileSync(SKILLS, 'utf8')).length, 2);
  });

  it('技能保存失败：报错，内存和文件都不变，不留临时文件', () => {
    const before = JSON.stringify(skills.listAllSkills());
    blockWrites(SKILLS, () => {
      assert.throws(() => skills.installCustomSkill(skill('存不下的技能')), /自定义技能保存失败/);
      assert.throws(() => skills.updateExistingSkill('mine', { name: '改名' }), /自定义技能保存失败/);
    });
    assert.equal(JSON.stringify(skills.listAllSkills()), before);
    assert.deepEqual(fs.readdirSync('.').filter((f) => f.endsWith('.tmp')), []);
  });

  it('工具设置损坏：所有工具按关闭处理，不会重新放开被关掉的工具', () => {
    skills.toggleToolEnabled('web_search', false);
    assert.equal(skills.getEnabledToolIds().has('web_search'), false);
    assert.equal(skills.getEnabledToolIds().has('run_sql'), true);
    blockWrites(TOOLS, () => assert.throws(() => skills.toggleToolEnabled('web_search', true), /工具设置保存失败/));
    assert.equal(skills.getEnabledToolIds().has('web_search'), false);
  });

  it('DAG 文件损坏：内置 DAG 可用，写入被拒且原件不变；修好后恢复', () => {
    for (const bad of ['{"entries":[', '{"entries":{}}']) {
      fs.writeFileSync(DAGS, bad);
      const [first] = dags.listAllDags();
      assert.throws(() => dags.toggleDagEnabled(first.id, false), /DAG 工作流文件/);
      assert.equal(dags.listAllDags()[0].enabled, first.enabled);
      assert.equal(fs.readFileSync(DAGS, 'utf8'), bad);
    }
    fs.rmSync(DAGS);
    const [first] = dags.listAllDags();
    dags.toggleDagEnabled(first.id, false);
    blockWrites(DAGS, () => assert.throws(() => dags.toggleDagEnabled(first.id, true), /DAG 工作流保存失败/));
    assert.equal(dags.listAllDags()[0].enabled, false);
  });

  it('工作区偏好损坏：重名改为拦截而不是覆盖，写入被拒且原件不变；修好后恢复', async () => {
    // 前面的用例已让偏好进入缓存：加载全新实例，模拟重启后才发现文件损坏
    const url = '../server/governance.ts?restart';
    const governance = (await import(url)) as typeof import('../server/governance.ts');
    const PREFS = '.agentpod_workspace_prefs.json';
    for (const bad of ['{"conflictPolicy":', '{"conflictPolicy":"other"}', '{"conflictPolicy":"block","meetingLens":"x"}']) {
      fs.writeFileSync(PREFS, bad);
      assert.equal(governance.getWorkspaceGovernancePrefs().conflictPolicy, 'block');
      assert.throws(() => governance.updateWorkspaceGovernancePrefs({ conflictPolicy: 'replace' }), /工作区偏好文件/);
      assert.equal(fs.readFileSync(PREFS, 'utf8'), bad);
    }
    fs.writeFileSync(PREFS, '{"conflictPolicy":"create_copy"}');
    assert.deepEqual(governance.getWorkspaceGovernancePrefs(), { conflictPolicy: 'create_copy', meetingLens: 'both' });
    blockWrites(PREFS, () =>
      assert.throws(() => governance.updateWorkspaceGovernancePrefs({ conflictPolicy: 'replace' }), /工作区偏好保存失败/));
    assert.equal(governance.getWorkspaceGovernancePrefs().conflictPolicy, 'create_copy');
    fs.rmSync(PREFS);
  });

  it('世界令牌文件：手工创建的文件读取时收紧为 0600；环境变量优先', () => {
    const file = path.join(dir, 'tokens.json');
    process.env.AGENTPOD_WORLD_TOKENS_FILE = file;
    fs.writeFileSync(file, '{"STATE_TEST_TOKEN":"fake-file"}');
    fs.chmodSync(file, 0o644);
    try {
      assert.equal(worlds.resolveWorldToken('STATE_TEST_TOKEN'), 'fake-file');
      assert.equal(mode(file), 0o600);
      process.env.STATE_TEST_TOKEN = 'fake-env';
      assert.equal(worlds.resolveWorldToken('STATE_TEST_TOKEN'), 'fake-env');
    } finally {
      delete process.env.STATE_TEST_TOKEN;
      delete process.env.AGENTPOD_WORLD_TOKENS_FILE;
    }
  });

  it('密钥文件：权限 0600，旧文件读取时收紧；损坏不覆盖，写入失败报错', () => {
    const file = path.join(dir, 'keys.json');
    process.env.AGENTPOD_RUNTIME_KEYS_FILE = file;
    delete process.env.GROQ_API_KEY;
    fs.writeFileSync(file, '{"GROQ_API_KEY":"fake-old"}', { mode: 0o644 });
    fs.chmodSync(file, 0o644);
    assert.equal(gateway.resolveKeyValue('GROQ_API_KEY').value, 'fake-old');
    assert.equal(mode(file), 0o600);
    gateway.updateRuntimeKeys({ GROQ_API_KEY: 'fake-new' });
    assert.equal(mode(file), 0o600);
    blockWrites(file, () => assert.throws(() => gateway.updateRuntimeKeys({ GROQ_API_KEY: 'x' }), /密钥/));

    fs.writeFileSync(file, '{"GROQ_API_KEY":"fake-secret"');
    assert.equal(gateway.resolveKeyValue('GROQ_API_KEY').source, 'none');
    assert.throws(
      () => gateway.updateRuntimeKeys({ GROQ_API_KEY: 'x' }),
      (e: Error) => /密钥文件损坏/.test(e.message) && !e.message.includes('fake-secret') && !e.message.includes(dir),
    );
    assert.equal(fs.readFileSync(file, 'utf8'), '{"GROQ_API_KEY":"fake-secret"');
  });

  it('重启后工具设置文件已损坏：全部按关闭处理', async () => {
    fs.writeFileSync(TOOLS, '{"web_search":');
    // 换一个查询串加载全新的模块实例，等同于重启
    const url = new URL('../server/skills.ts?restart', import.meta.url).href;
    const fresh = (await import(url)) as typeof skills;
    assert.equal(fresh.getEnabledToolIds().size, 0);
    assert.throws(() => fresh.toggleToolEnabled('run_sql', true), /工具设置文件损坏/);
    fs.writeFileSync(TOOLS, '{}');
    assert.ok(fresh.getEnabledToolIds().has('run_sql'));
  });
});
