import { example } from '../design/examples.mjs';
import { limits, requireDesign } from '../design/model.mjs';
import { analyze } from '../search/plan.mjs';
import { planSwap } from '../search/swap.mjs';
import { begin, report, takeStep, undo } from '../run/rehearsal.mjs';
import { instructionPacket, readDesign, writeDesign } from '../packet/files.mjs';
import { swapPacket } from '../packet/swap.mjs';
import { obstacleLabel } from '../rules/moves.mjs';
import { canvasPoint, drawCanvas } from './canvas.mjs';
import { drawFields, optionList } from './forms.mjs';
import { showShop } from './shop.mjs';
import { drawPlan, drawRun } from './review.mjs';
import { drawSwap } from './swap.mjs';

const $ = id => document.getElementById(id);
const storageKey = 'joineryplan.design.v1';
const canvas = $('canvas');
let startupError = '';
let design = materialIdentity(loadDesign(), 'existing');
function materialIdentity(drawing, previous) {
  if (/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(drawing.shopId ?? '')) return drawing;
  return { ...drawing, shopId: previous ?? 'drawing-' + crypto.randomUUID() };
}
let selection = null;
let run = begin();
let plan = analyze(design);
let drag = null;

function freshSwapDraft(drawing) {
  const board = drawing.parts.find(p => p.name.includes('板'))?.id ??
    drawing.parts.at(-1)?.id ?? '';
  // keep/goal 为 null 时使用安全默认：保位＝换板构件之外的全部接合，结束＝全部接合。
  return { board, keep: null, goal: null, replacement: '' };
}
let swapDraft = freshSwapDraft(design);
let swapView = null;
let swapHighlight = null;

function loadDesign() {
  try {
    const stored = localStorage.getItem(storageKey);
    return stored ? readDesign(stored) : example('stand');
  } catch {
    startupError = '浏览器保存的图纸无法读取，已打开示例。';
    return example('stand');
  }
}

function tell(message, error = false) {
  $('notice').textContent = message;
  $('notice').classList.toggle('error', error);
}

function commit(create, selected = null) {
  try {
    const proposal = requireDesign(create());
    const candidate = materialIdentity(proposal, design.shopId);
    plan = analyze(candidate);
    const hadProgress = run.history.length > 0;
    design = candidate;
    selection = selected;
    run = begin();
    swapDraft = freshSwapDraft(candidate);
    swapView = null;
    swapHighlight = null;
    try {
      localStorage.setItem(storageKey, writeDesign(design));
      tell(hadProgress ? '图纸已保存，排练已重开。' : '图纸已保存。');
    } catch {
      tell('当前图纸已更新，浏览器无法保存。可下载保留副本。', true);
    }
    render();
  } catch (error) {
    tell(error.message, true);
  }
}

function renderFields() {
  const choices = [
    ['', '在画布上选择或从列表选择'],
    ...design.parts.map(p => ['part:' + p.id, '构件 · ' + p.name + ' [' + p.id + ']']),
    ...design.joints.map(j => ['joint:' + j.id, '接合 · ' + j.name + ' [' + j.id + ']']),
  ];
  optionList($('inspect'), choices, selection?.id ? selection.kind + ':' + selection.id : '');
  drawFields($('fields'), design, selection, commit);
}

function renderRun() {
  drawCanvas(canvas, design, selection, run.installed, swapHighlight);
  const current = report(design, run);
  drawRun($('run'), design, run, current, action => {
    const next = takeStep(design, run, { joint: action.joint, kind: action.kind });
    if (!next.result.ok) return;
    run = next.run;
    renderRun();
    const changed = [...$('run').querySelectorAll('[data-move]')].find(btn => btn.dataset.move === action.joint);
    if (changed && !changed.disabled) changed.focus();
  });
  $('undo').disabled = !run.history.length;
  $('reset').disabled = !run.history.length;
  renderSwap();
}

