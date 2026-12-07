import assert from 'node:assert/strict';
import { test } from 'node:test';
import { example } from '../design/examples.mjs';
import { describeSwapStuck, planSwap } from '../search/swap.mjs';
import { buildSwapOrder, swapPacket } from '../packet/swap.mjs';
import { instructionPacket } from '../packet/files.mjs';
import { applyMove, inspectMove } from '../rules/moves.mjs';

const allStand = () => new Set(['B', 'S', 'P']);

function assertPathVerified(design, result, start) {
  let installed = new Set(start);
  const split = result.phases.detach.length;
  result.steps.forEach((step, i) => {
    const check = inspectMove(design, installed, { joint: step.joint, kind: step.kind });
    assert.equal(check.ok, true, 'step ' + i + ' legal: ' + step.joint + ' ' + step.kind + ' ' +
      JSON.stringify(check.obstacles));
    const moved = applyMove(design, installed, { joint: step.joint, kind: step.kind });
    assert.equal(moved.ok, true);
    installed = moved.installed;
    assert.deepEqual([...installed].sort(), step.after, 'after-list at step ' + i);
  });
  const detachEnd = result.steps[split - 1]?.after ?? [...start];
  for (const id of result.request.swapJoints) assert.ok(!detachEnd.includes(id), 'swap joint released at checkpoint');
  for (const id of result.request.keep) {
    assert.ok(start.has(id), 'keep started installed');
    for (const step of result.steps) assert.ok(step.after.includes(id), 'keep ' + id + ' never loosened');
  }
  for (const id of result.request.goal) assert.ok(installed.has(id), 'goal joint in final');
}

test('nameplate swap from the fully rehearsed stand keeps the frame joints and issues a two-step order', () => {
  const design = example('stand');
  const result = planSwap(design, { start: allStand(), board: 'plate' });
  assert.equal(result.solved, true);
  assert.equal(result.orderable, true);
  assert.deepEqual(result.steps.map(s => [s.joint, s.kind]), [['P', 'remove'], ['P', 'insert']]);
  assert.deepEqual(result.steps.map(s => s.direction), ['E', 'W']);
  assert.deepEqual(result.phases.detach.map(s => s.joint), ['P']);
  assert.deepEqual(result.phases.seat.map(s => s.joint), ['P']);
  assert.deepEqual(result.roles.keep, ['B', 'S']);
  assert.deepEqual(result.roles.swap, ['P']);
  assert.deepEqual(result.roles.helpers, []);
  assert.deepEqual(result.final, ['B', 'P', 'S']);
  assertPathVerified(design, result, allStand());

  const order = swapPacket(design, { start: ['B', 'S', 'P'], board: 'plate' });
  assert.equal(order.orderSteps.length, 2);
  assert.match(order.text, /三层展架 \/ 展期换板单/);
  assert.match(order.text, /换板对象：铭牌 \[plate\]/);
  assert.match(order.text, /全程不能松的接合（保位/);
  assert.match(order.text, /\[B\] 挡条入柱/);
  assert.match(order.text, /\[S\] 层板入柱/);
  assert.match(order.text, /结束时必须在位/);
  assert.match(order.text, /操作后已接合：B、S/);
  assert.match(order.text, /操作后已接合：B、P、S/);
  assert.match(order.text, /它不是从散件开始的安装工序/);

  // 原有的从散件整套工序仍然独立可用，不被换板单取代。
  const assembly = instructionPacket(design, ['S', 'B', 'P']);
  assert.match(assembly.text, /安装（从散件开始）/);
});

