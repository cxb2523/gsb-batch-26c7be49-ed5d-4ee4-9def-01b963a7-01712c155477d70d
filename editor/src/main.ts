import "./style.css";
import type { Neighborhood, Point, Strategy } from "@wonderyard/vivarium";
import { setup } from "@wonderyard/vivarium";
import { Cross, neighborhoodPoints, Square } from "@/common/constants";
import { EditorStore, type CommittedAutomaton } from "./store";

type Simulation = Awaited<ReturnType<typeof setup>>;

const store = new EditorStore();

/* DOM */

const $ = <T extends HTMLElement>(id: string): T => {
  const element = document.getElementById(id) as T | null;
  if (!element) {
    throw new Error(`Missing element #${id}`);
  }
  return element;
};

const canvas = $<HTMLCanvasElement>("canvas");
const neighborhoodSelect = $<HTMLSelectElement>("neighborhood");
const wrappingInput = $<HTMLInputElement>("wrapping");
const migrationReport = $<HTMLParagraphElement>("migration-report");
const elementList = $<HTMLDivElement>("element-list");
const kindList = $<HTMLDivElement>("kind-list");
const ruleList = $<HTMLDivElement>("rule-list");
const newRuleFrom = $<HTMLSelectElement>("new-rule-from");
const commitBadge = $<HTMLSpanElement>("commit-badge");
const dirtyBadge = $<HTMLSpanElement>("dirty-badge");
const genBadge = $<HTMLSpanElement>("gen-badge");
const rulesRevision = $<HTMLSpanElement>("rules-revision");
const commitInfo = $<HTMLParagraphElement>("commit-info");
const errorBox = $<HTMLParagraphElement>("error");
const commitButton = $<HTMLButtonElement>("commit");
const stepButton = $<HTMLButtonElement>("step");
const runButton = $<HTMLButtonElement>("run");
const resetButton = $<HTMLButtonElement>("reset");
const gridWidthInput = $<HTMLInputElement>("grid-width");
const gridHeightInput = $<HTMLInputElement>("grid-height");

const showError = (error: unknown): void => {
  errorBox.textContent = error instanceof Error ? error.message : String(error);
};

const clearError = (): void => {
  errorBox.textContent = "";
};

const escapeHtml = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/* Names and points */

const neighborNames = (neighborhood: Neighborhood): string[] =>
  Object.values(neighborhood === "cross" ? Cross : Square);

const pointToName = (point: Point): string => {
  const entry = Object.entries(neighborhoodPoints).find(
    ([, candidate]) => candidate.x === point.x && candidate.y === point.y,
  );
  return entry ? entry[0] : `(${point.x}, ${point.y})`;
};

const refName = (ref: number | Point | undefined): string => {
  if (ref === undefined) {
    return "（未设置）";
  }
  if (typeof ref !== "number") {
    return pointToName(ref);
  }
  const { elements, kinds } = store.draft;
  return (
    elements.find((element) => element.id === ref)?.name ??
    kinds.find((kind) => kind.id === ref)?.name ??
    `#${ref}`
  );
};

const ruleFromName = (fromType: string, fromId: number): string => {
  const { elements, kinds } = store.draft;
  const name =
    fromType === "element"
      ? elements.find((element) => element.id === fromId)?.name
      : kinds.find((kind) => kind.id === fromId)?.name;
  return `${fromType === "element" ? "元素" : "类别"}·${name ?? `#${fromId}`}`;
};

const acceptStrategies: Strategy[] = ["all", "any", "one", "none"];
const acceptLabels: Record<Strategy, string> = {
  all: "全部满足",
  any: "任一满足",
  one: "恰好一个",
  none: "全不满足",
};

/* Select option helpers. Values: e:<id> element, k:<id> kind, n:<NAME> neighbor. */

const elementOptions = (selected?: string): string =>
  store.draft.elements
    .map(
      (element) =>
        `<option value="e:${element.id}"${selected === `e:${element.id}` ? " selected" : ""}>${escapeHtml(element.name)}</option>`,
    )
    .join("");

const kindOptions = (selected?: string): string =>
  store.draft.kinds
    .map(
      (kind) =>
        `<option value="k:${kind.id}"${selected === `k:${kind.id}` ? " selected" : ""}>类别·${escapeHtml(kind.name)}</option>`,
    )
    .join("");

