import { applyMove, jointObstacles, obstacleLabel } from '../rules/moves.mjs';

// 换板规划（展期临时换板）。
//
// 与 search/plan.mjs 的区别：
// - 起点是排练当前的“在装状态”，而不是空集合；
// - 状态图允许推入与拔出两个方向（挡路件可以先拔掉再装回）；
// - keep 中的接合在任何一步都不允许拔出（“全程不能松”）；
// - 路径必须经过“换板构件的全部接合均已脱开”的拆板检查点，
//   然后才允许走向 goal（结束时必须在位的接合）；
// - 找不到路径时返回结构化卡住原因，而不是回退到从散件出发的路线。

export function planSwap(design, startOrRequest = {}, maybeOptions = {}) {
  const request = startOrRequest instanceof Set || Array.isArray(startOrRequest)
    ? { start: startOrRequest, ...maybeOptions }
    : startOrRequest ?? {};
  const ctx = normalize(design, request);
  if (ctx.error) return failure(ctx, ctx.error);

  const { entries, byId, bitOf, allMask, startMask, swapMask, keepMask, goalMask } = ctx;
  const startIds = entries.filter(e => startMask & e.bit).map(e => e.id);

  // —— 起点语义核对：换板必须从“旧板在架、保位接合在位”的在装状态发起 ——
  if (startIds.length === 0) {
    return failure(ctx, {
      code: 'loose-start', phase: 'precheck',
      message: '当前排练从散件开始，没有任何接合在装。',
    });
  }
  const missingSwap = ctx.swapIds.filter(id => !(startMask & bitOf.get(id)));
  if (missingSwap.length) {
    return failure(ctx, {
      code: 'board-not-installed', phase: 'precheck',
      board: ctx.board ? { id: ctx.board.id, name: ctx.board.name } : null,
      missing: missingSwap,
    });
  }
  const missingKeep = ctx.keepIds.filter(id => !(startMask & bitOf.get(id)));
  if (missingKeep.length) {
    return failure(ctx, { code: 'keep-not-installed', phase: 'precheck', missingKeep });
  }

  // —— 阶段一：拆旧板，到达“换板接合全部脱开”的最近可达状态 ——
  const detach = search(startMask, entries, keepMask, mask => (mask & swapMask) === 0);
  if (!detach.found) {
    const stuck = diagnose({
      phase: 'detach', design, entries, byId, bitOf,
      visited: detach.visited, frontier: startMask, targetMask: swapMask,
      startMask, keepIds: ctx.keepIds, keepMask,
    });
    return failure(ctx, stuck);
  }

  const checkpointMask = detach.end;
  const detachActions = detach.actions;

  // —— 阶段二：装新板，从拆板检查点走向“结束必须在位”集合（允许另有未要求的接合在位）——
  const seat = search(checkpointMask, entries, keepMask, mask => (mask & goalMask) === goalMask);
  if (!seat.found) {
    const stuck = diagnose({
      phase: 'seat', design, entries, byId, bitOf,
      visited: seat.visited, frontier: checkpointMask, targetMask: goalMask,
      startMask, keepIds: ctx.keepIds, keepMask,
    });
    return failure(ctx, stuck);
  }
  const actions = [...detachActions, ...seat.actions];

  // 用生产规则逐动作复验并补全方向与每步后清单；任何越界都视为规划缺陷。
  const verified = enrich(design, new Set(startIds), actions);
  const steps = verified.steps;
  const detachCount = detachActions.length;
  const finalIds = steps.at(-1)?.after ?? startIds;
  if (!ctx.goalIds.every(id => finalIds.includes(id))) {
    throw new Error('换板路径复验后未达到结束在位要求');
  }

  const swapSet = new Set(ctx.swapIds);
  const keepSet = new Set(ctx.keepIds);
  const helpers = [...new Set(steps
    .filter(step => step.kind === 'remove' && !swapSet.has(step.joint) && !keepSet.has(step.joint))
    .map(step => step.joint))];

  return {
    solved: true,
    orderable: true,
    code: 'ok',
    message: '已找到从当前在装状态出发的换板路径。',
    request: publicRequest(ctx, startIds),
    phases: {
      detach: steps.slice(0, detachCount),
      seat: steps.slice(detachCount),
    },
    steps,
    checkpoint: steps[detachCount - 1]?.after ?? startIds,
    final: finalIds,
    roles: { keep: [...ctx.keepIds], swap: [...ctx.swapIds], helpers },
    stuck: null,
  };
}

// 语义别名：与 analyze(design, installed) 的命名习惯保持一致。
export const analyzeSwap = planSwap;

