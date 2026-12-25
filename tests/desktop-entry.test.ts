/**
 * 工作桌面入口决策：加载、失败、恢复顺序、空清单唯一建议，以及迟到响应隔离。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  decideDesktopEntry,
  isCurrentDesktopListRequest,
  resolveRuntimeDesktopId,
} from '../src/shared/desktopEntry.ts';

describe('工作桌面入口决策', () => {
  it('清单加载中只返回加载，不给出首次建议', () => {
    assert.deepEqual(
      decideDesktopEntry({ listStatus: 'loading', desktops: [], lastRuntimeId: 'desk-a' }),
      { kind: 'loading' },
    );
  });

  it('清单失败只返回失败，不按空清单处理', () => {
    assert.deepEqual(
      decideDesktopEntry({
        listStatus: 'failed',
        desktops: [],
        drafts: { usableAssets: true },
      }),
      { kind: 'failed' },
    );
  });

  it('恢复顺序为上次运行、置顶、清单首项', () => {
    const desktops = [
      { id: 'first' },
      { id: 'pinned', pinned: true },
      { id: 'last' },
    ];
    assert.equal(resolveRuntimeDesktopId(desktops, 'last'), 'last');
    assert.equal(resolveRuntimeDesktopId(desktops, 'missing'), 'pinned');
    assert.equal(resolveRuntimeDesktopId([{ id: 'first' }, { id: 'second' }], null), 'first');
    assert.deepEqual(
      decideDesktopEntry({ listStatus: 'ready', desktops, lastRuntimeId: 'last' }),
      { kind: 'run', desktopId: 'last' },
    );
  });

  it('只有归档、没有正式桌面时给出一个建议，不恢复归档', () => {
    const decision = decideDesktopEntry({
      listStatus: 'ready',
      desktops: [],
      drafts: { usableAssets: false, historyAvailable: false },
    });
    assert.equal(decision.kind, 'suggest');
    if (decision.kind === 'suggest') {
      assert.equal(decision.suggestion, 'start_chat');
      assert.equal(decision.actionLabel, '开始对话');
    }
  });

  it('空清单按草稿、历史、资产选择唯一建议', () => {
    const preview = decideDesktopEntry({
      listStatus: 'ready',
      desktops: [],
      drafts: { layoutPreview: true, componentCount: 3 },
    });
    assert.equal(preview.kind === 'suggest' && preview.suggestion, 'preview');

    const layout = decideDesktopEntry({
      listStatus: 'ready',
      desktops: [],
      drafts: { componentCount: 2, historyAvailable: true },
    });
    assert.equal(layout.kind === 'suggest' && layout.suggestion, 'layout');

    const organize = decideDesktopEntry({
      listStatus: 'ready',
      desktops: [],
      drafts: { historyAvailable: true, usableAssets: true },
    });
    assert.equal(organize.kind === 'suggest' && organize.suggestion, 'organize');

    const assets = decideDesktopEntry({
      listStatus: 'ready',
      desktops: [],
      drafts: { usableAssets: true, personalizationOff: true, historyAvailable: true },
    });
    assert.equal(assets.kind === 'suggest' && assets.suggestion, 'assets');
  });

  it('有已核对的分析时首页写出实际条数；草稿和历史仍优先，没有可用项时回到通用说明', () => {
    const decide = (drafts: Parameters<typeof decideDesktopEntry>[0]['drafts']) => {
      const d = decideDesktopEntry({ listStatus: 'ready', desktops: [], drafts });
      assert.equal(d.kind, 'suggest');
      return d.kind === 'suggest' ? d : undefined;
    };
    const live = decide({ suggestionCount: 7, usableAssets: false });
    assert.equal(live?.suggestion, 'assets');
    assert.match(live?.title ?? '', /7 项/);
    assert.equal(decide({ suggestionCount: 7, componentCount: 1 })?.suggestion, 'layout');
    assert.equal(decide({ suggestionCount: 7, historyAvailable: true })?.suggestion, 'organize');
    assert.doesNotMatch(decide({ suggestionCount: 0, usableAssets: true })?.title ?? '', /项/);
  });

  it('迟到的清单响应不能覆盖更新的请求号', () => {
    assert.equal(isCurrentDesktopListRequest('req-2', 'req-2'), true);
    assert.equal(isCurrentDesktopListRequest('req-2', 'req-1'), false);
    assert.equal(isCurrentDesktopListRequest('', 'req-1'), false);
  });
});
