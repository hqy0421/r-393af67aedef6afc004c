import { actionLabel, obstacleLabel } from '../rules/moves.mjs';
import { describeSwapStuck } from '../search/swap.mjs';
import { node, optionList } from './forms.mjs';

// 换板规划卡片：控件状态由 app.mjs 持有（swapDraft），本模块只负责渲染与事件回传。

export function drawSwap(root, badge, design, run, draft, view, handlers) {
  root.replaceChildren();
  badge.classList.remove('blocked');

  if (!design.joints.length) {
    badge.textContent = '等待接合';
    badge.classList.add('blocked');
    root.append(node('p', '先在图纸中添加构件与接合，并在手动排练中形成当前在装状态，即可规划换板。', { class: 'muted' }));
    return;
  }

  if (view.error) {
    badge.textContent = '请求无效';
    badge.classList.add('blocked');
  } else if (view.result?.solved) {
    badge.textContent = '可换板 · ' + view.result.steps.length + ' 步';
  } else {
    badge.textContent = '换板受阻';
    badge.classList.add('blocked');
  }

  const swapIds = new Set(design.joints
    .filter(j => j.fixed === draft.board || j.moving === draft.board)
    .map(j => j.id));

  root.append(renderStateLine(design, run));
  root.append(renderControls(design, draft, swapIds, view, handlers));

  const resultBox = node('div', null, { class: 'swap-result', 'data-swap-result': '' });
  root.append(resultBox);

  if (view.error) {
    resultBox.append(node('p', view.error, { class: 'warn' }));
    return;
  }
  const result = view.result;
  if (!result.solved) {
    renderStuck(resultBox, design, result);
    return;
  }
  renderSolved(resultBox, design, result, handlers);
}

function renderStateLine(design, run) {
  const installed = design.joints.filter(j => run.installed.has(j.id));
  const line = node('p', null, { class: 'swap-state' });
  line.append('当前排练在装：');
  line.append(node('strong', installed.length + ' / ' + design.joints.length));
  line.append('　');
  line.append(node('span', installed.length
    ? installed.map(j => j.name + ' [' + j.id + ']').join('、')
    : '散件状态（无接合在装）', { class: installed.length ? '' : 'warn' }));
  return line;
}

function renderControls(design, draft, swapIds, view, handlers) {
  const box = node('div', null, { class: 'swap-controls' });

  const boardField = node('label', null, { class: 'swap-field' });
  boardField.append('换板构件（展期要换下的板）');
  const boardSelect = optionList(
    node('select', null, { 'data-swap-board': '' }),
    design.parts.map(p => [p.id, p.name + ' [' + p.id + ']']),
    draft.board,
  );
  boardSelect.addEventListener('change', () => handlers.board(boardSelect.value));
  boardField.append(boardSelect);
  box.append(boardField);

  const newField = node('label', null, { class: 'swap-field' });
  newField.append('新板标识（选填，写入换板单）');
  const newInput = node('input', null, {
    name: 'swap-new', maxlength: '60', placeholder: '例如：2026-12 展期替换板 A', 'data-swap-new': '',
  });
  newInput.value = draft.replacement ?? '';
  newInput.addEventListener('input', () => handlers.replacement(newInput.value));
  newField.append(newInput);
  box.append(newField);

  box.append(renderCheckFieldset({
    legend: '全程不能松的接合（保位；默认＝换板构件之外的全部接合）',
    attr: 'data-swap-keep',
    joints: design.joints,
    isChecked: id => swapIds.has(id) ? false : (draft.keep === null ? true : draft.keep.includes(id)),
    isDisabled: id => swapIds.has(id),
    note: id => swapIds.has(id) ? '换板接合，拆旧板时必须松开' : '',
    onChange: () => handlers.syncChecks('keep'),
  }));

  const requiredGoal = new Set([...(view.request?.keep ?? []), ...swapIds]);
  box.append(renderCheckFieldset({
    legend: '结束时必须在位的接合（保位与换板接合按定义强制在位）',
    attr: 'data-swap-goal',
    joints: design.joints,
    isChecked: id => requiredGoal.has(id) || (draft.goal === null ? true : draft.goal.includes(id)),
    isDisabled: id => requiredGoal.has(id),
    note: id => requiredGoal.has(id) ? '完工必须在位' : '',
    onChange: () => handlers.syncChecks('goal'),
  }));

  const actions = node('div', null, { class: 'tools swap-actions' });
  const fillBtn = node('button', '把排练装齐（按可行顺序）', { type: 'button', 'data-swap-fill': '' });
  fillBtn.disabled = !view.canFill;
  fillBtn.title = view.canFill ? '按全局校核的可行推入顺序把当前排练推进到全部接合在位' :
    '当前图纸没有从散件装齐的可行顺序，请在手动排练中操作';
  fillBtn.addEventListener('click', () => handlers.fill());
  const exportBtn = node('button', '签发并下载换板单', { type: 'button', class: 'primary', 'data-swap-export': '' });
  exportBtn.disabled = !view.result?.solved;
  exportBtn.addEventListener('click', () => handlers.export());
  actions.append(fillBtn, exportBtn);
  box.append(actions);
  return box;
}

