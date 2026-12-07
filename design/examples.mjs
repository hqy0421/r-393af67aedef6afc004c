import { emptyDesign } from './model.mjs';

const upright = { id: 'upright', name: '左立柱', x: 160, y: 249, finish: 'slate' };
const shelf = { id: 'shelf', name: '展示层板', x: 394, y: 157, finish: 'oak' };
const stop = { id: 'stop', name: '侧挡条', x: 404, y: 347, finish: 'sage' };
const plate = { id: 'plate', name: '铭牌', x: 594, y: 320, finish: 'oak' };

const joins = {
  rail: { id: 'B', name: '挡条入柱', fixed: 'upright', moving: 'stop', direction: 'N', requires: [], blocks: [] },
  shelf: { id: 'S', name: '层板入柱', fixed: 'upright', moving: 'shelf', direction: 'W', requires: [], blocks: ['B'] },
  plate: { id: 'P', name: '铭牌入挡条', fixed: 'stop', moving: 'plate', direction: 'W', requires: ['B'], blocks: [] },
};

// 展期临时换板样件：主题展板 T 的侧开口被封口压条 K 占用；
// 展签 L 挂在压条上。整架在装时换 T，默认保位 K、L 会被 K 的占道挡住；
// 明确允许 K 临时拔让后，路径为 拔 K → 拔 T（旧板）→ 推 T（新板）→ 推 K。
const frame = { id: 'frame', name: '主框架', x: 150, y: 250, finish: 'slate' };
const panel = { id: 'panel', name: '主题展板', x: 402, y: 168, finish: 'oak' };
const batten = { id: 'batten', name: '封口压条', x: 420, y: 352, finish: 'sage' };
const badge = { id: 'badge', name: '展签', x: 600, y: 306, finish: 'oak' };
const swapJoins = {
  panel: { id: 'T', name: '展板入框', fixed: 'frame', moving: 'panel', direction: 'W', requires: [], blocks: ['K'] },
  batten: { id: 'K', name: '压条入框', fixed: 'frame', moving: 'batten', direction: 'N', requires: [], blocks: [] },
  badge: { id: 'L', name: '展签入压条', fixed: 'batten', moving: 'badge', direction: 'W', requires: ['K'], blocks: [] },
};

const examples = {
  stand: {
    version: 1, name: '三层展架', parts: [upright, shelf, stop, plate],
    joints: [joins.rail, joins.shelf, joins.plate],
  },
  mutual: {
    version: 1, name: '双侧互挡', parts: [upright, shelf, stop],
    joints: [{ ...joins.rail, blocks: ['S'] }, joins.shelf],
  },
  swap: {
    version: 1, name: '展期换板', parts: [frame, panel, batten, badge],
    joints: [swapJoins.panel, swapJoins.batten, swapJoins.badge],
  },
};

export function example(key) {
  return key === 'empty' ? emptyDesign() : structuredClone(examples[key]);
}