const neighborOptions = (selected?: string): string =>
  neighborNames(store.draft.neighborhood)
    .map(
      (name) =>
        `<option value="n:${name}"${selected === `n:${name}` ? " selected" : ""}>方向 ${name}</option>`,
    )
    .join("");

const targetValue = (to: number | Point | undefined): string => {
  if (to === undefined) {
    return "";
  }
  return typeof to === "number" ? `e:${to}` : `n:${pointToName(to)}`;
};

const parseRef = (value: string): number | Point => {
  const [kind, rest] = value.split(":");
  if (kind === "n") {
    return { ...neighborhoodPoints[rest as Square] };
  }
  return Number(rest);
};

/* Rendering */

const renderMigrationReport = (): void => {
  const report = store.migrationReport;
  if (!report) {
    migrationReport.classList.add("hidden");
    return;
  }

  const target = report.to === "cross" ? "十字" : "方形";
  const parts: string[] = [];
  if (report.countsConverged > 0) parts.push(`计数收敛 ${report.countsConverged} 处`);
  if (report.pointsConverged > 0) parts.push(`方向收敛 ${report.pointsConverged} 处`);
  if (report.outputsConverged > 0) parts.push(`指向收敛 ${report.outputsConverged} 处`);
  if (report.outputsDropped > 0) parts.push(`移除重复指向 ${report.outputsDropped} 处`);

  migrationReport.textContent = `已迁移到${target}邻域：${parts.length > 0 ? parts.join("，") : "无需调整"}。`;
  migrationReport.classList.remove("hidden");
};

const renderElements = (selectedElementId: number | undefined): void => {
  const { elements, kinds } = store.draft;

  elementList.innerHTML = elements
    .map((element) => {
      const kindChecks = kinds
        .map(
          (kind) =>
            `<label class="inline"><input type="checkbox" data-kind-of="${element.id}" value="${kind.id}"${element.extensions.includes(kind.id) ? " checked" : ""} />${escapeHtml(kind.name)}</label>`,
        )
        .join("");

      return `<div class="card">
        <div class="title">
          <input type="radio" name="paint" value="${element.id}"${element.id === selectedElementId ? " checked" : ""} title="用该元素绘制" />
          <span class="swatch" style="background:${escapeHtml(element.color)}"></span>
          <strong>${escapeHtml(element.name)}</strong>
          <span class="grow"></span>
          <input type="color" data-color-of="${element.id}" value="${escapeHtml(element.color)}" title="颜色" />
          <button type="button" class="danger" data-remove-element="${element.id}">删除</button>
        </div>
        <div class="row kinds">${kindChecks || '<span class="note">无类别</span>'}</div>
        <div class="row">
          <input type="text" class="grow" data-outputs-of="${element.id}" placeholder="指向，如 1,0 0,-1（各轴 2 格内）" value="${escapeHtml((element.outputs ?? []).map((output) => `${output.x},${output.y}`).join(" "))}" />
        </div>
      </div>`;
    })
    .join("");
};

const renderKinds = (): void => {
  kindList.innerHTML = store.draft.kinds
    .map(
      (kind) =>
        `<div class="card"><div class="title"><strong>${escapeHtml(kind.name)}</strong><span class="grow"></span><button type="button" class="danger" data-remove-kind="${kind.id}">删除</button></div></div>`,
    )
    .join("");
};

const conditionDescription = (condition: {
  type: string;
  check?: number | Point;
  count?: number[];
  compare?: Point;
  with?: number | Point;
  ratio?: { part: number; whole: number };
}): string => {
  switch (condition.type) {
    case "count":
      return `计数(${escapeHtml(refName(condition.check))}) ∈ {${(condition.count ?? []).join(", ")}}`;
    case "is":
      return `${pointToName(condition.compare!)} 是 ${escapeHtml(refName(condition.with))}`;
    case "chance":
      return `概率 ${condition.ratio!.part}/${condition.ratio!.whole}`;
    default:
      return `指向计数 ∈ {${(condition.count ?? []).join(", ")}}`;
  }
};