function renderCheckFieldset({ legend, attr, joints, isChecked, isDisabled, note, onChange }) {
  const fieldset = node('fieldset', null, { class: 'swap-checks' });
  fieldset.append(node('legend', legend));
  for (const joint of joints) {
    const label = node('label', null, { class: 'swap-check' + (isDisabled(joint.id) ? ' is-locked' : '') });
    const input = node('input', null, { type: 'checkbox', [attr]: joint.id });
    input.checked = !!isChecked(joint.id);
    input.disabled = !!isDisabled(joint.id);
    input.addEventListener('change', onChange);
    label.append(input, joint.name + ' [' + joint.id + ']');
    const hint = note(joint.id);
    if (hint) label.append(node('small', hint, { class: 'muted' }));
    fieldset.append(label);
  }
  return fieldset;
}

function renderSolved(box, design, result, handlers) {
  const ok = node('p', null, { class: 'swap-ok' });
  ok.append('✓ 找到符合目标的换板路径：共 ' + result.steps.length + ' 步（拆旧板 ' +
    result.phases.detach.length + ' 步、装新板 ' + result.phases.seat.length +
    ' 步）。所有动作都通过同一套开口规则逐步复验，保位接合全程未拔出。');
  box.append(ok);

  box.append(node('h3', '点名：全程不能松的接合'));
  const chips = node('ul', null, { class: 'swap-chips' });
  if (!result.roles.keep.length) {
    chips.append(node('li', '无指定保位接合：本次所有接合都允许按开口规则临时拔让并装回。', { class: 'muted' }));
  }
  for (const id of result.roles.keep) {
    const joint = design.joints.find(j => j.id === id);
    const li = node('li', null, { class: 'swap-chip keep' });
    li.append(node('strong', '[' + id + '] ' + (joint?.name ?? id)));
    li.append(node('span', '全程在位 · 未松', { class: 'tag' }));
    chips.append(li);
  }
  box.append(chips);

  box.append(node('h3', '结束时哪些板和接合必须在位'));
  const endPartIds = new Set();
  for (const id of result.request.goal) {
    const joint = design.joints.find(j => j.id === id);
    if (joint) { endPartIds.add(joint.fixed); endPartIds.add(joint.moving); }
  }
  const boards = design.parts.filter(p => endPartIds.has(p.id));
  const boardLine = node('p');
  boardLine.append('板：');
  boardLine.append(node('strong', boards.map(p => p.name + ' [' + p.id + ']').join('、') || '无'));
  box.append(boardLine);
  const goalList = node('ul', null, { class: 'swap-goal-list' });
  for (const id of result.request.goal) {
    const joint = design.joints.find(j => j.id === id);
    const inFinal = result.final.includes(id);
    const li = node('li', null, { class: inFinal ? 'is-in' : 'is-missing' });
    li.append((inFinal ? '✓ ' : '✗ ') + '[' + id + '] ' + (joint?.name ?? id));
    goalList.append(li);
  }
  box.append(goalList);

  const helperBack = result.roles.helpers.filter(id => result.final.includes(id));
  const helperAway = result.roles.helpers.filter(id => !result.final.includes(id));
  if (helperBack.length || helperAway.length) {
    const helperBox = node('div', null, { class: 'swap-helpers' });
    const refText = ids => ids
      .map(id => '[' + id + '] ' + (design.joints.find(j => j.id === id)?.name ?? id)).join('、');
    if (helperBack.length) {
      const line = node('p');
      line.append('本次允许先拔掉、并已在单内装回的挡路件接合：');
      line.append(node('strong', refText(helperBack)));
      helperBox.append(line);
    }
    if (helperAway.length) {
      const line = node('p', null, { class: 'swap-helper-away' });
      line.append('为让开开口临时拔掉、但不在「结束时必须在位」清单内的接合：');
      line.append(node('strong', refText(helperAway)));
      line.append('；按当前结束目标不复位。若该挡路件也必须装回，请在上方「结束时必须在位」勾选它后重新规划。');
      helperBox.append(line);
    }
    box.append(helperBox);
  }

  box.append(node('h3', '一、拆旧板（当前在装状态 → 换板接合全部脱开）'));
  box.append(stepList(design, result.phases.detach));
  box.append(node('p', '拆板检查点：换板接合 ' + result.request.swapJoints.join('、') +
    ' 均已脱开、旧板离架；检查点仍在位接合：' + (result.checkpoint.join('、') || '无') + '。', { class: 'muted' }));

  box.append(node('h3', '二、装新板（同一开口条件，按合法顺序复位）'));
  box.append(stepList(design, result.phases.seat));

  const finish = node('p', null, { class: 'swap-finish muted' });
  finish.append('完工核对：结束清单 ' + result.final.join('、') +
    '，与要求在位的 ' + result.request.goal.join('、') + ' 一致；可点击右上角或下方按钮签发换板单。');
  box.append(finish);

  const actionsRow = node('div', null, { class: 'tools' });
  const again = node('button', '签发并下载换板单', { type: 'button', class: 'primary', 'data-swap-export-result': '' });
  again.addEventListener('click', () => handlers.export());
  actionsRow.append(again);
  box.append(actionsRow);
}