function normalize(design, request) {
  const joints = Array.isArray(design?.joints) ? design.joints : [];
  const parts = Array.isArray(design?.parts) ? design.parts : [];
  const byId = new Map(joints.map(j => [j.id, j]));
  const partById = new Map(parts.map(p => [p.id, p]));
  const bitOf = new Map(joints.map((j, i) => [j.id, 1 << i]));
  const maskOf = ids => [...new Set(ids)].reduce((mask, id) => {
    if (!bitOf.has(id)) throw new Error('换板请求引用了图纸中不存在的接合：' + id);
    return mask | bitOf.get(id);
  }, 0);

  const startInput = request.start ?? request.installed ?? [];
  const startIds = [...(startInput instanceof Set ? startInput : new Set(startInput))];
  for (const id of startIds) {
    if (!bitOf.has(id)) throw new Error('当前在装状态引用了图纸中不存在的接合：' + id);
  }

  const board = request.board ? partById.get(request.board) ?? null : null;
  if (request.board && !board) throw new Error('换板构件不存在：' + request.board);

  let swapIds = request.swapJoints ?? request.targetJoints ?? null;
  if (swapIds == null) {
    if (!board) throw new Error('请指定要更换的板（board）或其换板接合（swapJoints）');
    swapIds = joints.filter(j => j.fixed === board.id || j.moving === board.id).map(j => j.id);
  }
  swapIds = [...new Set(swapIds)];
  if (!swapIds.length) {
    throw new Error(board ? '构件「' + board.name + '」还没有任何接合，无法规划换板' : '换板接合列表为空');
  }
  for (const id of swapIds) if (!bitOf.has(id)) throw new Error('换板接合不存在：' + id);

  const allIds = joints.map(j => j.id);
  const keepIds = request.keep == null
    ? allIds.filter(id => !swapIds.includes(id))
    : [...new Set(request.keep)];
  for (const id of keepIds) {
    if (!bitOf.has(id)) throw new Error('保位接合不存在：' + id);
    if (swapIds.includes(id)) {
      throw new Error('接合「' + byId.get(id).name + '」是换板接合，拆旧板时必须松开，不能同时标记为全程保位');
    }
  }

  const goalIds = request.goal == null ? [...allIds] : [...new Set(request.goal)];
  for (const id of goalIds) if (!bitOf.has(id)) throw new Error('结束在位接合不存在：' + id);
  // 保位接合与换板接合按定义必须在结束时在位。
  for (const id of [...keepIds, ...swapIds]) {
    if (!goalIds.includes(id)) goalIds.push(id);
  }

  const entries = joints.map((joint, i) => ({
    joint, id: joint.id, bit: 1 << i,
    requires: maskOf(joint.requires ?? []),
    blocks: maskOf(joint.blocks ?? []),
  }));
  const allMask = joints.length ? (1 << joints.length) - 1 : 0;

  return {
    error: null, design, joints, parts, byId, partById, bitOf, entries, allMask,
    replacement: typeof request.replacement === 'string' ? request.replacement : '',
    startMask: maskOf(startIds),
    swapMask: maskOf(swapIds),
    keepMask: maskOf(keepIds),
    goalMask: maskOf(goalIds),
    board, swapIds, keepIds, goalIds,
  };
}

function openingOk(mask, entry) {
  // 两向共享同一操作开口条件；本接合不可能引用自己，
  // 所以 mask 是否含本接合位不影响 requires/blocks 判定。
  return (mask & entry.requires) === entry.requires && (mask & entry.blocks) === 0;
}

function allowedNeighbors(mask, entries, keepMask) {
  const neighbors = [];
  for (const entry of entries) {
    const present = (mask & entry.bit) !== 0;
    if (present) {
      if (mask & keepMask & entry.bit) continue; // 保位接合：任何一步都不得拔出
      if (!openingOk(mask, entry)) continue;
      neighbors.push({ next: mask ^ entry.bit, action: { joint: entry.id, kind: 'remove' } });
    } else if (openingOk(mask, entry)) {
      neighbors.push({ next: mask | entry.bit, action: { joint: entry.id, kind: 'insert' } });
    }
  }
  return neighbors;
}

// 确定性 BFS：邻居按图纸接合顺序生成，返回最短路径与完整可达分量。
function search(startMask, entries, keepMask, isGoal) {
  const parent = new Map([[startMask, null]]);
  const order = [startMask];
  if (isGoal(startMask)) return { found: true, actions: [], end: startMask, visited: new Set(order) };
  for (let head = 0; head < order.length; head++) {
    const mask = order[head];
    for (const { next, action } of allowedNeighbors(mask, entries, keepMask)) {
      if (parent.has(next)) continue;
      parent.set(next, { from: mask, action });
      order.push(next);
      if (isGoal(next)) {
        const actions = [];
        let cur = next;
        while (parent.get(cur)) {
          const link = parent.get(cur);
          actions.unshift(link.action);
          cur = link.from;
        }
        return { found: true, actions, end: next, visited: new Set(order) };
      }
    }
  }
  return { found: false, actions: null, end: null, visited: new Set(order) };
}

