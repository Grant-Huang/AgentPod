/**
 * #270：授权后只读检查、同窗去重、恢复后再发现，以及停用、撤权、超时、过期和预算耗尽时不新建发现。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import express from 'express';
import {
  authorizeSubscription,
  checkSubscription,
  closeFinding,
  feedbackFinding,
  findingHome,
  findingRouter,
  loadFindings,
  restoreFinding,
  restoreSubscription,
  revokeSubscription,
  runDueFindingChecks,
  setSubscriptionEnabled,
} from '../server/findingMonitor.ts';

function writeFixture(file: string, body: unknown) {
  fs.writeFileSync(file, JSON.stringify(body));
}

const delayed = {
  mode: 'ok',
  windowId: 'L1-A',
  observedAt: '2026-12-19T10:00:00.000Z',
  dataAsOf: '2026-12-19T09:50:00.000Z',
  rows: [{ ticket: 'WO-100', line: 'L1', planned: 10, reported: 6, locator: '假源报工 WO-100' }],
};

describe('主动发现与订阅', () => {
  const orig = process.cwd();
  let dir = '';
  let fixture = '';

  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'finding-'));
    process.chdir(dir);
    process.env.AGENTPOD_FINDING_FILE = path.join(dir, '.agentpod_findings.json');
    fixture = path.join(dir, 'fixture.json');
    process.env.AGENTPOD_FINDING_FIXTURE = fixture;
    process.env.AGENTPOD_FINDING_SCHEDULER = '0';
    writeFixture(fixture, delayed);
  });

  after(() => {
    process.chdir(orig);
    delete process.env.AGENTPOD_FINDING_FILE;
    delete process.env.AGENTPOD_FINDING_FIXTURE;
    delete process.env.AGENTPOD_FINDING_SCHEDULER;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('未授权不能保存，授权后保存对象、规则版本、频率和预算', () => {
    assert.throws(() => authorizeSubscription({ target: 'L1', authorized: false }), /授权/);
    const subscription = authorizeSubscription({
      authorized: true,
      target: 'L1',
      ruleId: 'delay-vs-plan',
      ruleVersion: 1,
      frequencyMinutes: 30,
      budget: 3,
    });
    assert.equal(subscription.ruleVersion, 1);
    assert.equal(subscription.frequencyMinutes, 30);
    assert.equal(subscription.budget, 3);
    assert.equal(subscription.enabled, true);
  });

  it('同一异常重放两次只保留一条发现，恢复后再次异常可以新建', () => {
    const subscription = loadFindings().subscriptions[0];
    const first = checkSubscription(subscription.id);
    const second = checkSubscription(subscription.id);
    assert.equal(first.status, 'created');
    assert.equal(second.status, 'deduped');
    assert.equal(findingHome().finding?.evidence[0]?.ticket, 'WO-100');
    assert.match(findingHome().finding?.causeHypothesis ?? '', /待验证/);
    assert.equal(loadFindings().findings.filter((item) => item.status === 'open').length, 1);

    writeFixture(fixture, { ...delayed, mode: 'recovered', rows: [{ ticket: 'WO-100', line: 'L1', planned: 10, reported: 10, locator: '假源报工 WO-100' }] });
    assert.equal(checkSubscription(subscription.id).status, 'recovered');
    assert.equal(findingHome().finding, null);

    writeFixture(fixture, delayed);
    const again = checkSubscription(subscription.id);
    assert.equal(again.status, 'paused');
    assert.match(again.reason, /预算/);
  });

  it('预算未耗尽时，恢复后的再次异常会新建发现，并且检查记录不写不外发', () => {
    fs.rmSync(process.env.AGENTPOD_FINDING_FILE!, { force: true });
    writeFixture(fixture, delayed);
    const subscription = authorizeSubscription({ authorized: true, target: 'L1', budget: 6, frequencyMinutes: 10 });
    checkSubscription(subscription.id);
    writeFixture(fixture, { ...delayed, mode: 'recovered', rows: [{ ticket: 'WO-100', line: 'L1', planned: 10, reported: 10, locator: '假源报工 WO-100' }] });
    checkSubscription(subscription.id);
    writeFixture(fixture, delayed);
    const created = checkSubscription(subscription.id);
    assert.equal(created.status, 'created');
    assert.equal(created.writes, 0);
    assert.equal(created.outbound, 0);
    assert.equal(loadFindings().findings.filter((item) => item.status === 'open').length, 1);
    const scheduled = runDueFindingChecks();
    assert.equal(scheduled[0]?.status, 'skipped');
    assert.match(scheduled[0]?.reason ?? '', /频率/);
  });

  it('无证据只给建议，停用、撤权、超时、过期和预算耗尽都不新建发现', () => {
    fs.rmSync(process.env.AGENTPOD_FINDING_FILE!, { force: true });
    writeFixture(fixture, {
      ...delayed,
      mode: 'no_evidence',
      rows: [{ ticket: 'WO-100', line: 'L1', planned: 10, reported: 4, locator: '' }],
    });
    const suggestionSub = authorizeSubscription({ authorized: true, target: 'L1', budget: 2 });
    assert.equal(checkSubscription(suggestionSub.id).status, 'suggestion');
    assert.equal(findingHome().finding, null);
    assert.match(findingHome().suggestion?.text ?? '', /建议/);

    fs.rmSync(process.env.AGENTPOD_FINDING_FILE!, { force: true });
    writeFixture(fixture, delayed);
    const disabled = authorizeSubscription({ authorized: true, target: 'L1', budget: 4 });
    setSubscriptionEnabled(disabled.id, false);
    assert.equal(checkSubscription(disabled.id).status, 'skipped');
    setSubscriptionEnabled(disabled.id, true);
    revokeSubscription(disabled.id);
    assert.equal(checkSubscription(disabled.id).reason, '授权已撤销');
    restoreSubscription(disabled.id);

    writeFixture(fixture, { ...delayed, mode: 'timeout' });
    assert.equal(checkSubscription(disabled.id).reason, '来源超时');
    writeFixture(fixture, { ...delayed, mode: 'stale', dataAsOf: '2026-12-19T08:00:00.000Z' });
    assert.equal(checkSubscription(disabled.id).reason, '数据已过期');
    assert.equal(findingHome().finding, null);

    fs.rmSync(process.env.AGENTPOD_FINDING_FILE!, { force: true });
    writeFixture(fixture, delayed);
    const tight = authorizeSubscription({ authorized: true, target: 'L1', budget: 1 });
    assert.equal(checkSubscription(tight.id).status, 'created');
    const exhausted = checkSubscription(tight.id);
    assert.equal(exhausted.status, 'paused');
    assert.equal(loadFindings().findings.length, 1);
  });

  it('关闭、反馈和恢复只改本条发现，追问草稿带上证据、来源和时间', () => {
    fs.rmSync(process.env.AGENTPOD_FINDING_FILE!, { force: true });
    writeFixture(fixture, delayed);
    const subscription = authorizeSubscription({ authorized: true, target: 'L1', budget: 2 });
    checkSubscription(subscription.id);
    const finding = findingHome().finding;
    assert.ok(finding);
    feedbackFinding(finding.id, '先核对报工');
    closeFinding(finding.id);
    assert.equal(findingHome().finding, null);
    const restored = restoreFinding(finding.id);
    assert.equal(restored.status, 'open');
    assert.match(restored.followUp, /WO-100/);
    assert.match(restored.followUp, /本机假源样例/);
    assert.match(restored.followUp, new RegExp(restored.dataAsOf));
    assert.equal(restored.feedback[0]?.text, '先核对报工');
  });

  it('发现接口失败不影响健康检查，未授权保存返回 403', async () => {
    const app = express();
    app.use(express.json());
    app.get('/api/health', (_req, res) => { res.json({ ok: true }); });
    app.use('/api/findings', findingRouter());
    const server = await new Promise<http.Server>((resolve) => {
      const started = app.listen(0, '127.0.0.1', () => resolve(started));
    });
    const port = (server.address() as { port: number }).port;
    const denied = await fetch(`http://127.0.0.1:${port}/api/findings/subscriptions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ authorized: false, target: 'L1' }),
    });
    assert.equal(denied.status, 403);
    writeFixture(fixture, { ...delayed, mode: 'timeout' });
    const health = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(health.status, 200);
    const home = await fetch(`http://127.0.0.1:${port}/api/findings`);
    assert.equal(home.status, 200);
    await new Promise((resolve) => server.close(resolve));
  });
});