const renderRules = (): void => {
  const { rules } = store.draft;

  ruleList.innerHTML = rules
    .map((rule, index) => {
      const conditions = rule.when
        .map(
          (condition) =>
            `<div class="condition"><span class="grow">${conditionDescription(condition)}</span><button type="button" class="danger" data-remove-condition="${index}:${condition.id}">×</button></div>`,
        )
        .join("");

      const accept = acceptStrategies[rule.accept] ?? "all";
      const acceptOptions = acceptStrategies
        .map(
          (strategy) =>
            `<option value="${strategy}"${strategy === accept ? " selected" : ""}>${acceptLabels[strategy]}</option>`,
        )
        .join("");

      return `<div class="card">
        <div class="title">
          <strong>${escapeHtml(ruleFromName(rule.fromType, rule.fromId))}</strong>
          →
          <select data-rule-target="${index}">
            <option value=""${rule.to === undefined ? " selected" : ""}>（未设置）</option>
            ${elementOptions(targetValue(rule.to))}
            ${neighborOptions(targetValue(rule.to))}
          </select>
          <select data-rule-accept="${index}" title="条件接受策略">${acceptOptions}</select>
          <span class="grow"></span>
          <button type="button" class="danger" data-remove-rule="${index}">删除</button>
        </div>
        ${conditions}
        <div class="row">
          <select data-condition-type="${index}">
            <option value="count">计数</option>
            <option value="is">是</option>
            <option value="chance">概率</option>
            <option value="pointed">指向计数</option>
          </select>
          <select data-condition-target="${index}" title="目标（计数/是）">
            ${elementOptions()}${kindOptions()}${neighborOptions()}
          </select>
          <select data-condition-compare="${index}" title="位置（是）">${neighborOptions()}</select>
          <input type="text" data-condition-counts="${index}" placeholder="计数 如 1,2" size="8" />
          <input type="number" data-condition-part="${index}" placeholder="分子" size="4" />
          <input type="number" data-condition-whole="${index}" placeholder="分母" size="4" />
          <button type="button" data-add-condition="${index}">+条件</button>
        </div>
      </div>`;
    })
    .join("");

  newRuleFrom.innerHTML = `${elementOptions()}${kindOptions()}`;
};

const renderBadges = (generation: number): void => {
  const committed = store.committed;
  commitBadge.textContent = committed ? `提交 #${committed.revision}` : "尚未提交";
  rulesRevision.textContent = committed ? `（对应提交 #${committed.revision}）` : "";
  dirtyBadge.classList.toggle("hidden", !store.dirty);
  genBadge.textContent = `第 ${generation} 代`;
};

const renderAll = (selectedElementId: number | undefined, generation: number): void => {
  neighborhoodSelect.value = store.draft.neighborhood;
  wrappingInput.checked = store.draft.wrapping;
  renderMigrationReport();
  renderElements(selectedElementId);
  renderKinds();
  renderRules();
  renderBadges(generation);
};

/* Simulation */

let sim: Simulation | undefined;
let setupPromise: Promise<void> | undefined;
let generation = 0;
let running: ReturnType<typeof setInterval> | undefined;
let selectedElementId: number | undefined;

const updateControls = (): void => {
  const ready = sim !== undefined;
  stepButton.disabled = !ready;
  resetButton.disabled = !ready && store.committed === undefined;
  runButton.disabled = !ready;
  runButton.textContent = running === undefined ? "运行" : "暂停";
};

const applyCommit = async (commit: CommittedAutomaton): Promise<void> => {
  if (sim) {
    // setAutomaton keeps the grid: the evolution continues from the current frame,
    // with element order preserved by the migration there is no blank or shifted frame.
    sim.setAutomaton({ automaton: commit.automaton });
    sim.draw();
    return;
  }

  setupPromise ??= (async () => {
    const created = await setup({ canvas, automaton: commit.automaton });
    sim = created;
    // A newer commit may have landed while WebGPU was starting: run the latest one,
    // so the canvas and the rule list always show the same commit.
    const latest = store.committed;
    if (latest && latest.revision !== commit.revision) {
      created.setAutomaton({ automaton: latest.automaton });
    }
    created.draw();
    updateControls();
  })();

  await setupPromise;
};

const stopRunning = (): void => {
  if (running !== undefined) {
    clearInterval(running);
    running = undefined;
  }
  updateControls();
};

const evolveOnce = (): void => {
  if (!sim) {
    return;
  }
  sim.evolve();
  generation++;
  renderBadges(generation);
};

/* Events */

commitButton.addEventListener("click", () => {
  clearError();
  try {
    const started = performance.now();
    const commit = store.commit();
    applyCommit(commit)
      .then(() => {
        commitInfo.textContent = `提交 #${commit.revision} 已生效，准备耗时 ${(performance.now() - started).toFixed(1)} ms。`;
        updateControls();
      })
      .catch(showError);
  } catch (error) {
    showError(error);
  }
});