test('shelf swap is blocked while the blocking strip is protected, then solved when it is authorized to move', () => {
  const design = example('stand');
  const blocked = planSwap(design, { start: allStand(), board: 'shelf' });
  assert.equal(blocked.solved, false);
  assert.equal(blocked.orderable, false);
  assert.equal(blocked.stuck.code, 'protected-block');
  assert.deepEqual(blocked.stuck.pinned, ['B']);
  assert.ok(blocked.stuck.walls[0].obstacles.some(o => o.kind === 'blocked' && o.id === 'B'));
  assert.match(describeSwapStuck(design, blocked.stuck), /全程保位的/);
  assert.throws(() => swapPacket(design, { start: ['B', 'S', 'P'], board: 'shelf' }), /全程保位的/);
  assert.equal(buildSwapOrder(design, { start: ['B', 'S', 'P'], board: 'shelf' }).solved, false);

  const result = planSwap(design, { start: allStand(), board: 'shelf', keep: ['P'] });
  assert.equal(result.solved, true);
  assert.deepEqual(result.steps.map(s => [s.joint, s.kind]), [
    ['B', 'remove'], ['S', 'remove'], ['S', 'insert'], ['B', 'insert'],
  ]);
  assert.deepEqual(result.roles.keep, ['P']);
  assert.deepEqual(result.roles.swap, ['S']);
  assert.deepEqual(result.roles.helpers, ['B']);
  assertPathVerified(design, result, allStand());

  const order = swapPacket(design, { start: ['B', 'S', 'P'], board: 'shelf', keep: ['P'], replacement: '12 月替换板' });
  assert.match(order.text, /新板标识：12 月替换板/);
  assert.match(order.text, /允许临时拔掉、本单内装回的挡路接合：\[B\] 挡条入柱/);
  assert.match(order.text, /保位接合全程未松：\[P\] 铭牌入挡条/);
  // 拔 B 的方向是推入方向 N 的反向 S；装回 B 用 N。
  assert.deepEqual(order.orderSteps.map(s => [s.joint, s.direction]), [
    ['B', 'S'], ['S', 'E'], ['S', 'W'], ['B', 'N'],
  ]);
});

test('a goal that excludes a cleared helper leaves it out and labels it accurately', () => {
  const design = example('stand');
  const start = allStand();

  // 允许 B 临时拔让，但结束目标只点名 S、P：最短路径为 拔 B → 拔 S → 推 S，
  // B 不在结束目标中，因此不复位；单据与界面文案不得谎称 B 已装回。
  const result = planSwap(design, { start, board: 'shelf', keep: ['P'], goal: ['S', 'P'] });
  assert.equal(result.solved, true);
  assert.deepEqual(result.steps.map(s => [s.joint, s.kind]), [
    ['B', 'remove'], ['S', 'remove'], ['S', 'insert'],
  ]);
  assert.deepEqual(result.final, ['P', 'S']);
  assert.deepEqual(result.roles.helpers, ['B']);
  assertPathVerified(design, result, start);

  const order = swapPacket(design, { start, board: 'shelf', keep: ['P'], goal: ['S', 'P'] });
  assert.equal(order.orderSteps.length, 3);
  assert.match(order.text, /不在本次结束在位要求中的接合（按目标清单不复位）：\[B\] 挡条入柱/);
  assert.doesNotMatch(order.text, /本单内装回的挡路接合：\[B\]/);
  assert.match(order.text, /与结束在位要求一致：是/);
});

test('loose rehearsal and absent old board are rejected as swap starts, never issued as swap orders', () => {
  const design = example('stand');

  const loose = planSwap(design, { start: new Set(), board: 'plate' });
  assert.equal(loose.solved, false);
  assert.equal(loose.code, 'loose-start');
  assert.match(describeSwapStuck(design, loose.stuck), /不能发成换板单/);
  assert.throws(() => swapPacket(design, { start: new Set(), board: 'plate' }), /散件/);

  const absentBoard = planSwap(design, { start: new Set(['S']), board: 'plate' });
  assert.equal(absentBoard.solved, false);
  assert.equal(absentBoard.stuck.code, 'board-not-installed');
  assert.deepEqual(absentBoard.stuck.missing, ['P']);
  assert.throws(() => swapPacket(design, { start: ['S'], board: 'plate' }), /当前不在装/);

  const keepMissing = planSwap(design, { start: new Set(['S', 'P']), board: 'plate', keep: ['B', 'S'] });
  assert.equal(keepMissing.solved, false);
  assert.equal(keepMissing.stuck.code, 'keep-not-installed');
  assert.deepEqual(keepMissing.stuck.missingKeep, ['B']);

  assert.throws(() => planSwap(design, { start: allStand(), board: 'shelf', keep: ['S'] }), /换板接合/);
  assert.throws(() => planSwap(design, { start: allStand(), board: 'ghost' }), /换板构件不存在/);
  assert.throws(() => planSwap(design, { start: allStand(), board: 'plate', goal: ['NOPE'] }), /结束在位接合不存在/);
});

test('mutual blocking is diagnosed as a cycle when no joint is protected', () => {
  const design = example('mutual');
  const start = new Set(['B', 'S']);

  const byDefault = planSwap(design, { start, board: 'shelf' });
  assert.equal(byDefault.solved, false);
  assert.equal(byDefault.stuck.code, 'protected-block');
  assert.deepEqual(byDefault.stuck.pinned, ['B']);

  const open = planSwap(design, { start, board: 'shelf', keep: [] });
  assert.equal(open.solved, false);
  assert.equal(open.stuck.code, 'mutual-block');
  assert.deepEqual(open.stuck.cycles[0], ['B', 'S']);
  assert.match(describeSwapStuck(design, open.stuck), /互相占用/);
});