function buildSwapRequest() {
  const board = swapDraft.board;
  const swapJoints = design.joints
    .filter(j => j.fixed === board || j.moving === board)
    .map(j => j.id);
  const allIds = design.joints.map(j => j.id);
  const keep = swapDraft.keep === null
    ? allIds.filter(id => !swapJoints.includes(id))
    : swapDraft.keep.filter(id => !swapJoints.includes(id));
  const goal = swapDraft.goal === null ? [...allIds] : [...swapDraft.goal];
  return { start: run.installed, board, keep, goal, replacement: swapDraft.replacement };
}

function swapHandlers() {
  return {
    board(value) {
      swapDraft.board = value;
      swapDraft.keep = null;
      swapDraft.goal = null;
      renderSwap();
    },
    replacement(value) {
      swapDraft.replacement = value;
    },
    syncChecks(kind) {
      const attr = kind === 'keep' ? 'data-swap-keep' : 'data-swap-goal';
      const ids = [...$('swap-panel').querySelectorAll('input[' + attr + ']')]
        .filter(input => input.checked && !input.disabled)
        .map(input => input.getAttribute(attr));
      swapDraft[kind] = ids;
      renderSwap();
    },
    fill() {
      fillRehearsalToAll();
    },
    export() {
      downloadSwapOrder();
    },
  };
}

function renderSwap() {
  const panel = $('swap-panel');
  const badge = $('swap-badge');
  if (!panel || !badge) return;
  const canFill = plan.solved && run.installed.size < design.joints.length;
  if (!design.joints.length) {
    swapView = null;
    swapHighlight = null;
    drawSwap(panel, badge, design, run, swapDraft, { canFill }, swapHandlers());
    $('swap-download').disabled = true;
    return;
  }
  const request = buildSwapRequest();
  let result;
  try {
    result = planSwap(design, request);
  } catch (error) {
    swapView = { error: error.message, canFill };
    swapHighlight = null;
    drawSwap(panel, badge, design, run, swapDraft, swapView, swapHandlers());
    $('swap-download').disabled = true;
    return;
  }
  swapView = { request, result, canFill };
  swapHighlight = result.solved
    ? { keep: new Set(result.roles.keep), swap: new Set(result.roles.swap) }
    : null;
  drawSwap(panel, badge, design, run, swapDraft, swapView, swapHandlers());
  $('swap-download').disabled = !result.solved;
  drawCanvas(canvas, design, selection, run.installed, swapHighlight);
}

function fillRehearsalToAll() {
  if (!plan.solved) {
    tell('当前图纸没有从散件装齐的可行顺序，请在手动排练中按开口规则操作。', true);
    return;
  }
  let nextRun = run;
  for (const jointId of plan.steps) {
    if (nextRun.installed.has(jointId)) continue;
    const next = takeStep(design, nextRun, { joint: jointId, kind: 'insert' });
    if (!next.result.ok) {
      const why = next.result.obstacles.map(o => obstacleLabel(design, o)).join('，');
      run = nextRun;
      tell('装齐过程在接合 ' + jointId + ' 受阻：' + why + '。可撤销或手动拔出挡路件后再试。', true);
      renderRun();
      return;
    }
    nextRun = next.run;
  }
  run = nextRun;
  tell(run.installed.size === design.joints.length ? '排练已推进到全部接合在位，可据此规划换板。' : '已按可行顺序推进排练。');
  renderRun();
}

function downloadSwapOrder() {
  try {
    const order = swapPacket(design, buildSwapRequest());
    download(order.text, 'joineryplan-swap-' + (swapDraft.board || 'board') + '.txt', 'text/plain;charset=utf-8');
    tell('换板单已签发：以当前排练在装状态为起点，共 ' + order.orderSteps.length + ' 步，已逐动作复验。');
  } catch (error) {
    tell(error.message, true);
    renderSwap();
  }
}

function render() {
  $('title').textContent = design.name;
  $('summary').textContent = design.parts.length + ' 个构件 · ' + design.joints.length + ' 道接合';
  $('rename').elements.name.value = design.name;
  $('download').disabled = !design.joints.length || !plan.solved;
  $('new-part').disabled = design.parts.length >= limits.parts;
  $('new-joint').disabled = design.parts.length < 2 || design.joints.length >= limits.joints;
  renderFields();
  drawPlan($('plan'), $('plan-badge'), design, plan);
  renderRun();
}