stepButton.addEventListener("click", evolveOnce);

runButton.addEventListener("click", () => {
  if (running === undefined) {
    running = setInterval(evolveOnce, 100);
  } else {
    stopRunning();
  }
  updateControls();
});

resetButton.addEventListener("click", () => {
  clearError();
  stopRunning();

  const committed = store.committed;
  if (!committed) {
    return;
  }

  sim?.destroy();
  sim = undefined;
  setupPromise = undefined;
  generation = 0;

  canvas.width = Math.max(1, Math.floor(Number(gridWidthInput.value) || 144));
  canvas.height = Math.max(1, Math.floor(Number(gridHeightInput.value) || 144));

  applyCommit(committed).catch(showError);
  renderBadges(generation);
});

neighborhoodSelect.addEventListener("change", () => {
  clearError();
  try {
    store.setNeighborhood(neighborhoodSelect.value as Neighborhood);
  } catch (error) {
    showError(error);
  }
});

wrappingInput.addEventListener("change", () => {
  store.setWrapping(wrappingInput.checked);
});

$<HTMLButtonElement>("add-element").addEventListener("click", () => {
  clearError();
  const name = $<HTMLInputElement>("new-element-name").value.trim();
  const color = $<HTMLInputElement>("new-element-color").value;
  try {
    const element = store.addElement(name, color);
    selectedElementId ??= element.id;
    $<HTMLInputElement>("new-element-name").value = "";
  } catch (error) {
    showError(error);
  }
});

$<HTMLButtonElement>("add-kind").addEventListener("click", () => {
  clearError();
  const name = $<HTMLInputElement>("new-kind-name").value.trim();
  try {
    store.addKind(name);
    $<HTMLInputElement>("new-kind-name").value = "";
  } catch (error) {
    showError(error);
  }
});

$<HTMLButtonElement>("add-rule").addEventListener("click", () => {
  clearError();
  const [kind, id] = newRuleFrom.value.split(":");
  if (kind !== "e" && kind !== "k") {
    showError(new Error("请先创建元素或类别。"));
    return;
  }
  try {
    store.addRule(kind === "e" ? "element" : "kind", Number(id));
  } catch (error) {
    showError(error);
  }
});

const parseCounts = (text: string): number[] =>
  text
    .split(/[\s,，、]+/)
    .filter((token) => token.length > 0)
    .map(Number);

const parseOutputs = (text: string): Point[] =>
  text
    .split(/[\s;；]+/)
    .filter((token) => token.length > 0)
    .map((token) => {
      const [x, y] = token.split(/[,，]/);
      return { x: Number(x), y: Number(y) };
    });

elementList.addEventListener("change", (event) => {
  clearError();
  const input = event.target as HTMLInputElement;

  try {
    if (input.name === "paint") {
      selectedElementId = Number(input.value);
      return;
    }
    if (input.dataset.colorOf !== undefined) {
      store.setElementColor(Number(input.dataset.colorOf), input.value);
      return;
    }
    if (input.dataset.outputsOf !== undefined) {
      store.setElementOutputs(Number(input.dataset.outputsOf), parseOutputs(input.value));
      return;
    }
    if (input.dataset.kindOf !== undefined) {
      const elementId = Number(input.dataset.kindOf);
      const checked = [
        ...elementList.querySelectorAll<HTMLInputElement>(
          `input[data-kind-of="${elementId}"]:checked`,
        ),
      ].map((checkbox) => Number(checkbox.value));
      store.setElementExtensions(elementId, checked);
    }
  } catch (error) {
    showError(error);
    renderAll(selectedElementId, generation);
  }
});

elementList.addEventListener("click", (event) => {
  const button = (event.target as HTMLElement).closest("button");
  if (!button) {
    return;
  }
  clearError();
  try {
    if (button.dataset.removeElement !== undefined) {
      store.removeElement(Number(button.dataset.removeElement));
      if (selectedElementId === Number(button.dataset.removeElement)) {
        selectedElementId = store.draft.elements[0]?.id;
      }
    }
  } catch (error) {
    showError(error);
  }
});

kindList.addEventListener("click", (event) => {
  const button = (event.target as HTMLElement).closest("button");
  if (!button || button.dataset.removeKind === undefined) {
    return;
  }
  clearError();
  try {
    store.removeKind(Number(button.dataset.removeKind));
  } catch (error) {
    showError(error);
  }
});