function enrich(design, startSet, actions) {
  let installed = new Set(startSet);
  const steps = [];
  for (const action of actions) {
    const result = applyMove(design, installed, action);
    if (!result.ok) {
      const why = result.obstacles.map(o => obstacleLabel(design, o)).join('，');
      throw new Error('换板步骤越过开口限制：' + action.kind + ' ' + action.joint + '（' + why + '）');
    }
    installed = result.installed;
    steps.push({
      joint: action.joint, kind: action.kind, direction: result.direction,
      after: [...installed].sort(),
    });
  }
  return { steps, installed };
}

function maskToIds(mask, entries) {
  return entries.filter(e => mask & e.bit).map(e => e.id);
}

function canToggle(visited, id, entries, keepMask, kind) {
  const entry = entries.find(e => e.id === id);
  if (!entry) return false;
  for (const mask of visited) {
    const present = (mask & entry.bit) !== 0;
    if (kind === 'remove') {
      if (!present || (mask & keepMask & entry.bit)) continue;
      if (openingOk(mask, entry)) return true;
    } else if (!present && openingOk(mask, entry)) {
      return true;
    }
  }
  return false;
}

function detectCycles(frontier, entries, byId) {
  //  frontier 状态下，已在位接合 j 的拔出被哪些已在位接合占道 → 有向边 j→o。
  const installed = new Set(maskToIds(frontier, entries));
  const graph = new Map();
  for (const id of installed) {
    const joint = byId.get(id);
    const edges = jointObstacles(joint, installed)
      .filter(o => o.kind === 'blocked')
      .map(o => o.id)
      .filter(oid => installed.has(oid));
    graph.set(id, edges);
  }
  const cycles = [];
  const state = new Map(); // 0=未访 1=在栈 2=完成
  const stack = [];
  function dfs(id) {
    state.set(id, 1);
    stack.push(id);
    for (const next of graph.get(id) ?? []) {
      if (state.get(next) === 1) {
        const at = stack.indexOf(next);
        cycles.push([...stack.slice(at), next]);
      } else if (!state.has(next)) {
        dfs(next);
      }
    }
    stack.pop();
    state.set(id, 2);
  }
  for (const id of graph.keys()) if (!state.has(id)) dfs(id);
  return cycles;
}

function diagnose({ phase, design, entries, byId, bitOf, visited, frontier, targetMask, keepIds, keepMask }) {
  // 在可达分量中选最接近阶段目标的状态作为“卡住现场”。
  let best = frontier;
  let bestScore = phase === 'detach'
    ? popcount(frontier & targetMask)
    : popcount(targetMask & ~frontier);
  for (const mask of visited) {
    const score = phase === 'detach' ? popcount(mask & targetMask) : popcount(targetMask & ~mask);
    if (score < bestScore) { bestScore = score; best = mask; }
  }
  const atIds = maskToIds(best, entries);
  const installedSet = new Set(atIds);
  const targetIds = entries.filter(e => targetMask & e.bit).map(e => e.id)
    .filter(id => phase === 'detach' ? best & bitOf.get(id) : !(best & bitOf.get(id)));

  const walls = targetIds.map(id => {
    const joint = byId.get(id);
    return {
      joint: id,
      name: joint.name,
      phase,
      action: phase === 'detach' ? 'remove' : 'insert',
      at: atIds,
      obstacles: jointObstacles(joint, installedSet).map(o => ({ ...o })),
    };
  });

  const pinned = new Set();
  const obstacleNotes = [];
  for (const wall of walls) {
    for (const obstacle of wall.obstacles) {
      if (obstacle.kind === 'blocked' && keepIds.includes(obstacle.id)) pinned.add(obstacle.id);
      obstacleNotes.push({
        ...obstacle,
        pinned: keepIds.includes(obstacle.id),
        clearable: obstacle.kind === 'blocked'
          ? !keepIds.includes(obstacle.id) && canToggle(visited, obstacle.id, entries, keepMask, 'remove')
          : canToggle(visited, obstacle.id, entries, keepMask, 'insert'),
      });
    }
  }

  const cycles = phase === 'detach' ? detectCycles(best, entries, byId) : [];
  const touchesWall = ring => ring.some(id => targetIds.includes(id));
  const wallCycles = cycles.filter(touchesWall).map(ring => ring.slice(0, -1));

  let code = 'opening-deadlock';
  if (pinned.size) code = 'protected-block';
  else if (wallCycles.length) code = 'mutual-block';

  return {
    code, phase,
    frontier: atIds,
    walls,
    obstacles: obstacleNotes,
    pinned: [...pinned],
    cycles: wallCycles,
    reachableStates: visited.size,
  };
}

