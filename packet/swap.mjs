import { requireDesign } from '../design/model.mjs';
import { actionLabel } from '../rules/moves.mjs';
import { describeSwapStuck, planSwap } from '../search/swap.mjs';
import { replay } from './files.mjs';

// 换板单：与 packet/files.mjs 的整套《榫接工序》相互独立。
// 只能由 planSwap 从排练当前在装状态找到的路径签发；
// 规划失败（含散件起点）时 swapPacket 直接抛错，绝不把从散件开始的工序发成换板单。

export function buildSwapOrder(design, request) {
  requireDesign(design);
  const result = planSwap(design, request);
  if (!result.solved) return { solved: false, result, text: null, steps: [] };

  // 输出前用与导出工序相同的 replay 通道逐步复验。
  const actions = result.steps.map(step => ({ joint: step.joint, kind: step.kind }));
  const verified = replay(design, actions, new Set(result.request.start));
  if (verified.steps.length !== result.steps.length) {
    throw new Error('换板单复验步数与规划结果不一致');
  }
  for (const keepId of result.request.keep) {
    if (!result.request.start.includes(keepId)) throw new Error('保位接合起点未在位：' + keepId);
    for (const step of verified.steps) {
      if (!step.installed.includes(keepId)) throw new Error('保位接合在第 ' + verified.steps.indexOf(step) + ' 步松开：' + keepId);
    }
  }

  const text = swapOrderText(design, result, verified);
  return { solved: true, result, steps: verified.steps, text };
}

export function swapPacket(design, request) {
  const order = buildSwapOrder(design, request);
  if (!order.solved) {
    throw new Error(describeSwapStuck(design, order.result.stuck));
  }
  return { ...order.result, orderSteps: order.steps, text: order.text };
}

function stepLine(design, step, index) {
  return (index + 1) + '. [' + step.joint + '] ' +
    actionLabel(design, step) + '。操作后已接合：' + (step.installed.join('、') || '无') + '。';
}

export function swapOrderText(design, result, verified) {
  const req = result.request;
  const jointName = id => design.joints.find(j => j.id === id)?.name ?? id;
  const board = req.board ? design.parts.find(p => p.id === req.board.id) : null;
  const detachCount = result.phases.detach.length;
  const detachSteps = verified.steps.slice(0, detachCount);
  const seatSteps = verified.steps.slice(detachCount);

  const endPartIds = new Set();
  for (const id of req.goal) {
    const joint = design.joints.find(j => j.id === id);
    if (joint) { endPartIds.add(joint.fixed); endPartIds.add(joint.moving); }
  }
  const endBoards = design.parts.filter(p => endPartIds.has(p.id));
  const fmtRef = id => '[' + id + '] ' + jointName(id);
  const helperBack = result.roles.helpers.filter(id => result.final.includes(id));
  const helperAway = result.roles.helpers.filter(id => !result.final.includes(id));

  const lines = [
    design.name + ' / 展期换板单',
    '',
    '换板对象：' + (board ? board.name + ' [' + board.id + ']' : req.swapJoints.join('、')) +
      (req.replacement ? '；新板标识：' + req.replacement : ''),
    '起点（当前排练在装）：' + (req.start.length
      ? req.start.map(fmtRef).join('、')
      : '无（散件状态，不得签发换板单）'),
    '',
    '一、全程不能松的接合（保位，逐步核对）',
    ...(req.keep.length
      ? req.keep.map(id => '  · ' + fmtRef(id) + '：本单每一步操作后均须在位，禁止拔出')
      : ['  · 无指定保位接合：所有接合均可按开口规则临时拔让并装回']),
    '',
    '二、结束时必须在位',
    '  板：' + (endBoards.length ? endBoards.map(p => p.name + ' [' + p.id + ']').join('、') : '无'),
    '  接合：' + req.goal.map(fmtRef).join('、'),
    ...(helperBack.length
      ? ['  其中允许临时拔掉、本单内装回的挡路接合：' + helperBack.map(fmtRef).join('、')]
      : []),
    ...(helperAway.length
      ? ['  另有临时拔让、但不在本次结束在位要求中的接合（按目标清单不复位）：' + helperAway.map(fmtRef).join('、')]
      : []),
    '',
    '三、拆旧板（从当前在装状态开始：先让开挡路件，再脱开换板接合）',
    ...detachSteps.map((step, i) => stepLine(design, step, i)),
    '  拆板检查点：换板接合 ' + req.swapJoints.map(fmtRef).join('、') +
      (req.swapJoints.length > 1 ? ' 均已脱开，旧板离架。' : ' 已脱开，旧板离架。'),
    '',
    '四、装新板（沿用图纸冻结的开口条件与推入方向，按合法顺序复位）',
    ...seatSteps.map((step, i) => stepLine(design, step, i)),
    '',
    '五、完工核对',
    '  · 保位接合全程未松：' + (req.keep.length ? req.keep.map(fmtRef).join('、') : '无'),
    '  · 结束已接合清单：' + (verified.installed instanceof Set ? [...verified.installed].sort().join('、') : verified.installed.join('、')),
    '  · 与结束在位要求一致：' +
      (req.goal.every(id => verified.installed.has?.(id) ?? verified.installed.includes(id)) ? '是' : '否'),
    '',
    '说明：本换板单由换板规划器以排练当前在装状态为唯一起点，按图纸的先决/挡路开口规则逐动作复验生成；' +
      '它不是从散件开始的安装工序，散件装配请使用《' + design.name + ' / 榫接工序》。',
  ];
  return lines.join('\n');
}