ruleList.addEventListener("change", (event) => {
  clearError();
  const select = event.target as HTMLSelectElement;

  try {
    if (select.dataset.ruleTarget !== undefined) {
      const index = Number(select.dataset.ruleTarget);
      if (select.value !== "") {
        store.setRuleTarget(index, parseRef(select.value));
      }
      return;
    }
    if (select.dataset.ruleAccept !== undefined) {
      store.setRuleAccept(Number(select.dataset.ruleAccept), select.value as Strategy);
    }
  } catch (error) {
    showError(error);
  }
});

ruleList.addEventListener("click", (event) => {
  const button = (event.target as HTMLElement).closest("button");
  if (!button) {
    return;
  }
  clearError();

  try {
    if (button.dataset.removeRule !== undefined) {
      store.removeRule(Number(button.dataset.removeRule));
      return;
    }
    if (button.dataset.removeCondition !== undefined) {
      const [ruleIndex, conditionId] = button.dataset.removeCondition.split(":");
      store.removeCondition(Number(ruleIndex), Number(conditionId));
      return;
    }
    if (button.dataset.addCondition !== undefined) {
      addCondition(Number(button.dataset.addCondition));
    }
  } catch (error) {
    showError(error);
  }
});

// The per-rule condition form fields are found by data attribute, not id.
const field = <T extends HTMLInputElement | HTMLSelectElement>(
  attribute: string,
  index: number,
): T => {
  const element = ruleList.querySelector<T>(`[${attribute}="${index}"]`);
  if (!element) {
    throw new Error(`找不到规则 ${index} 的条件输入。`);
  }
  return element;
};

const addCondition = (index: number): void => {
  const type = field<HTMLSelectElement>("data-condition-type", index).value;

  if (type === "count") {
    store.addCountCondition(
      index,
      parseRef(field<HTMLSelectElement>("data-condition-target", index).value),
      parseCounts(field<HTMLInputElement>("data-condition-counts", index).value),
    );
  } else if (type === "is") {
    store.addIsCondition(
      index,
      parseRef(field<HTMLSelectElement>("data-condition-compare", index).value) as Point,
      parseRef(field<HTMLSelectElement>("data-condition-target", index).value),
    );
  } else if (type === "chance") {
    store.addChanceCondition(
      index,
      Number(field<HTMLInputElement>("data-condition-part", index).value),
      Number(field<HTMLInputElement>("data-condition-whole", index).value || "100"),
    );
  } else {
    store.addPointedCondition(
      index,
      parseCounts(field<HTMLInputElement>("data-condition-counts", index).value),
    );
  }
};

/* Painting */

const paintAt = (event: PointerEvent): void => {
  if (!sim || selectedElementId === undefined || !store.committed) {
    return;
  }

  const elementIndex = store.committed.automaton.elements.findIndex(
    (element) => element.id === selectedElementId,
  );
  if (elementIndex === -1) {
    return;
  }

  const rect = canvas.getBoundingClientRect();
  const x = Math.floor(((event.clientX - rect.left) / rect.width) * canvas.width);
  const y = Math.floor(((event.clientY - rect.top) / rect.height) * canvas.height);

  if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) {
    return;
  }

  try {
    sim.writeCellAt(x, y, elementIndex);
    sim.draw();
  } catch (error) {
    showError(error);
  }
};

let painting = false;
canvas.addEventListener("pointerdown", (event) => {
  painting = true;
  paintAt(event);
});
canvas.addEventListener("pointermove", (event) => {
  if (painting) {
    paintAt(event);
  }
});
window.addEventListener("pointerup", () => {
  painting = false;
});

/* Demo automaton: Conway's Game of Life, ready to commit and evolve. */

const seedDemo = (): void => {
  const empty = store.addElement("空", "#0b1020");
  const alive = store.addElement("活", "#34d399");
  selectedElementId = alive.id;

  store.addRule("element", empty.id);
  store.setRuleTarget(0, alive.id);
  store.addCountCondition(0, alive.id, [3]);

  store.addRule("element", alive.id);
  store.setRuleTarget(1, alive.id);
  store.addCountCondition(1, alive.id, [2, 3]);

  store.addRule("element", alive.id);
  store.setRuleTarget(2, empty.id);
};

seedDemo();
store.subscribe(() => renderAll(selectedElementId, generation));
renderAll(selectedElementId, generation);
updateControls();

// A handle for e2e tests and debugging: the store, and the live simulation once it exists.
Object.assign(window, { __vivariumEditor: { store, sim: () => sim } });