function renderStuck(box, design, result) {
  const stuck = result.stuck;
  box.append(node('p', describeSwapStuck(design, stuck), { class: 'warn swap-reason', role: 'alert' }));

  if (stuck.walls?.length) {
    box.append(node('h3', '卡住的开口现场'));
    const list = node('ul', null, { class: 'swap-walls' });
    for (const wall of stuck.walls) {
      const li = node('li');
      li.append(node('strong', '[' + wall.joint + '] ' + wall.name +
        '（' + (wall.action === 'remove' ? '拔出' : '推入') + '）：'));
      li.append(wall.obstacles.length
        ? wall.obstacles.map(o => obstacleLabel(design, o)).join('，')
        : '当前状态下无额外开口限制');
      list.append(li);
    }
    box.append(list);
  }

  if (stuck.pinned?.length) {
    const hint = node('p', null, { class: 'muted swap-hint' });
    hint.append('处理方式：在上方「全程不能松的接合」中取消 ' +
      stuck.pinned.map(id => '[' + id + ']').join('、') +
      ' 的保位勾选，明确允许临时拔掉该挡路件；规划会自动给出拔出与装回步骤。');
    box.append(hint);
  }
  if (stuck.code === 'loose-start') {
    const hint = node('p', null, { class: 'muted swap-hint' });
    hint.append('处理方式：先在「手动排练」中按合法顺序把框架装到当前在装状态（或点上方「把排练装齐」），再回来规划；' +
      '从散件出发的整套安装请使用页首「导出拆装工序」，系统不会把那种工序发成换板单。');
    box.append(hint);
  }
}

function stepList(design, steps) {
  const ol = node('ol', null, { class: 'swap-steps' });
  for (const step of steps) {
    const li = node('li', null, { class: 'swap-step' });
    li.append(actionLabel(design, step) + '。');
    li.append(node('small', '操作后已接合：' + (step.after.join('、') || '无'), { class: 'muted' }));
    ol.append(li);
  }
  return ol;
}