function select(value) {
  selection = value;
  renderFields();
  drawCanvas(canvas, design, selection, run.installed);
}

function download(text, filename, type) {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

$('load-example').onclick = () => commit(() => materialIdentity(example($('sample').value), 'sample-' + $('sample').value));
$('new-part').onclick = () => {
  select({ kind: 'part' });
  $('fields').querySelector('input').focus();
};
$('new-joint').onclick = () => {
  select({ kind: 'joint' });
  $('fields').querySelector('input').focus();
};
$('inspect').onchange = event => {
  const [kind, id] = event.target.value.split(':');
  select(id ? { kind, id } : null);
};
$('rename').onsubmit = event => {
  event.preventDefault();
  commit(() => ({ ...design, name: $('rename').elements.name.value.trim() }), selection);
};
$('undo').onclick = () => {
  run = undo(run);
  tell('已撤销一步。');
  renderRun();
};
$('reset').onclick = () => {
  run = begin();
  tell('已从散件重开排练。');
  renderRun();
};

$('open').onclick = () => $('import').click();
$('import').onchange = async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  try {
    const raw = await file.text();
    commit(() => materialIdentity(readDesign(raw)));
  } catch {
    tell('无法读取该图纸文件。', true);
  }
};
$('shop').onclick = () => showShop($('shop-desk'), design);
$('save').onclick = () => download(writeDesign(design), 'joineryplan.json', 'application/json');
$('download').onclick = () => {
  try {
    download(instructionPacket(design, plan.steps).text, 'joineryplan-steps.txt', 'text/plain;charset=utf-8');
  } catch (error) {
    tell(error.message, true);
  }
};
$('swap-download').onclick = downloadSwapOrder;

// 供自动化检查与控制台使用的稳定入口：始终以当前排练在装状态为起点。
window.joinery = {
  installed: () => [...run.installed],
  swapPlan: (overrides = {}) => planSwap(design, { start: run.installed, board: swapDraft.board, ...overrides }),
  swapOrder: (overrides = {}) => swapPacket(design, { start: run.installed, board: swapDraft.board, ...overrides }),
};

canvas.onpointerdown = event => {
  if (!event.isPrimary || event.button !== 0) return;
  const part = event.target.closest('[data-part]');
  if (!part) {
    const joint = event.target.closest('[data-joint]');
    if (joint) select({ kind: 'joint', id: joint.dataset.joint });
    return;
  }
  const active = design.parts.find(p => p.id === part.dataset.part);
  drag = { pointer: event.pointerId, active, start: canvasPoint(canvas, event), moved: false };
  canvas.setPointerCapture(event.pointerId);
};
function preview(event) {
  const point = canvasPoint(canvas, event);
  const { active, start } = drag;
  const x = Math.max(30, Math.min(730, active.x + point.x - start.x));
  const y = Math.max(30, Math.min(470, active.y + point.y - start.y));
  return { ...design, parts: design.parts.map(p => p.id === active.id ? { ...p, x, y } : p) };
}
canvas.onpointermove = event => {
  if (!drag || event.pointerId !== drag.pointer) return;
  const point = canvasPoint(canvas, event);
  drag.moved ||= Math.hypot(point.x - drag.start.x, point.y - drag.start.y) >= 3;
  if (drag.moved) drawCanvas(canvas, preview(event), { kind: 'part', id: drag.active.id }, run.installed);
};
canvas.onpointerup = event => {
  if (!drag || event.pointerId !== drag.pointer) return;
  const picked = { kind: 'part', id: drag.active.id };
  const candidate = drag.moved ? preview(event) : null;
  drag = null;
  if (candidate) commit(() => candidate, picked);
  else select(picked);
};
canvas.onpointercancel = event => {
  if (!drag || event.pointerId !== drag.pointer) return;
  drag = null;
  drawCanvas(canvas, design, selection, run.installed);
};

render();
if (startupError) tell(startupError, true);