test('the dedicated swap example has a blocked default and a four-step helper-cycle route', () => {
  const design = example('swap');
  const start = new Set(['T', 'K', 'L']);

  const blocked = planSwap(design, { start, board: 'panel' });
  assert.equal(blocked.solved, false);
  assert.equal(blocked.stuck.code, 'protected-block');
  assert.deepEqual(blocked.stuck.pinned, ['K']);

  const result = planSwap(design, { start, board: 'panel', keep: ['L'] });
  assert.equal(result.solved, true);
  assert.deepEqual(result.steps.map(s => [s.joint, s.kind]), [
    ['K', 'remove'], ['T', 'remove'], ['T', 'insert'], ['K', 'insert'],
  ]);
  assert.deepEqual(result.roles.helpers, ['K']);
  assertPathVerified(design, result, start);

  const order = swapPacket(design, { start: ['T', 'K', 'L'], board: 'panel', keep: ['L'] });
  assert.match(order.text, /展期换板/);
  assert.match(order.text, /换板对象：主题展板 \[panel\]/);
  assert.match(order.text, /全程不能松的接合（保位/);
  assert.match(order.text, /\[L\] 展签入压条/);
  assert.match(order.text, /结束时必须在位/);
  assert.match(order.text, /主题展板 \[panel\]、封口压条 \[batten\]/);
});

test('planner feasibility agrees with an independent phase enumerator over masks and keep sets', () => {
  const design = example('stand');
  design.joints.push({
    id: 'X', name: '辅助销', fixed: 'upright', moving: 'plate', direction: 'E',
    requires: ['S'], blocks: ['P'],
  });
  const jointIds = design.joints.map(j => j.id); // B,S,P,X

  function brute(startSet, board, keepInput, goalInput) {
    const swap = new Set(design.joints.filter(j => j.fixed === board || j.moving === board).map(j => j.id));
    const keep = new Set(keepInput ?? jointIds.filter(id => !swap.has(id)));
    const goal = new Set(goalInput ?? jointIds);
    for (const id of [...keep, ...swap]) goal.add(id);
    if (startSet.size === 0) return false;
    if ([...swap].some(id => !startSet.has(id))) return false;
    if ([...keep].some(id => !startSet.has(id))) return false;
    const seen = new Set();
    function dfs(installed, phase) {
      if (phase === 1 && [...goal].every(id => installed.has(id))) return true;
      const key = [...installed].sort().join('|') + '#' + phase;
      if (seen.has(key)) return false;
      seen.add(key);
      for (const joint of design.joints) {
        const has = installed.has(joint.id);
        if (has && keep.has(joint.id)) continue;
        const kind = has ? 'remove' : 'insert';
        if (!inspectMove(design, installed, { joint: joint.id, kind }).ok) continue;
        const next = new Set(installed);
        if (kind === 'insert') next.add(joint.id); else next.delete(joint.id);
        let nextPhase = phase;
        if (phase === 0 && [...swap].every(id => !next.has(id))) nextPhase = 1;
        if (dfs(next, nextPhase)) return true;
      }
      return false;
    }
    return dfs(new Set(startSet), 0);
  }

  const keepVariants = [null, [], ['B'], ['S'], ['B', 'S']];
  let compared = 0;
  for (let mask = 0; mask < 16; mask++) {
    const start = new Set(jointIds.filter((_, i) => mask & (1 << i)));
    for (const keep of keepVariants) {
      for (const goal of [null, ['B', 'S', 'P', 'X'], ['S', 'P', 'X']]) {
        const request = { start, board: 'plate', ...(keep !== null ? { keep } : {}), ...(goal ? { goal } : {}) };
        const result = planSwap(design, request);
        const expected = brute(start, 'plate', keep, goal);
        assert.equal(result.solved, expected,
          'mask=' + mask + ' keep=' + JSON.stringify(keep) + ' goal=' + JSON.stringify(goal));
        compared++;
        if (result.solved) assertPathVerified(design, result, start);
        else assert.throws(() => swapPacket(design, request), /换板路径|散件|在装|保位|互挡|开口/);
      }
    }
  }
  assert.ok(compared > 200, 'enumeration actually ran many cases');
});
