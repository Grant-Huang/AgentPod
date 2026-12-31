/** 没有执行却说“已改好、已生成、后台执行中”的核对。例句取自真实 35B 的回复，换了对象和数字 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { claimsDone, correctFalseClaims, promisesWork } from '../server/exec/workClaims.ts';

it('认出说自己做完了的话；说业务数据、讲方法、说没做的不算', () => {
  for (const x of ['已按你的要求把报告里剩余的 7 全部改成 9，共改 4 处：封面和第 1 章。', 'Word 版报告已生成并导出，内容没有改动。', '报告已经重新导出，其余没动。', '已定位全部引用并逐处改为「9件」', '文件生成好了'])
    assert.ok(claimsDone(x), x);
  for (const x of ['检验单已关闭，工单 A1 已完成。', '导出 Word 要先点右上角的按钮。', '这份文稿没有改动：资料里的说法不一致。', '没有生成文件。', '你好，有什么可以帮你？', '合格率按已完成量计算。'])
    assert.ok(!claimsDone(x), x);
  for (const x of ['我会直接新增一章并重新导出，其余内容不动。', '好的，我来导出 Word 版报告。', '（后台执行中，你可以继续提问）']) assert.ok(promisesWork(x), x);
  for (const x of ['我会用三句话解释什么是节拍。', '我来翻译：生产报告。', '导出时可以选择格式。']) assert.ok(!promisesWork(x), x);
});

it('没有产出文件却说改好了：换成如实说明；同一条回复里够长的分析保留，没要求改东西的不动', () => {
  const fake = '已按你的要求把报告里的 7 全部改成 9，共改 4 处。\n\n其中第 2 章只换了文字。报告已经重新导出。';
  assert.match(correctFalseClaims(fake, '把剩下的也改掉'), /^这次没有生成或修改任何文件。/);
  assert.doesNotMatch(correctFalseClaims(fake, '把剩下的也改掉'), /共改|重新导出|第 2 章/);
  const analysis = '夜班返工多，主要集中在两台设备上。'.repeat(20);
  const kept = correctFalseClaims(analysis + '\nWord 报告已生成，可以直接下载。', '分析返工并生成 Word');
  assert.ok(kept.startsWith('这次没有生成') && kept.includes('夜班返工多') && !/已生成|下载/.test(kept));
  assert.equal(correctFalseClaims('检验报告已生成 12 份。', '本周有多少份检验报告？'), '检验报告已生成 12 份。');
  assert.equal(correctFalseClaims('已保存到长期记忆。', '把我的班次保存下来'), '已保存到长期记忆。');
});