function failure(ctx, stuck) {
  return {
    solved: false,
    orderable: false,
    code: stuck.code,
    message: null,
    request: publicRequest(ctx, ctx.startMask != null ? maskToIds(ctx.startMask, ctx.entries) : []),
    phases: { detach: [], seat: [] },
    steps: [],
    checkpoint: [],
    final: [],
    roles: { keep: [...ctx.keepIds], swap: [...ctx.swapIds], helpers: [] },
    stuck,
  };
}

function publicRequest(ctx, startIds) {
  return {
    board: ctx.board ? { id: ctx.board.id, name: ctx.board.name } : null,
    replacement: ctx.replacement ?? '',
    start: startIds,
    keep: [...ctx.keepIds],
    swapJoints: [...ctx.swapIds],
    goal: [...ctx.goalIds],
  };
}

function popcount(mask) {
  let n = 0;
  while (mask) { mask &= mask - 1; n++; }
  return n;
}

// 把结构化卡住原因翻译成可直接展示/写入单据的中文说明。
export function describeSwapStuck(design, stuck) {
  if (!stuck) return '找不到符合目标的换板路径。';
  const jointName = id => design.joints.find(j => j.id === id)?.name ?? id;
  const boardName = stuck.board?.name ?? '';
  switch (stuck.code) {
    case 'loose-start':
      return '当前排练从散件开始，没有任何接合在装。换板单必须以现场当前在装状态为起点；' +
        '请先在手动排练中装齐在装框架，再规划换板。从散件开始的安装请使用「导出拆装工序」，不能发成换板单。';
    case 'board-not-installed': {
      const missing = (stuck.missing ?? []).map(id => '「' + jointName(id) + '」[' + id + ']').join('、');
      return '换板构件「' + boardName + '」当前不在装：它的换板接合 ' + missing +
        ' 尚未接合，旧板不在框架上，无法从当前在装状态换板。请先在排练中装回旧板，或改选当前在装的板。';
    }
    case 'keep-not-installed': {
      const ids = (stuck.missingKeep ?? []).map(id => '「' + jointName(id) + '」[' + id + ']').join('、');
      return '保位接合 ' + ids + ' 在当前在装状态中尚未接合；它们被要求全程不能松，必须此刻已在位。' +
        '请先在手动排练中装齐，或取消这些接合的保位标记。';
    }
    case 'protected-block': {
      const sentences = (stuck.walls ?? []).map(wall => {
        const pinnedWalls = wall.obstacles.filter(o => o.kind === 'blocked' && stuck.pinned?.includes(o.id));
        const blockers = pinnedWalls.map(o => '「' + jointName(o.id) + '」[' + o.id + ']').join('、');
        const verb = wall.action === 'remove' ? '拔出' : '推入';
        return '接合「' + wall.name + '」[' + wall.joint + ']' + verb +
          '的开口被全程保位的 ' + blockers + ' 占用，而保位接合不允许松开，开口无法让开';
      });
      return '找不到符合目标的换板路径：' + sentences.join('；') +
        '。可在换板设置中取消挡住开口的保位接合标记，明确允许先拔掉挡路件、换板后再装回；' +
        '若该接合确属不能拆的框架，则在当前保位要求下不存在换板路径。';
    }
    case 'mutual-block': {
      const ring = (stuck.cycles?.[0] ?? []).map(id => '「' + jointName(id) + '」[' + id + ']').join(' ↔ ');
      return '找不到符合目标的换板路径：接合 ' + ring +
        ' 互相占用彼此的开口，任一拔出都会被另一道接合的挡路条件拦住；' +
        '可达状态内没有可先让开的顺序，形成互挡死锁。需要调整图纸的先决/挡路规则，或明确允许松开其中一道接合。';
    }
    case 'opening-deadlock': {
      const sentences = (stuck.walls ?? []).map(wall =>
        '「' + wall.name + '」[' + wall.joint + ']：' +
        wall.obstacles.map(o => obstacleLabel(design, o)).join('，'));
      return '找不到符合目标的换板路径，在可达状态中最接近目标的位置仍有实际开口限制：' +
        sentences.join('；') + '。所有允许的走法都无法在不违反先决/挡路规则的情况下完成拆板与复位。';
    }
    default:
      return stuck.message ?? '找不到符合目标的换板路径。';
  }
}
