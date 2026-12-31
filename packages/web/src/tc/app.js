// tc-to-json local workbench. Plain ES module, no build. All sheet/JSON text goes in via textContent.
import { mountHelp } from "./help.js";
import { lostCells } from "./sheetLoss.js";
import { toast } from "../toast";
import { OPEN_CONTEXT } from "../keyTagging";

const TOKEN = document.querySelector('meta[name="tc2j-token"]').content;
const API = document.querySelector('meta[name="tc2j-api"]')?.content ?? "/api";
const workOrigins = new Map(); // Current browser session only; never claim an import replaces the whole Suite.
let cellEdit = null;
let BOOK = null; // the focused TC document {id, name, url}; the server refuses requests made for another one

const S = {
  state: null,
  source: 0,
  tcs: [],
  issues: [],
  selected: null,
  selectedColumn: null,
  selectedCell: null,
  tab: "json",
  preview: new Map(), // source index -> preview response
  stale: new Set(), // source indexes whose preview no longer matches local JSON
  health: null, // {sheetRead, cedNotes} for the loaded Suite
  cov: { a: "", b: "", data: null, cell: null }, // Coverage view: axes, last result, picked [a, b]
  view: "home", // current view name; "home" is only the picture shown until a view is first picked (no menu item)
  display: { hiddenColumns: [] }, // this Suite's view.json (dashboard display only)
};

// TestCase Health (src/health.ts): state of the TC itself, not the product's Pass/Fail.
const HEALTH_ORDER = ["DEPRECATED", "BROKEN", "CONFLICTED", "STALE", "UNVERIFIED", "VALID"];
const HEALTH_LABEL = { DEPRECATED: "폐기", BROKEN: "깨짐", CONFLICTED: "충돌", STALE: "재검토", UNVERIFIED: "확인 전", VALID: "문제 없음" };
function healthBadge(health) {
  if (!health) return null;
  return h("span", { class: `hl hl-${health.state}`, title: health.reasons.map((r) => `[${r.state}] ${r.detail}`).join("\n") || "진단 사유 없음" }, `${health.state} · ${HEALTH_LABEL[health.state]}`);
}

// ---------- helpers ----------
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, String(v));
  }
  for (const kid of kids.flat(Infinity)) if (kid !== undefined && kid !== null && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
  return el;
}
const $ = (id) => document.getElementById(id);
// replaceChildren that, like h(), flattens arrays and skips null/false.
function fill(el, ...kids) {
  el.replaceChildren(...kids.flat(Infinity).filter((k) => k !== undefined && k !== null && k !== false));
}

// The spinner waits a moment so quick requests do not flash it.
let pending = 0;
let spinTimer;
function busy(step) {
  pending += step;
  clearTimeout(spinTimer);
  if (pending === 0) $("loading").hidden = true;
  else if ($("loading").hidden) spinTimer = setTimeout(() => { $("loading").hidden = false; }, 200);
}

async function api(method, path, body, confirmation) {
  // The server refuses a DELETE that arrives without a JSON body (the dev proxy adds a length header).
  const payload = body ?? (method === "DELETE" ? {} : undefined);
  let res, data;
  busy(1);
  try {
    res = await fetch(`${API}${path}`, {
      method,
      headers: { "x-tc2j-token": TOKEN, ...(BOOK ? { "x-tc-book": BOOK.id } : {}), ...(payload ? { "content-type": "application/json" } : {}), ...(confirmation ? { "x-tc2j-protected-confirm": confirmation } : {}) },
      body: payload ? JSON.stringify(payload) : undefined,
    });
    data = await res.json().catch(() => ({ error: `응답을 읽지 못함 (${res.status})` }));
  } finally { busy(-1); }
  if (res.status === 428 && data.protectedConfirmation && !confirmation) {
    const accepted = await new Promise((resolve) => {
      const close = openModal({ id: "protected-save", title: "보호 시트 JSON 저장 확인", body: h("p", {}, "수정은 가능하지만 권장하지 않습니다. 저장할까요?"),
        actions: [{ label: "취소", run: () => { resolve(false); } }, { label: "이번 수정 저장", kind: "danger", run: () => { resolve(true); } }] });
      const wrapped = () => { resolve(false); close(); };
      MODAL.close = wrapped;
      // Closing through the dialog's X or backdrop must also settle the pending save.
      const dialog = document.querySelector('[data-ui-id="tc.modal.protected-save"]');
      const observer = new MutationObserver(() => { if (!dialog.isConnected) { resolve(false); observer.disconnect(); } });
      observer.observe($("modal-root"), { childList: true });
    });
    if (!accepted) throw new Error("보호 시트 JSON 저장을 취소했습니다.");
    return api(method, path, body, data.protectedConfirmation);
  }
  if (!res.ok) throw new Error(data.error ?? `오류 ${res.status}`);
  return data;
}

function say(text, kind = "") {
  const el = $("status");
  el.textContent = text;
  el.className = `status ${kind}`;
  // The footer is behind an open window, so a failure is repeated inside it.
  const body = $("modal-root").querySelector(".modal-body");
  body?.querySelector(":scope > .modal-error")?.remove();
  if (kind === "err") body?.prepend(h("div", { class: "banner err modal-error", role: "alert" }, text));
}

async function guard(label, fn) {
  try {
    say(`${label}…`);
    const note = await fn();
    say(typeof note === "string" ? `${label} 완료: ${note}` : `${label} 완료`, "ok");
  } catch (e) {
    say(`${label} 실패: ${e.message}`, "err");
  }
}

const src = () => `/sources/${S.source}`;
const enc = encodeURIComponent;

// Sheet order when a preview has read the header, then config columns, then keys other TCs use.
function columnsFor(tcs) {
  const cols = [...new Set([...(S.sheet?.source === S.source ? S.sheet.headers : []), ...S.state.columns])];
  for (const tc of tcs) for (const k of Object.keys(tc.fields)) if (!cols.includes(k)) cols.push(k);
  return cols;
}

// ---------- views ----------
const VIEW_NAMES = { home: "", rows: "", health: "Health", coverage: "Coverage", rules: "규칙 영향", proposals: "수정안", terms: "맥락 문서 검색", sources: "Spread Sheets" };

function showView(name) {
  if (cellEdit) return;
  S.view = name;
  for (const b of document.querySelectorAll("#views button")) b.classList.toggle("on", b.dataset.view === name);
  for (const v of document.querySelectorAll(".view")) v.classList.toggle("on", v.id === `view-${name}`);
  renderViewHeader();
  if (name === "sources") { renderSources(); guard("시트 읽기", loadSheet); }
  if (name === "health") renderHealth();
  if (name === "coverage") guard("Coverage", loadCoverage);
  if (name === "rules") guard("규칙 영향", loadRulesView);
  if (name === "proposals") guard("수정안", loadProposals);
  if (name === "terms") { guard("맥락 문서 읽기", loadTerms); $("terms-search").focus(); }
}

// ---------- view header (between app.header and the view) ----------
// Title of the current view and Suite on the left, controls for that view on the right.
function renderViewHeader() {
  $("rows-toolbar").hidden = S.view !== "rows";
  $("view-name").textContent = VIEW_NAMES[S.view] ?? S.view;
  const s = S.state?.sources[S.source];
  $("view-suite").textContent = s && S.view !== "sources" && S.view !== "terms" ? `${VIEW_NAMES[S.view] ? " · " : ""}Suite ${s.label}` : "";
  const hidden = hiddenColumns();
  fill($("view-actions"),
    S.view === "rows" ? h("button", {
      type: "button",
      id: "columns-btn",
      "data-ui-id": "tc.view.header.columns",
      title: "이 Suite에서 표에 보일 열을 고릅니다. 대시보드 표시만 바뀌고 JSON·시트는 그대로입니다.",
      onclick: (e) => openColumnsMenu(e.currentTarget),
    }, `열/행 표시${hidden.length || hiddenTargets("rows").length ? ` · 숨김 ${hidden.length}열/${hiddenTargets("rows").length}행` : ""}`) : null,
    S.view === "rows" ? h("button", {
      type: "button",
      "data-ui-id": "tc.view.header.export",
      title: "이 Suite의 TC를 스프레드시트의 새 탭(MM.DD.HH.MM)에 씁니다. 기존 탭은 바꾸지 않습니다.",
      onclick: () => guard("Spread Sheet 전송 확인", exportSheet),
    }, "Spread Sheet 전송") : null,
  );
}

// Hidden columns that the table would otherwise show (a stale name in view.json is ignored).
function hiddenColumns() {
  if (!S.state) return [];
  const cols = columnsFor(S.tcs);
  return hiddenTargets("columns").filter((c) => cols.includes(c));
}

function hiddenTargets(axis) {
  return [...new Set([...(axis === "columns" ? S.display.hiddenColumns : S.display.hiddenRows ?? []), ...(S.display.hiddenRanges ?? []).filter((r) => r.axis === axis).flatMap((r) => r.targets)])];
}

async function openColumnsMenu(preserved) {
  closeMenu();
  try {
    const data = await api("GET", `${src()}/view/ranges`);
    S.display = data.view;
    const panel = (axis, label, values) => {
      const from = h("input", { type: "number", min: 1, max: values.length, value: 1, "aria-label": `${label} 시작` });
      const to = h("input", { type: "number", min: 1, max: values.length, value: 1, "aria-label": `${label} 끝` });
      const error = h("p", { class: "warn", role: "alert" });
      let updating = false;
      const update = async (method, path, body) => {
        if (updating) return;
        updating = true;
        try {
          const rows = document.querySelector('[data-ui-id="tc.display.rows"]');
          const keep = { open: rows?.querySelector("details")?.open, scroll: rows?.scrollTop ?? 0 };
          S.display = await api(method, path, body); renderRows(); renderViewHeader(); await openColumnsMenu(keep);
        } catch (e) { error.textContent = e.message; }
        finally { updating = false; }
      };
      if (axis === "columns") {
        const hidden = new Set(hiddenTargets("columns"));
        return h("section", { class: "range-panel", "data-ui-id": "tc.display.columns" }, h("h3", {}, "Column"),
          h("p", { class: "muted" }, "체크한 열을 표시합니다. ID 열은 항상 표시합니다."), error,
          h("div", { class: "column-checklist" }, values.map((column) => h("label", { class: "col-item", "data-ui-instance": column },
            h("input", { type: "checkbox", checked: !hidden.has(column), disabled: column === S.state.idColumn, onchange: async (e) => {
              const input = e.target, hide = !input.checked;
              input.disabled = true;
              try {
                S.display = await api("POST", `${src()}/view/hidden`, { column, hidden: hide });
                renderRows(); renderViewHeader(); error.textContent = "";
              } catch (e) { error.textContent = e.message; }
              finally { input.checked = !hiddenTargets("columns").includes(column); input.disabled = column === S.state.idColumn; }
            } }),
            h("span", { class: "col-name", title: column }, column)))));
      }
      const manual = axis === "columns" ? S.display.hiddenColumns : S.display.hiddenRows ?? [];
      return h("section", { class: "range-panel", "data-ui-id": `tc.display.${axis}` }, h("h3", {}, label),
        h("div", { class: "toolbar" }, from, "~", to),
        h("button", { disabled: !values.length, onclick: () => update("POST", `${src()}/view/ranges`, { axis, from: Number(from.value), to: Number(to.value), layoutId: data.layoutId }) }, "숨김 범위 등록"),
        error, h("p", { class: "muted" }, "전체 목록의 1부터 시작하는 번호입니다. 등록한 이름·ID를 고정하며 원본은 유지합니다. ID 열은 숨길 수 없습니다."),
        h("div", { class: "range-records" }, (S.display.hiddenRanges ?? []).filter((r) => r.axis === axis).map((r) => h("div", { class: "range-record", "data-ui-instance": r.id },
          h("span", { title: r.targets.join(", ") }, `${r.from} ~ ${r.to}행 숨김 · ${r.targets.length}개`),
          h("button", { onclick: () => update("DELETE", `${src()}/view/ranges/${enc(r.id)}`) }, "등록 해제")))),
        manual.length ? h("div", { class: "manual-hidden" }, h("h3", {}, "개별 숨김"), manual.map((name) => h("div", { class: "range-record" }, h("span", {}, name),
          h("button", { onclick: () => update("POST", `${src()}/view/${axis === "columns" ? "hidden" : "rows"}`, { ...(axis === "columns" ? { column: name } : { id: name }), hidden: false }) }, "다시 표시")))) : null,
        h("details", {}, h("summary", {}, `번호 목록 · ${values.length}개`), h("pre", { class: "code range-number-list", tabindex: 0, "aria-label": "행 번호 목록" }, values.map((v, i) => `${i + 1}. ${v}`).join("\n"))));
    };
    openModal({ id: "display", title: "열/행 표시", body: h("div", { class: "display-split" }, panel("columns", "Column", data.columns), panel("rows", "Row", data.rows)) });
    if (preserved) {
      const rows = document.querySelector('[data-ui-id="tc.display.rows"]');
      rows.querySelector("details").open = Boolean(preserved.open);
      rows.scrollTop = preserved.scroll;
    }
  } catch (e) { say(e.message, "err"); }
}

function confirmHide(column, n) {
  openModal({
    id: "hide-column",
    title: "열 숨기기",
    body: [
      h("p", {}, "Row에 값이 있는 상황입니다. 숨기겠습니까?"),
      h("p", { class: "muted" }, `"${column}" 열에 값이 있는 TC ${n}개. 숨겨도 값은 JSON·시트에 그대로 남고 동기화에도 쓰입니다. 표에서만 안 보이며, 상세의 JSON·편집에서는 보입니다.`),
    ],
    actions: [{ label: "취소" }, { label: "숨기기", kind: "primary", run: () => setColumnHidden(column, true) }],
  });
}

function setColumnHidden(column, hidden) {
  return guard(hidden ? `"${column}" 열 숨기기` : `"${column}" 열 보이기`, async () => {
    S.display = await api("POST", `${src()}/view/hidden`, { column, hidden });
    renderRows();
    renderViewHeader();
  });
}

async function showAllColumns() {
  await guard("모든 열 보이기", async () => {
    for (const c of [...S.display.hiddenColumns]) S.display = await api("POST", `${src()}/view/hidden`, { column: c, hidden: false });
    renderRows();
    renderViewHeader();
  });
}

// ---------- health ----------
function renderHealth() {
  if (!S.state) return;
  const hf = $("health-filter");
  const picked = hf.value;
  const count = (st) => S.tcs.filter((t) => t.health?.state === st).length;
  fill(hf, h("option", { value: "" }, `Health 전체 (${S.tcs.length})`),
    HEALTH_ORDER.map((st) => h("option", { value: st }, `${st} · ${HEALTH_LABEL[st]} (${count(st)})`)));
  hf.value = picked;
  $("health-note").textContent = "시트와의 차이는 Spread Sheets 화면에서 확인합니다.";
  fill($("health-chips"), HEALTH_ORDER.map((st) => h("button", {
    type: "button",
    class: `hl hl-${st}${picked === st ? " picked" : ""}`,
    "data-ui-instance": st,
    title: picked === st ? "다시 누르면 전체" : `${HEALTH_LABEL[st]}만 보기`,
    onclick: () => { hf.value = picked === st ? "" : st; renderHealth(); },
  }, `${st} · ${HEALTH_LABEL[st]} ${count(st)}`)));
  const order = (t) => HEALTH_ORDER.indexOf(t.health?.state ?? "VALID");
  const tcs = S.tcs.filter((t) => !picked || t.health?.state === picked).sort((a, b) => order(a) - order(b) || a.id.localeCompare(b.id));
  fill($("health-table"),
    h("thead", {}, h("tr", {}, h("th", {}, "ID"), h("th", {}, "Health"), h("th", {}, "진단 사유"))),
    h("tbody", {}, tcs.length ? tcs.map((tc) => h("tr", {
      class: tc.id === S.selected ? "sel" : "",
      "data-ui-instance": tc.id,
      onclick: () => select(tc.id),
    },
      h("td", {}, tc.id),
      h("td", {}, healthBadge(tc.health)),
      h("td", {}, tc.health?.reasons.length ? h("ul", { class: "reasons" }, tc.health.reasons.map((r) => h("li", {}, h("b", {}, r.state), ` ${r.detail}`))) : h("span", { class: "muted" }, "사유 없음")),
    )) : h("tr", {}, h("td", { colspan: 3, class: "muted" }, "해당하는 TC가 없습니다."))),
  );
}

// ---------- coverage ----------
const COV_KIND = { covered: "적용 대상", gap: "누락 후보", "not-applicable": "적용 대상 아님" };
const covOn = () => $("view-coverage").classList.contains("on");

function covAxes() {
  const axes = S.state.axes;
  if (!axes.includes(S.cov.a)) S.cov.a = axes[0] ?? "";
  if (!axes.includes(S.cov.b) || S.cov.b === S.cov.a) S.cov.b = axes.find((x) => x !== S.cov.a) ?? "";
  for (const [id, cur] of [["cov-a", S.cov.a], ["cov-b", S.cov.b]]) {
    fill($(id), axes.map((x) => h("option", { value: x }, x)));
    $(id).value = cur;
  }
}

async function loadCoverage() {
  covAxes();
  if (S.state.axes.length < 2) {
    S.cov.data = null;
    fill($("cov-table"));
    $("cov-summary").textContent = "설정 axes에 축이 2개 이상 있어야 합니다.";
    fill($("cov-cell"));
    fill($("cov-issues"));
    return;
  }
  S.cov.data = await api("GET", `${src()}/coverage?a=${enc(S.cov.a)}&b=${enc(S.cov.b)}`);
  renderCoverage();
}

function renderCoverage() {
  const d = S.cov.data;
  if (!d) return;
  const cell = (a, b) => d.cells.find((c) => c.a === a && c.b === b);
  const n = (k) => d.cells.filter((c) => c.kind === k).length;
  $("cov-summary").textContent = `적용 대상 ${n("covered")} · 누락 후보 ${n("gap")} · 적용 대상 아님 ${n("not-applicable")}${d.deprecated.length ? ` · DEPRECATED ${d.deprecated.length}개 제외` : ""}`;
  if (S.cov.cell && !cell(...S.cov.cell)) S.cov.cell = null;
  fill($("cov-table"),
    h("thead", {}, h("tr", {}, h("th", {}, `${d.axisA} \\ ${d.axisB}`), d.valuesB.map((b) => h("th", {}, b)))),
    h("tbody", {}, d.valuesA.map((a) => h("tr", {}, h("th", {}, a), d.valuesB.map((b) => {
      const c = cell(a, b);
      const picked = S.cov.cell && S.cov.cell[0] === a && S.cov.cell[1] === b;
      return h("td", {
        class: `cov-${c.kind}${picked ? " sel" : ""}${c.kind === "covered" && c.notApplicable ? " cov-warn" : ""}`,
        "data-ui-instance": `${a}×${b}`,
        title: `${a} × ${b}: ${COV_KIND[c.kind]}`,
        onclick: () => { S.cov.cell = [a, b]; renderCoverage(); },
      }, c.kind === "not-applicable" ? "N/A" : String(c.tcs.length), c.deprecated.length ? h("span", { class: "muted" }, ` +폐기 ${c.deprecated.length}`) : null);
    })))),
  );
  renderCovCell();
  fill($("cov-issues"),
    d.missingAxis.length ? h("li", {}, `축 값 없는 TC: ${d.missingAxis.join(", ")}`) : null,
    d.unusedDeclarations.map((x) => h("li", {}, `'적용 대상 아님' ${x.axes.join("×")} ${x.cell.join("×")}: 그 값을 쓰는 TC가 이 Suite에 없음`)),
    d.issues.map((i) => h("li", {}, i)),
  );
}

function renderCovCell() {
  const box = $("cov-cell");
  const d = S.cov.data;
  const c = S.cov.cell && d.cells.find((x) => x.a === S.cov.cell[0] && x.b === S.cov.cell[1]);
  if (!c) return fill(box, h("p", { class: "muted" }, "칸을 누르면 TC 목록과 '적용 대상 아님' 지정이 나옵니다. 빈 칸은 확정된 결손이 아니라 누락 후보입니다."));
  const decl = (on, reason) => guard(on ? "적용 대상 아님 지정" : "지정 해제", async () => {
    await api("POST", "/coverage/not-applicable", { axes: [d.axisA, d.axisB], cell: [c.a, c.b], reason, on });
    await loadCoverage();
  });
  const reasonInput = h("input", { type: "text", placeholder: "이유 (선택)", "data-ui-id": "tc.coverage.reason" });
  fill(box,
    h("div", {}, h("strong", {}, `${d.axisA}=${c.a} × ${d.axisB}=${c.b}`), " ", h("span", { class: `badge cov-badge-${c.kind}` }, COV_KIND[c.kind])),
    c.tcs.length ? h("div", { class: "cov-tcs" }, "TC: ", c.tcs.map((id) => h("button", { type: "button", class: "link", onclick: () => { showView("rows"); select(id); } }, id))) : null,
    c.deprecated.length ? h("div", { class: "muted" }, `DEPRECATED(세지 않음): ${c.deprecated.join(", ")}`) : null,
    c.notApplicable ? h("div", {}, `적용 대상 아님${c.notApplicable.reason ? `: ${c.notApplicable.reason}` : ""} `, h("button", { type: "button", "data-ui-id": "tc.coverage.unmark", onclick: () => decl(false, "") }, "지정 해제")) : null,
    c.kind === "covered" && c.notApplicable ? h("div", { class: "warn" }, "TC가 있는데 '적용 대상 아님'으로 지정돼 있습니다. 지정을 해제하거나 TC를 확인하세요.") : null,
    c.kind === "gap" ? h("div", { class: "cov-mark" }, reasonInput, h("button", { type: "button", "data-ui-id": "tc.coverage.mark", onclick: () => decl(true, reasonInput.value.trim()) }, "적용 대상 아님으로 지정")) : null,
  );
}

// ---------- rules and impact (src/rules.ts) ----------
// Rule versions are rule-row revisions. Only changes a person calls "meaning" (and deleted rules)
// send linked TCs back for review; unclassified changes hold the decision.
const IMPACT_ORDER = ["broken", "review", "pending", "unlinked", "ok", "deprecated"];
const IMPACT_LABEL = { broken: "연결 오류", review: "다시 볼 TC", pending: "분류 대기", unlinked: "연결 없음", ok: "최신", deprecated: "폐기" };
const CHANGE_LABEL = { meaning: "의미 변경", wording: "표현만 수정" };

function changeText(c) {
  return `r${c.rev} ${c.type === "deleted" ? "삭제" : c.kind ? CHANGE_LABEL[c.kind] : "분류 필요"}`;
}

function linkLine(l) {
  if (l.state === "missing") return `규칙 "${l.rule}" 없음`;
  if (l.state === "ahead") return `${l.rule}: 검토 r${l.reviewed} > 현재 r${l.current}`;
  if (l.state === "unsynced") return `${l.rule}: 아직 버전 없음`;
  if (l.state === "current") return l.reviewed === l.current ? `${l.rule} r${l.current} 검토됨` : `${l.rule} r${l.reviewed} 검토됨(현재 r${l.current}, 내용 변경 없음)`;
  return `${l.rule} r${l.reviewed}→r${l.current}: ${l.changes.map(changeText).join(", ")}`;
}

async function loadRulesView() {
  if (!S.state.rules) {
    S.rules = null;
    fill($("rules-chips"), h("p", { class: "muted" }, '설정에 규칙 탭이 없습니다. 설정 파일에 {"rules": {"sheet": "규칙"}}를 추가하고 CLI init으로 탭을 만드세요.'));
    for (const id of ["rules-pending", "rules-impact", "rules-table", "rules-issues", "rules-sync"]) fill($(id));
    $("rules-preview").disabled = true;
    return;
  }
  $("rules-preview").disabled = false;
  S.rules = await api("GET", `${src()}/impact`);
  renderRulesView();
}

function renderRulesView() {
  const d = S.rules;
  if (!d) return;
  const count = (st) => d.impacts.filter((i) => i.state === st).length;
  fill($("rules-chips"), IMPACT_ORDER.map((st) => h("span", { class: `chip ${count(st) ? `imp-${st}` : "dim"}` }, `${IMPACT_LABEL[st]} ${count(st)}`)));

  const classifyBtn = (c, kind) => h("button", {
    type: "button",
    "data-ui-id": `tc.rules.classify.${kind}`,
    onclick: () => guard(`${c.rule} r${c.rev} ${CHANGE_LABEL[kind]}`, async () => {
      await api("POST", "/rules/classify", { rule: c.rule, rev: c.rev, kind });
      await loadTcs();
    }),
  }, CHANGE_LABEL[kind]);
  fill($("rules-pending"),
    d.pending.length ? h("h3", {}, `분류할 규칙 변경 ${d.pending.length}`) : null,
    d.pending.length ? h("table", { class: "grid diff" },
      h("thead", {}, h("tr", {}, h("th", {}, "규칙"), h("th", {}, "버전"), h("th", {}, "이전 내용"), h("th", {}, "새 내용"), h("th", {}, "분류"))),
      h("tbody", {}, d.pending.map((c) => h("tr", { "data-ui-instance": `${c.rule}/r${c.rev}` },
        h("td", {}, c.rule), h("td", {}, `r${c.rev}`),
        h("td", { class: "before" }, d.contentColumns.map((k) => c.before[k] ?? "").join(" / ")),
        h("td", { class: "after" }, d.contentColumns.map((k) => c.after[k] ?? "").join(" / ")),
        h("td", {}, classifyBtn(c, "meaning"), " ", classifyBtn(c, "wording")),
      ))),
    ) : null,
  );

  const order = (i) => IMPACT_ORDER.indexOf(i.state);
  const candidates = (name) => d.candidates.filter((c) => c.tc === name);
  const act = (label, path, body) => guard(label, async () => {
    await api("POST", path, body);
    await loadTcs();
  });
  fill($("rules-impact"),
    h("thead", {}, h("tr", {}, h("th", {}, "ID"), h("th", {}, "영향"), h("th", {}, "연결된 규칙"), h("th", {}, "조치"))),
    h("tbody", {}, [...d.impacts].sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name)).map((i) => h("tr", { "data-ui-instance": i.name },
      h("td", {}, h("button", { type: "button", class: "link", onclick: () => select(i.name) }, i.name)),
      h("td", {}, h("span", { class: `badge imp-${i.state}` }, IMPACT_LABEL[i.state])),
      h("td", {}, i.errors.length || i.links.length ? h("ul", { class: "reasons" }, i.errors.map((e) => h("li", {}, e)), i.links.map((l) => h("li", {}, linkLine(l), " ",
        h("button", { type: "button", class: "link muted", title: "이 연결을 맥락 requirements에서 지움", onclick: () => act(`${i.name} ↛ ${l.rule} 연결 해제`, `${src()}/tcs/${enc(i.name)}/link`, { rule: l.rule, on: false }) }, "해제")))) : h("span", { class: "muted" }, "없음")),
      h("td", {},
        i.state === "review" || i.state === "pending" ? h("button", {
          type: "button",
          "data-ui-id": "tc.rules.review",
          title: "TC를 바꿀 필요가 없음을 확인: 검토 버전을 현재 버전으로 올립니다(맥락 변경 → 다음 sync에서 TC Revision이 오름). TC를 고쳤다면 고친 뒤 누르세요.",
          onclick: () => act(`${i.name} 변경 없음 확인`, `${src()}/tcs/${enc(i.name)}/review`, {}),
        }, "변경 없음 확인") : null,
        i.state !== "deprecated" ? candidates(i.name).map((c) => h("button", {
          type: "button",
          class: "cand",
          "data-ui-id": "tc.rules.link",
          title: `키워드 일치 ${c.score.toFixed(2)}: ${c.shared.slice(0, 10).join(" ")}\n누르면 현재 버전으로 연결(함께 확인했다는 뜻)`,
          onclick: () => act(`${i.name} → ${c.rule} 연결`, `${src()}/tcs/${enc(i.name)}/link`, { rule: c.rule, on: true }),
        }, `+ ${c.rule} ${c.score.toFixed(2)}`)) : null,
      ),
    ))),
  );

  fill($("rules-table"),
    h("thead", {}, h("tr", {}, h("th", {}, "규칙"), h("th", {}, "버전"), h("th", {}, d.contentColumns.join(" / ")), h("th", {}, "내용 변경"))),
    h("tbody", {}, d.rules.map((r) => h("tr", { "data-ui-instance": r.id },
      h("td", {}, r.id), h("td", {}, r.rev ? `r${r.rev}${r.deleted ? " 삭제됨" : ""}` : "버전 없음"), h("td", {}, r.content),
      h("td", {}, r.changes.length ? r.changes.map(changeText).join(", ") : h("span", { class: "muted" }, "없음")),
    ))),
  );
  const weak = d.links.filter((l) => l.score < 0.15);
  fill($("rules-issues"),
    weak.map((l) => h("li", {}, `${l.tc} → ${l.rule} 연결의 키워드 일치가 낮음(${l.score.toFixed(2)}): 잘못 연결인지 확인`)),
    d.issues.map((x) => h("li", {}, x)),
  );
}

async function rulesPreview() {
  const p = await api("POST", "/rules/preview");
  S.rulesPreview = p;
  const c = p.counts;
  const nothing = c.sheetUpdate + c.sheetAdd + c.jsonWrite + c.jsonDelete === 0;
  const confirmNeeded = p.deletes.needsConfirm || p.clears.needsConfirm;
  $("rules-apply").disabled = nothing || p.blockers.length > 0 || confirmNeeded;
  fill($("rules-sync"),
    p.blockers.length ? h("div", { class: "banner err" }, h("strong", {}, "차단: "), p.blockers.join(" / ")) : null,
    confirmNeeded ? h("div", { class: "banner err" }, "대량 삭제·비우기 확인이 필요합니다: CLI sync --allow-deletes / --allow-clears로 반영하세요.") : null,
    h("div", { class: "chips" },
      chip("시트 수정", c.sheetUpdate, "st-update"), chip("시트 추가", c.sheetAdd, "st-add"), chip("JSON으로 들어옴", c.jsonWrite, "st-in"),
      chip("JSON 삭제", c.jsonDelete, "st-del"), chip("충돌", c.conflicts, "st-conflict"), chip("보류", c.held, "st-held")),
    nothing && !c.conflicts ? h("p", { class: "muted" }, `규칙 탭 "${p.sheet}"과 규칙 JSON이 같습니다.`) : null,
    p.incoming.map((i) => h("div", { class: "incoming" }, h("strong", {}, i.id), " ", i.kind === "delete" ? h("span", { class: "badge st-del" }, "규칙 탭에서 삭제됨") : diffTable(i.changes))),
    p.issues.length ? h("ul", { class: "issues" }, p.issues.map((x) => h("li", {}, x))) : null,
  );
  return nothing ? "바뀔 것 없음" : undefined;
}

async function rulesApply() {
  const p = S.rulesPreview;
  if (!p) return;
  $("rules-apply").disabled = true;
  const r = await api("POST", "/rules/apply", { planId: p.planId });
  S.rulesPreview = null;
  fill($("rules-sync"), h("p", { class: "muted" }, `규칙 반영 완료: 새 버전 ${r.revisions.length}개${r.pending ? `, 분류할 내용 변경 ${r.pending}건` : ""}`));
  await loadTcs();
}

// ---------- proposals (src/proposals.ts) ----------
// Reviewed whole: approve (After may be corrected first) writes local JSON; reject leaves it.
// "판단 보류" is work left for a person, never approvable.
const KIND_LABEL = { modify: "수정", add: "추가", deprecate: "폐기", "no-change": "변경 없음", undecided: "판단 보류" };
const AUTHOR_LABEL = { human: "사람", claude: "Claude", codex: "Codex" };

async function loadProposals() {
  S.proposals = await api("GET", `${src()}/proposals`);
  renderProposals();
}

function proposalState(p) {
  if (p.status === "applied") return ["applied", `적용됨 · ${p.review.by} · ${p.review.at}`];
  if (p.status === "rejected") return ["rejected", `거절됨 · ${p.review.by} · ${p.review.at}`];
  if (p.kind === "undecided") return ["undecided", "판단 보류 (남은 일)"];
  if (p.blockers.length) return ["blocked", "적용 불가"];
  return ["ready", "검토 대기"];
}

function renderProposals() {
  const d = S.proposals;
  if (!d) return;
  const all = $("prop-filter").value === "all";
  const states = d.proposals.map((p) => proposalState(p)[0]);
  const n = (s) => states.filter((x) => x === s).length;
  fill($("prop-chips"),
    chip("검토 대기", n("ready"), "st-update"), chip("적용 불가", n("blocked"), "st-conflict"), chip("판단 보류", n("undecided"), "st-held"),
    chip("적용됨", n("applied"), "st-add"), chip("거절됨", n("rejected"), "st-del"));
  const shown = d.proposals.filter((p) => all || p.status === "open");
  fill($("prop-list"), shown.length ? shown.map(proposalCard) : h("p", { class: "muted" }, all ? "수정안이 없습니다. CLI propose <초안.json> --apply로 만듭니다." : "열린 수정안이 없습니다."));
  fill($("prop-issues"), d.issues.map((x) => h("li", {}, x)));
}

function proposalCard(p) {
  const [state, label] = proposalState(p);
  const editable = state === "ready";
  const inputs = new Map();
  const note = h("input", { type: "text", placeholder: "메모 (선택)", "data-ui-id": "tc.proposals.reviewNote" });
  const decide = (action) => guard(`${p.tc} 수정안 ${action === "approve" ? "승인" : "거절"}`, async () => {
    const edits = {};
    for (const [field, el] of inputs) {
      const c = p.changes.find((x) => x.field === field);
      if (el.value !== c.after) edits[field] = el.value;
    }
    await api("POST", `${src()}/proposals/${enc(p.id)}/${action}`, action === "approve" ? { edits, note: note.value.trim() } : { note: note.value.trim() });
        await loadTcs();
    return action === "approve" ? "로컬 JSON에 반영" : undefined;
  });
  return h("div", { class: `prop prop-${state}`, "data-ui-id": "tc.proposals.item", "data-ui-instance": p.id },
    h("div", { class: "prop-head" },
      h("span", { class: `badge kind-${p.kind}` }, KIND_LABEL[p.kind]), " ",
      p.exists ? h("button", { type: "button", class: "link", onclick: () => select(p.tc) }, p.tc) : h("strong", {}, p.tc),
      p.base.rev !== null ? h("span", { class: "muted" }, ` r${p.base.rev} 기준`) : null,
      h("span", { class: "muted" }, ` · 작성 ${AUTHOR_LABEL[p.author] ?? p.author} · ${p.createdAt.slice(0, 16).replace("T", " ")}`),
      h("span", { class: `prop-state ps-${state}` }, label),
    ),
    p.rules.length ? h("div", { class: "muted" }, "규칙: ", p.rules.map((r) => `${r.id} ${r.from === null ? "연결 없음" : `r${r.from}`} → r${r.to}`).join(", ")) : null,
    p.kept ? h("div", {}, h("b", {}, "유지한 의도 "), p.kept) : null,
    p.changed ? h("div", {}, h("b", {}, p.kind === "deprecate" ? "폐기 이유 " : "바뀐 의도 "), p.changed) : null,
    p.undecidedReason ? h("div", { class: "banner warn" }, h("b", {}, "판단 보류: "), p.undecidedReason) : null,
    p.changes.length ? h("table", { class: "grid diff" },
      h("thead", {}, h("tr", {}, h("th", {}, "필드"), h("th", {}, "Before"), h("th", {}, editable ? "After (고칠 수 있음)" : "After"), h("th", {}, "이유"))),
      h("tbody", {}, p.changes.map((c) => {
        const edited = (p.review?.edited ?? []).find((e) => e.field === c.field);
        let after = c.after;
        if (editable) {
          const ta = h("textarea", { rows: Math.min(6, Math.max(2, c.after.split("\n").length)), "data-ui-id": "tc.proposals.after" });
          ta.value = c.after;
          inputs.set(c.field, ta);
          after = ta;
        }
        return h("tr", {}, h("td", {}, c.field), h("td", { class: "before" }, c.before || h("span", { class: "muted" }, "(빈 칸)")),
          h("td", { class: "after" }, after, edited ? h("div", { class: "muted" }, `제안은 "${edited.proposed}"였고 검토자가 고침`) : null), h("td", {}, c.reason));
      })),
    ) : null,
    p.blockers.length && p.kind !== "undecided" ? h("ul", { class: "issues" }, p.blockers.map((b) => h("li", {}, b))) : null,
    p.review?.note ? h("div", { class: "muted" }, `메모: ${p.review.note}`) : null,
    p.status === "open" ? h("div", { class: "prop-actions" },
      note,
      h("button", { type: "button", class: "primary", disabled: !editable, "data-ui-id": "tc.proposals.approve", title: editable ? "통째로 승인해 로컬 JSON에 반영" : "적용할 수 없는 수정안", onclick: () => decide("approve") }, "승인(반영)"),
      h("button", { type: "button", "data-ui-id": "tc.proposals.reject", onclick: () => decide("reject") }, "거절"),
    ) : null,
  );
}

async function loadState() {
  S.state = await api("GET", "/state");
  renderSourceList();
  renderTools();
  renderFooter();
}

// ---------- tool widget (bottom center) ----------
// Equal-size buttons. Add a tool with id (UI ID suffix), label (tooltip + aria-label),
// icon (SVG path data, 24x24 stroke), run, and optional enabled(). "sep" inserts a divider.
const ICONS = {
  chevronLeft: ["M15 18l-6-6 6-6"],
  chevronRight: ["M9 18l6-6-6-6"],
};
const TOOLS = [
  {
    id: "source-prev",
    label: () => `이전 Suite${S.source > 0 ? `: ${S.state.sources[S.source - 1].label}` : " 없음"}`,
    icon: "chevronLeft",
    enabled: () => !addingRow && S.source > 0,
    run: () => switchSource(S.source - 1),
  },
  { id: "row-add", label: "빈 행 하나 추가", text: "R+", enabled: () => !addingRow && !cellEdit && S.state.sources[S.source]?.protection?.protected !== null, run: addSingleRow },
  {
    id: "source-next",
    label: () => `다음 Suite${S.source < S.state.sources.length - 1 ? `: ${S.state.sources[S.source + 1].label}` : " 없음"}`,
    icon: "chevronRight",
    enabled: () => !addingRow && S.source < S.state.sources.length - 1,
    run: () => switchSource(S.source + 1),
  },
];

function svgIcon(name) {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  for (const d of ICONS[name]) {
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

function renderTools() {
  if (!S.state) return;
  fill($("tool-widget"), ...TOOLS.map((t) => {
    if (t === "sep") return h("span", { class: "sep", "aria-hidden": "true" });
    const label = typeof t.label === "function" ? t.label() : t.label;
    return h("button", {
      type: "button",
      title: label,
      "aria-label": label,
      "data-ui-id": `tc.tools.${t.id}`,
      disabled: t.enabled ? !t.enabled() : false,
      onclick: () => t.run(),
    }, t.text ?? svgIcon(t.icon));
  }));
}

// Sidebar tab list: one button per registered source, the current one highlighted.
function renderSourceList() {
  fill($("sheet-tabs"), ...S.state.sources.map((s) => h("button", {
    type: "button", role: "tab", "aria-selected": String(s.index === S.source),
    class: `${s.index === S.source ? "on" : ""} ${s.protection?.protected === true ? "protected" : s.protection?.protected === null ? "protection-unknown" : ""}`, "data-ui-id": "tc.footer.sheets.item",
    "data-ui-instance": s.key || s.sheet, title: `Suite ${s.label} · 시트 탭 ${s.sheet}${s.protection?.protected ? " · 보호 시트: 시트 반영 차단, JSON 저장마다 확인" : s.protection?.protected === null ? " · 보호 확인 실패: 수정 차단" : ""}`,
    // Sheet tabs belong to the sheet view and stay in it.
    onclick: () => { if (s.index !== S.source) switchSource(s.index); else if (S.view === "sources") guard("시트 읽기", loadSheet); },
  }, `${s.protection?.protected ? "보호 · " : s.protection?.protected === null ? "확인 불가 · " : ""}${s.sheet}`)));
  fill($("source-list"), ...S.state.sources.map((s) =>
    h("li", { "data-ui-instance": s.key || s.sheet }, h("button", {
      class: s.index === S.source ? "on" : "",
      "data-ui-id": "tc.sidebar.sources.item",
      title: `Suite ${s.label} · 시트 탭 "${s.sheet}"`,
      onclick: () => openSuite(s.index),
    },
      h("span", { class: "src-name" }, s.label),
      h("span", { class: "src-count" }, `${s.tcCount}`),
      s.sheet !== s.label ? h("span", { class: "src-sheet" }, s.sheet) : null,
    ))));
}

async function openSuite(i) {
  if (i !== S.source) await switchSource(i);
  showView("rows");
}

async function loadTcs() {
  const data = await api("GET", `${src()}/tcs`);
  S.tcs = data.tcs;
  S.issues = data.issues;
  S.snapshot = data.snapshot;
  S.health = data.health;
  S.display = data.view ?? { hiddenColumns: [] };
  if (S.selected && !S.tcs.some((t) => t.id === S.selected)) S.selected = null;
  renderRows();
  renderViewHeader();
  if (S.view === "health") renderHealth();
  renderDetail();
  renderFooter();
  renderDirty();
  if (covOn()) await loadCoverage();
  if (S.view === "rules") await loadRulesView();
  if (S.view === "proposals") await loadProposals();
}

// ---------- rows ----------
function renderRows() {
  if (cellEdit) return;
  const q = $("filter").value.trim().toLowerCase();
  // Search still looks in hidden columns: hiding is display only.
  const hiddenRows = new Set(hiddenTargets("rows"));
  const tcs = S.tcs.filter((tc) => !hiddenRows.has(tc.id) && (!q || tc.id.toLowerCase().includes(q) || Object.values(tc.fields).some((v) => v.toLowerCase().includes(q))));
  const hidden = new Set(hiddenTargets("columns"));
  const cols = columnsFor(S.tcs).filter((c) => !hidden.has(c));
  const exec = new Set(S.state.executionColumns);
  $("row-count").textContent = `${tcs.length} / ${S.tcs.length}개`;
  fill($("rows"),
    h("thead", {}, h("tr", {}, h("th", { title: "TC 정의의 Revision 번호" }, "Rev"), cols.map((c) => h("th", {
      class: `${exec.has(c) ? "exec" : ""} ${S.selectedColumn === c ? "column-selected" : ""}`, "data-column": c,
      onclick: () => showColumn(c), ondblclick: (e) => { e.stopPropagation(); renameColumnInput(e.currentTarget, c); },
      oncontextmenu: (e) => { e.preventDefault(); showColumn(c); columnMenu(e, c); },
    }, c)))),
    h(
      "tbody",
      {},
      tcs.map((tc) =>
        h(
          "tr",
          { class: tc.id === S.selected ? "sel" : "", "data-ui-instance": tc.id, onclick: () => select(tc.id), oncontextmenu: (e) => openRowMenu(e, tc.id) },
          h("td", { class: "muted" }, tc.revision ? `r${tc.revision.rev}` : "-"),
          cols.map((c) => h("td", {
            class: S.selectedCell?.id === tc.id && S.selectedCell.column === c ? "selected-cell" : "",
            "data-column": c,
            title: tc.fields[c] ?? "",
            onclick: () => markSelectedCell(tc.id, c),
            ondblclick: (e) => { e.stopPropagation(); if (c !== S.state.idColumn) editCell(tc, c); },
          }, tc.fields[c] ?? "")),
        ),
      ),
    ),
  );
  fill($("row-issues"),
    S.display.error ? h("li", {}, `열 숨김 설정을 읽지 못해 모든 열을 보입니다: ${S.display.error}`) : null,
    ...S.issues.map((i) => h("li", {}, i)));
}

function deselect() {
  S.selected = null;
  S.selectedColumn = null;
  S.selectedCell = null;
  renderRows();
  if (S.view === "health") renderHealth();
  renderDetail();
}

function select(id, tab) {
  if (cellEdit) return;
  if (S.selectedCell?.id !== id) markSelectedCell(null, null);
  S.selectedColumn = null;
  const unchanged = S.selected === id && (!tab || S.tab === tab);
  S.selected = id;
  if (tab) S.tab = tab;
  // Keep the clicked cell mounted so the browser can dispatch its second click/dblclick.
  for (const row of $("rows").querySelectorAll("tbody tr")) row.classList.toggle("sel", row.dataset.uiInstance === id);
  if (S.view === "health") renderHealth();
  if (!unchanged) renderDetail();
}

function markSelectedCell(id, column) {
  if (cellEdit) return;
  S.selectedCell = id ? { id, column } : null;
  for (const td of $("rows").querySelectorAll("tbody td[data-column]")) {
    td.classList.toggle("selected-cell", td.closest("tr").dataset.uiInstance === id && td.dataset.column === column);
  }
}

function editCell(tc, column) {
  if (cellEdit || addingRow || column === S.state.idColumn) return;
  if (S.state.sources[S.source]?.protection?.protected === null) { say("보호 상태를 확인하지 못해 수정할 수 없습니다.", "err"); return; }
  const cell = [...$("rows").querySelectorAll("tbody tr")].find((row) => row.dataset.uiInstance === tc.id)
    ?.querySelectorAll("td");
  const target = cell && [...cell].find((td) => td.dataset.column === column);
  if (!target) return;
  markSelectedCell(tc.id, column);
  const sourcePath = src();
  let saving = false;
  const initialHeight = target.clientHeight;
  const value = h("textarea", { rows: 1, class: "cell-editor", "aria-label": `${tc.id} · ${column}`, "data-ui-id": "tc.rows.cell.value",
    onclick: (e) => e.stopPropagation(), ondblclick: (e) => e.stopPropagation() });
  value.value = tc.fields[column] ?? "";
  S.selected = null;
  S.selectedColumn = null;
  renderDetail();
  for (const row of $("rows").querySelectorAll("tbody tr")) row.classList.remove("sel");
  const cancel = () => {
    if (saving) return;
    cellEdit = null;
    renderRows();
    say("셀 편집 취소");
  };
  const editing = { tc: tc.id, column, cancel };
  cellEdit = editing;
  const save = async (direction = 0) => {
      if (saving) return;
      const cells = [...$("rows").querySelectorAll("tbody td[data-column]")].filter((td) => td.dataset.column !== S.state.idColumn);
      const next = direction ? cells[cells.indexOf(target) + direction] : undefined;
      const nextId = next?.closest("tr")?.dataset.uiInstance;
      const nextColumn = next?.dataset.column;
      saving = true;
      value.disabled = true;
      // Read the latest row so editing one cell cannot overwrite other recently changed fields.
      try {
        const data = await api("GET", `${sourcePath}/tcs`);
        const current = data.tcs.find((t) => t.id === tc.id);
        if (!current) throw new Error("TC가 없어졌습니다. 다시 불러오세요.");
        if ((current.fields[column] ?? "") !== (tc.fields[column] ?? "")) throw new Error("편집 중 셀 내용이 바뀌었습니다. 취소 후 다시 확인하세요.");
        if (value.value !== (tc.fields[column] ?? "")) {
          await api("PUT", `${sourcePath}/tcs/${enc(tc.id)}`, { fields: { ...current.fields, [column]: value.value } });
          cellEdit = null;
          await loadTcs();
        } else {
          cellEdit = null;
          renderRows();
        }
        say(`${tc.id} · ${column} 수정 완료`, "ok");
        if (nextId && nextColumn) {
          const nextTc = S.tcs.find((t) => t.id === nextId);
          if (nextTc) editCell(nextTc, nextColumn);
        }
      } catch (e) {
        say(`셀 수정 실패: ${e.message}`, "err");
        if (target.isConnected) { cellEdit = editing; value.focus(); }
      } finally {
        saving = false;
        value.disabled = false;
        if (cellEdit === editing && value.isConnected) value.focus();
      }
  };
  value.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape") { e.preventDefault(); cancel(); }
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); save(); }
    if (e.key === "Tab") { e.preventDefault(); save(e.shiftKey ? -1 : 1); }
  });
  target.classList.add("cell-editing");
  fill(target, value);
  const resize = () => {
    value.style.height = "auto";
    value.style.height = `${Math.max(initialHeight, value.scrollHeight)}px`;
  };
  value.addEventListener("input", resize);
  resize();
  say("Enter 반영 · Shift+Enter 줄바꿈 · Tab/Shift+Tab 반영 후 다음/이전 셀 · Esc/바깥 클릭 취소");
  value.focus();
  value.scrollIntoView({ block: "nearest", inline: "nearest" });
}

// ---------- detail ----------
function renderDetail() {
  const box = $("detail");
  if (S.selectedColumn) return;
  if (S.selected) box.setAttribute("data-ui-instance", S.selected);
  else box.removeAttribute("data-ui-instance");
  const tc = S.tcs.find((t) => t.id === S.selected);
  // The right sidebar exists only while a TC is picked; the old content stays during the slide-out.
  $("app").classList.toggle("detail-open", Boolean(tc));
  if (!tc) return;
  const tabs = [
    ["json", "JSON"],
    ["view", "펼친 보기"],
    ["trace", "근거"],
    ["edit", "편집"],
    ["history", "이력"],
  ];
  const body = h("div", { class: "detail-body" });
  fill(box,
    h("div", { class: "detail-head" }, h("strong", {}, tc.id), h("span", { class: "muted" }, ` data/…/tcs/${tc.file}`), tc.revision ? h("span", { class: "badge" }, `r${tc.revision.rev}`) : h("span", { class: "badge dim" }, "이력 없음"),
      h("button", { type: "button", class: "detail-close", title: "닫기 (Esc)", "aria-label": "상세 닫기", "data-ui-id": "tc.detail.close", onclick: deselect }, "×")),
    tc.health ? h("div", { class: "health-box", "data-ui-id": "tc.detail.health" },
      h("div", {}, healthBadge(tc.health), h("span", { class: "muted" }, " TC 품질 상태 (제품 Pass/Fail과 별개)")),
      tc.health.reasons.length ? h("ul", { class: "health-reasons" }, tc.health.reasons.map((r) => h("li", { class: r.state === "UNVERIFIED" ? "muted" : r.state === "BROKEN" || r.state === "CONFLICTED" ? "health-reason-error" : "warn" }, h("b", {}, r.state === "UNVERIFIED" ? "참고" : r.state), ` ${r.detail}`))) : null,
      S.health && !S.health.sheetRead ? h("div", { class: "muted" }, "시트와의 차이는 Spread Sheets 화면에서 확인합니다.") : null) : null,
    h("div", { class: "tabs" }, tabs.map(([k, label]) => h("button", { class: S.tab === k ? "on" : "", "data-ui-id": `tc.detail.tab.${k}`, onclick: () => { S.tab = k; renderDetail(); } }, label))),
    body,
  );
  if (S.tab === "trace") {
    const scope = S.state.sources[S.source].scope;
    body.append("Safe-room 근거를 읽는 중…");
    api("POST", "/trace", { action: "reverse", scope, id: tc.id }).then(({ impacts }) => {
      fill(body, impacts.length ? impacts.map(i => h("p", {},
        h("strong", {}, i.reasons.join(" · ") || "확정"), " ",
        h("a", { href: "/safe-room?trace=" + encodeURIComponent(i.uid), target: "_blank", rel: "noopener" },
          i.path + " · " + (i.current?.line ?? i.line) + "행 ↗"), h("br"), i.raw)) : "확정한 근거 없음");
      renderExpanded(body, tc);
    }, () => fill(body, "근거를 읽지 못했습니다."));
  }
  if (S.tab === "json") body.append(h("pre", { class: "code" }, JSON.stringify({ schemaVersion: 1, id: tc.id, fields: tc.fields }, null, 2)));
  if (S.tab === "view") renderExpanded(body, tc);
  if (S.tab === "edit") renderEditor(body, tc);
  if (S.tab === "history") renderHistory(body, tc);
}

function renderExpanded(body, tc) {
  for (const [k, v] of Object.entries(tc.fields)) {
    const ex = tc.expanded[k];
    const isCtx = k === S.state.contextColumn && tc.context;
    let shown = v;
    if (ex) shown = ex.text;
    if (isCtx && tc.context.value && /^\s*[{[]/.test(v)) shown = JSON.stringify(tc.context.value, null, 2);
    body.append(
      h("div", { class: "field" },
        h("div", { class: "field-name" }, k, ex ? h("span", { class: "badge" }, "조각 펼침") : null),
        h("pre", { class: "field-val" }, shown === "" ? "—" : shown),
        ex?.unknown.length ? h("div", { class: "warn" }, `모르는 조각: ${ex.unknown.map((u) => "@" + u).join(", ")}`) : null,
        isCtx && tc.context.errors.length ? h("div", { class: "warn" }, `맥락 오류: ${tc.context.errors.join("; ")}`) : null,
      ),
    );
  }
}

// ---------- 맥락 낱말 ↔ Key-tagger 용어 (REQ-0084) ----------
// KT 서버의 채널을 부른다. DB 스냅샷과 Key 노트는 KT 것이고, TC 화면은 읽기와 초안 생성만 한다.
async function kt(channel, ...args) {
  const session = await (await fetch("/api/key-tagger/session")).json();
  const res = await fetch(`/api/key-tagger/call/${encodeURIComponent(channel)}`, {
    method: "POST", headers: { "content-type": "application/json", "X-Key-Tagger-Token": session.token }, body: JSON.stringify({ args }),
  });
  const data = await res.json().catch(() => null);
  if (!data?.ok) throw new Error(data?.error ?? `Key-tagger 오류 ${res.status}`);
  return data.value;
}

function contextWords(value) {
  return [...new Set([value?.words, value?.db].flatMap((v) => (Array.isArray(v) ? v : [])).filter((w) => typeof w === "string" && w.trim()))];
}

function replaceWord(cell, from, to) {
  if (!/^\s*\{/.test(cell)) return cell.split(/([,\n])/).map((part) => (part.trim() === from ? part.replace(from, () => to) : part)).join("");
  const value = JSON.parse(cell);
  for (const key of ["words", "db"]) if (Array.isArray(value[key])) value[key] = value[key].map((w) => (w === from ? to : w));
  return JSON.stringify(value);
}

// 모든 Suite TC의 맥락 낱말.
async function loadContext() {
  const tcs = [];
  for (const s of S.state.sources) {
    const data = await api("GET", `/sources/${s.index}/tcs`);
    for (const t of data.tcs) {
      const words = contextWords(t.context?.value);
      if (words.length) tcs.push({ suite: s.label, source: s.index, id: t.id, words });
    }
  }
  return { suites: S.state.sources.map((s) => s.label), tcs };
}

async function acceptWord(targets, from, to) {
  const column = S.state.contextColumn;
  for (const source of new Set(targets.map((t) => t.source))) {
    const data = await api("GET", `/sources/${source}/tcs`);
    for (const target of targets.filter((t) => t.source === source)) {
      const current = data.tcs.find((t) => t.id === target.id);
      if (!current) throw new Error(`${target.id}가 없어졌습니다. 다시 여세요.`);
      const next = replaceWord(current.fields[column] ?? "", from, to);
      if (next !== current.fields[column]) await api("PUT", `/sources/${source}/tcs/${enc(target.id)}`, { fields: { ...current.fields, [column]: next } });
    }
  }
  await loadTcs();
}

let terms = [];
let termSuites = { suites: [], tcs: [] };
async function loadTerms() {
  [terms, termSuites] = await Promise.all([kt("tc:terms"), loadContext()]);
  renderTerms();
}

// Key-tagger CSV 셀 클릭(DataGrid.tsx)과 같은 동작: 끌어서 선택 중이면 두고, 같은 알림 id를 쓴다.
async function copyTerm(value) {
  if (value === "" || window.getSelection()?.toString()) return;
  try {
    await navigator.clipboard.writeText(value);
    toast.success("클립보드에 저장했습니다", { id: "cell-copy" });
  } catch {
    toast.error("클립보드에 저장하지 못했습니다", { id: "cell-copy" });
  }
}

// Suite별 표: 그 Suite TC의 맥락에 제목이 적힌 문서.
// Key-tagger 호환 검색: 아래에 표 하나를 더해 Safe-room(태그·핀)·Key-tagger(CSV 태깅)에서 작성한 문서를 함께 찾는다.
const TERM_ORIGIN = { tag: ["room", "Safe-room"], pin: ["room", "Safe-room"], column: ["kt", "Key-tagger"] };
function renderTerms() {
  const q = $("terms-search").value.trim().toLowerCase();
  const matched = terms.filter((t) => `${t.title}
${t.definition}`.toLowerCase().includes(q));
  const found = matched.filter((t) => !t.unknown);
  const used = termSuites.suites.map((suite) => [suite, new Set(termSuites.tcs.filter((t) => t.suite === suite).flatMap((t) => t.words))]);
  const groups = used.map(([suite, words]) => [suite, found.filter((t) => words.has(t.title)), false]);
  // TC에서 만든 문서는 Suite 표에 있다. 어느 맥락에도 없게 된 것만 아래 표에 남겨 잃지 않는다.
  if ($("terms-compat").checked) groups.push(["Safe-room · Key-tagger", found.filter((t) => t.origin !== "tc" || !used.some(([, words]) => words.has(t.title))), true]);
  // 맥락 기능 이전에 만든 문서는 Suite·호환 표에 섞지 않고 가장 아래에 둔다.
  if (terms.some((t) => t.unknown)) groups.push(["(정체불명)", matched.filter((t) => t.unknown), false]);
  const cell = (value) => h("td", {}, value ? h("button", { type: "button", class: "term-copy", title: "눌러서 복사", onclick: () => copyTerm(value) }, value) : "—");
  const row = (t, mixed) => {
    const [kind, from] = (mixed && TERM_ORIGIN[t.origin]) || [];
    return h("tr", { class: kind ? `term-${kind}` : "", title: `${from ? `${from} · ` : ""}제품 ${t.product === "none" ? "미분류" : t.product}` }, cell(t.title), cell(t.definition));
  };
  fill($("terms-groups"), groups.map(([name, list, mixed]) => h("section", { "data-ui-id": "tc.terms.group", "data-ui-instance": name, class: name === "(정체불명)" ? "term-unknown" : "" },
    h("h3", {}, name, " ", h("span", { class: "muted" }, `${list.length}`),
      // 색만으로 구분하지 않도록 범례를 함께 둔다(행 title에도 출처가 있다).
      mixed ? [h("span", { class: "term-legend term-room" }, "Safe-room"), h("span", { class: "term-legend term-kt" }, "Key-tagger")] : null),
    h("div", { class: "table-wrap" }, h("table", { class: "grid term-grid" },
      h("thead", {}, h("tr", {}, h("th", {}, "JSON 제목"), h("th", {}, "Summary"))),
      h("tbody", {}, list.length ? list.map((t) => row(t, mixed)) : h("tr", {}, h("td", { colspan: 2, class: "muted" }, q ? "검색 결과 없음" : "문서 없음"))))))));
}

function renderEditor(body, tc) {
  const cols = columnsFor(S.tcs);
  const inputs = new Map();
  const form = h("form", { class: "editor", onsubmit: (e) => e.preventDefault() });
  for (const c of cols) {
    const ro = c === S.state.idColumn;
    const ta = h("textarea", { rows: Math.min(8, Math.max(1, (tc.fields[c] ?? "").split("\n").length)), readonly: ro });
    ta.value = tc.fields[c] ?? "";
    inputs.set(c, ta);
    form.append(h("label", { class: "field" }, h("div", { class: "field-name" }, c, S.state.executionColumns.includes(c) ? h("span", { class: "badge dim" }, "실행 값") : null), ta));
  }
  const raw = h("textarea", { class: "raw", rows: 16 });
  raw.value = JSON.stringify(tc.fields, null, 2);
  let rawMode = false;
  const toggle = h("button", { type: "button", onclick: () => {
    rawMode = !rawMode;
    if (rawMode) raw.value = JSON.stringify(Object.fromEntries([...inputs].map(([k, t]) => [k, t.value])), null, 2);
    form.classList.toggle("hide", rawMode);
    raw.classList.toggle("hide", !rawMode);
    toggle.textContent = rawMode ? "양식으로" : "JSON 원문으로";
  } }, "JSON 원문으로");
  raw.classList.add("hide");

  const save = h("button", { type: "button", class: "primary", onclick: () => guard(`${tc.id} 저장`, async () => {
    const fields = rawMode ? JSON.parse(raw.value) : Object.fromEntries([...inputs].map(([k, t]) => [k, t.value]));
    await api("PUT", `${src()}/tcs/${enc(tc.id)}`, { fields });
    await loadTcs();
  }) }, "JSON에 저장");
  body.append(
    h("p", { class: "muted" }, "저장은 로컬 JSON만 바꿉니다. 시트에는 쓰지 않습니다."),
    h("div", { class: "toolbar" }, save, toggle),
    form,
    raw,
  );
}

async function renderHistory(body, tc) {
  body.append(h("p", { class: "muted" }, "불러오는 중…"));
  let data;
  try {
    data = await api("GET", `${src()}/tcs/${enc(tc.id)}/history`);
  } catch (e) {
    fill(body, h("p", { class: "warn" }, e.message));
    return;
  }
  if (S.selected !== tc.id || S.tab !== "history") return;
  const out = h("div", {});
  const label = (r) => (r.kind === "deleted" ? "삭제" : r.kind === "restore" ? `복원(r${r.from})` : { json: "JSON", sheet: "시트", both: "양쪽", baseline: "기준" }[r.via] ?? "sync");
  const list = h("ol", { class: "revs", reversed: true });
  for (const r of [...data.revisions].reverse()) {
    const panel = h("div", { class: "rev-panel" });
    list.append(
      h("li", {},
        h("div", { class: "rev-head" },
          h("strong", {}, `r${r.rev}`), " ", h("span", { class: "badge" }, label(r)), " ", h("span", { class: "muted" }, new Date(r.at).toLocaleString()),
          r.changed.length ? h("span", { class: "muted" }, ` · 바뀐 필드: ${r.changed.join(", ")}`) : null,
        ),
        r.kind === "deleted" ? null : h("div", { class: "toolbar" },
          h("button", { onclick: () => fill(panel, h("pre", { class: "code" }, JSON.stringify(r.fields, null, 2))) }, "내용 보기"),
          h("button", { onclick: () => restorePreview(tc.id, r.rev, panel) }, "이 시점으로 복원…"),
        ),
        panel,
      ),
    );
  }
  out.append(h("p", { class: "muted" }, "이력은 현재 JSON 파일과 분리해 TC ID별로 누적 보관합니다. 적용(sync)·복원 시 기록됩니다."), h("p", { class: "muted" }, `실행 값 열(${data.executionColumns.join(", ") || "없음"})은 Revision을 올리지 않고 복원해도 지금 값이 유지됩니다.`), data.revisions.length ? list : h("p", {}, "아직 이력이 없습니다. 적용(sync)하면 기록됩니다."));
  fill(body, out);
}

async function restorePreview(id, rev, panel) {
  try {
    const r = await api("POST", `${src()}/tcs/${enc(id)}/restore`, { rev });
    if (r.changes.length === 0) {
      fill(panel, h("p", { class: "muted" }, "지금 JSON의 정의가 이미 같습니다."));
      return;
    }
    fill(panel,
      diffTable(r.changes),
      h("div", { class: "toolbar" }, h("button", { class: "primary", onclick: () => guard(`${id} r${rev}로 복원`, async () => {
        await api("POST", `${src()}/tcs/${enc(id)}/restore`, { rev, apply: true });
        await loadTcs();
      }) }, "JSON에 복원 적용"), h("span", { class: "muted" }, "시트에는 쓰지 않습니다.")),
    );
  } catch (e) {
    fill(panel, h("p", { class: "warn" }, e.message));
  }
}

function diffTable(changes) {
  return h("table", { class: "grid diff" },
    h("thead", {}, h("tr", {}, h("th", {}, "필드"), h("th", {}, "전"), h("th", {}, "후"))),
    h("tbody", {}, changes.map((c) => h("tr", {}, h("td", {}, c.field), h("td", { class: "before" }, c.before), h("td", { class: "after" }, c.after)))),
  );
}

// ---------- send to a new sheet tab ----------
let sending = false;
async function exportSheet() {
  const path = `${src()}/export-sheet`;
  const p = await api("POST", path, {});
  openModal({
    id: "export-sheet",
    title: "Spread Sheet 전송",
    body: [
      h("p", {}, `"${BOOK.name}" 스프레드시트에 새 탭 "${p.name}"을 만들고 TC ${p.rows}행을 씁니다.`),
      h("p", { class: "muted" }, "기존 탭은 바꾸지 않습니다. 숨긴 열·행도 함께 보냅니다. 같은 이름이 있으면 (2), (3)…을 붙입니다."),
    ],
    actions: [{ label: "취소" }, { label: "전송", kind: "primary", run: () => {
      if (sending) return false;
      sending = true;
      return guard("Spread Sheet 전송", async () => {
        const r = await api("POST", path, { apply: true });
        return `새 탭 "${r.name}" · ${r.rows}행`;
      }).finally(() => { sending = false; });
    } }],
  });
  return `새 탭 "${p.name}" · ${p.rows}행`;
}

// ---------- sources: the sheet as it is now, and whether to take it into JSON ----------
// Reading writes nothing; the sheet is never written from this screen.
// 시트 탭을 누르거나 새로 읽으면 Suite의 JSON을 시트에 바로 맞추고, 다시 읽어 같은지 확인한다(REQ-0084).
// 값이 사라지거나 TC가 지워질 때만 멈추고 사람이 누른다. 미리 보기가 겹치면 적용이 거절되므로 차례로 돈다.
let sheetQueue = Promise.resolve();
function loadSheet() {
  const source = S.source;
  const run = sheetQueue.then(() => syncSheet(source));
  sheetQueue = run.catch(() => {});
  return run;
}

async function readSheet(source) {
  const data = await api("POST", `/sources/${source}/pull`, {});
  S.sheet = { source, at: new Date(), ...data };
  if (source === S.source && S.view === "sources") renderSources();
  return S.sheet;
}

const differences = (p) => p.add.length + p.change.length + p.remove.length;

async function syncSheet(source) {
  const p = await readSheet(source);
  const n = differences(p);
  if (!n) return `시트와 Suite가 같음(${p.rows.length}행)`;
  if (p.blockers.length) throw new Error(`시트를 맞추지 못함: ${p.blockers.join(" / ")}`);
  const lost = lostCells(p);
  if (lost || p.remove.length) return `확인 필요: 사라지는 칸 ${lost}개 · 삭제될 TC ${p.remove.length}개`;
  return applySheet(p);
}

async function applySheet(p) {
  const n = differences(p);
  await api("POST", `/sources/${p.source}/pull`, { apply: true, planId: p.planId, allowDeletes: p.remove.length, allowClears: p.cleared });
  const s = S.state.sources[p.source];
  workOrigins.set(s.key || s.sheet, "이번 세션에서 시트를 적용함");
  await loadState();
  if (p.source === S.source) { S.selected = null; await loadTcs(); }
  const after = await readSheet(p.source);
  if (differences(after)) throw new Error(`반영 뒤에도 ${differences(after)}행이 다름. 시트를 다시 읽으세요`);
  S.sheet.applied = n;
  if (p.source === S.source && S.view === "sources") renderSources();
  return `${n}행 반영, 시트와 Suite가 같음을 확인`;
}

function sheetTable(p) {
  const changed = new Map(p.change.map((c) => [c.id, new Map(c.changes.map((x) => [x.field, x.before]))]));
  const added = new Set(p.add);
  const row = (id, fields, label, cls, before) => h("tr", { "data-ui-instance": id },
    h("td", {}, label ? h("span", { class: `badge ${cls}` }, label) : null),
    p.headers.map((c) => h("td", {
      class: before?.has(c) ? "cell-out" : "",
      title: before?.has(c) ? `지금 JSON: ${before.get(c) || "(빈 칸)"}` : fields[c] ?? "",
    }, fields[c] ?? "")));
  return h("div", { class: "table-wrap", "data-ui-id": "tc.sources.table" }, h("table", { class: "grid" },
    h("thead", {}, h("tr", {}, h("th", {}, "반영"), p.headers.map((c) => h("th", {}, c)))),
    h("tbody", {},
      p.rows.map((r) => added.has(r.id) ? row(r.id, r.fields, "새 행", "st-add")
        : changed.has(r.id) ? row(r.id, r.fields, "바뀜", "st-update", changed.get(r.id))
        : row(r.id, r.fields)),
    )));
}

function renderSources() {
  if (!S.state) return;
  const box = $("sources");
  const st = S.state;
  const s = st.sources[S.source];
  const p = S.sheet?.source === S.source ? S.sheet : null;
  const n = p ? differences(p) : 0;
  const lost = p ? lostCells(p) : 0;
  const apply = n && !p.blockers.length ? h("button", { type: "button", class: "primary", "data-ui-id": "tc.sources.apply" },
    lost || p.remove.length ? `${lost}칸 비움 · TC ${p.remove.length}개 삭제하고 시트에 맞추기` : "시트에 맞추기") : null;
  apply?.addEventListener("click", () => guard("시트를 JSON에 적용", () => { apply.disabled = true; return applySheet(p); }));
  fill(box,
    h("div", { class: "toolbar sheet-bar" },
      h("strong", {}, `시트 탭 "${s.sheet}"`),
      h("span", { class: "muted", "data-ui-id": "tc.sources.summary" }, p
        ? `${p.at.toLocaleTimeString()}에 읽음 · ${p.rows.length}행 · 새 행 ${p.add.length} · 바뀜 ${p.change.length} · 시트에 없음 ${p.remove.length}`
        : "시트를 읽는 중…"),
      p && !n ? h("strong", { class: "sync-ok", role: "status", "data-ui-id": "tc.sources.synced" }, p.applied ? `✓ 시트와 같음 (방금 ${p.applied}행 반영)` : "✓ 시트와 같음") : null,
      p && n ? h("strong", { class: "warn", role: "status" }, `✗ 시트와 다름 ${n}행`) : null,
      h("button", { type: "button", "data-ui-id": "tc.sources.reload", onclick: () => guard("시트 읽기", loadSheet) }, "시트 새로 읽기"),
      apply,
    ),
    p?.blockers.length ? h("div", { class: "banner err" }, h("strong", {}, "차단: "), p.blockers.join(" / ")) : null,
    lost ? h("div", { class: "banner err" }, `시트에 맞추면 다른 칸으로 옮겨지지 않고 사라지는 값이 ${lost}개 있어 자동으로 맞추지 않았습니다.`) : null,
    // Not rows of the sheet, so not in its table; applying still deletes them.
    p?.remove.length ? h("div", { class: "banner warn" }, `시트에는 없고 JSON에만 있어 맞추면 삭제(자동으로 지우지 않음): ${p.remove.join(", ")}`) : null,
    p?.issues.length ? h("ul", { class: "issues" }, p.issues.map((i) => h("li", {}, i))) : null,
    s.issues.length ? h("ul", { class: "issues" }, s.issues.map((i) => h("li", {}, i))) : null,
    p ? sheetTable(p) : null,
  );
}

async function switchSource(i) {
  if (cellEdit) return;
  S.selectedColumn = null;
  S.selectedCell = null;
  S.source = Number(i);
  S.selected = null;
  renderSourceList();
  renderTools();
  await guard("TC 불러오기", loadTcs);
  if (S.view === "sources") showView("sources");
}

// ---------- wiring ----------
mountHelp($("help-slot"));
$("sidebar-toggle").addEventListener("click", () => {
  const collapsed = $("app").classList.toggle("sidebar-collapsed");
  $("sidebar-content").hidden = collapsed;
  $("sidebar-toggle").setAttribute("aria-expanded", String(!collapsed));
  $("sidebar-toggle").setAttribute("aria-label", collapsed ? "사이드바 펼치기" : "사이드바 접기");
});
$("brand-home").addEventListener("click", () => { showView("home"); window.dispatchEvent(new Event("tc-home")); });
// The home picture with Help off (REQ-0098) opens the current Suite.
window.addEventListener("tc-default", () => { if (S.state) showView("rows"); });
$("views").addEventListener("click", (e) => {
  const v = e.target.closest("button")?.dataset.view;
  if (v && S.state) showView(v); // nothing to draw until the first load
});
$("filter").addEventListener("input", renderRows);
$("terms-search").addEventListener("input", renderTerms);
$("terms-compat").checked = localStorage.getItem("tc.terms.compat") === "1";
$("terms-compat").addEventListener("change", (e) => { localStorage.setItem("tc.terms.compat", e.target.checked ? "1" : "0"); renderTerms(); });
$("context").addEventListener("click", () => window.dispatchEvent(new CustomEvent(OPEN_CONTEXT, { detail: { load: loadContext, accept: acceptWord } })));
$("health-filter").addEventListener("change", renderHealth);
$("rules-preview").addEventListener("click", () => guard("규칙 탭 Preview", rulesPreview));
$("rules-apply").addEventListener("click", () => guard("규칙 적용", rulesApply));
$("prop-filter").addEventListener("change", renderProposals);
for (const id of ["cov-a", "cov-b"]) $(id).addEventListener("change", () => {
  S.cov[id === "cov-a" ? "a" : "b"] = $(id).value;
  if (S.cov.a === S.cov.b) S.cov[id === "cov-a" ? "b" : "a"] = S.state.axes.find((x) => x !== $(id).value) ?? "";
  S.cov.cell = null;
  guard("Coverage", loadCoverage);
});
$("import-file").addEventListener("change", (e) => {
  const files = [...e.target.files];
  e.target.value = "";
  if (files.length) importFiles(files);
});
$("manage").addEventListener("click", () => manageModal("save"));
$("dirty").addEventListener("click", () => manageModal("save"));
document.addEventListener("keydown", (e) => {
  if (cellEdit && !MODAL.close) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s" && !document.body.hasAttribute("data-inspecting")) {
    e.preventDefault();
    if (!MODAL.close) manageModal("save");
    return;
  }
  if (e.key !== "Escape" || document.body.hasAttribute("data-inspecting")) return;
  if (closeMenu()) return;
  if (MODAL.close) return (MODAL.back ?? MODAL.close)();
  if (S.selected && !e.target.closest?.("input, textarea, select")) deselect();
});
// The columns button toggles its own menu, so a press on it must not close the menu first.
window.addEventListener("pointerdown", (e) => { if (!e.target.closest?.(".ctx-menu, #columns-btn")) closeMenu(); });
window.addEventListener("blur", () => closeMenu());
let detailPointerGesture = false;
document.addEventListener("pointerdown", (e) => {
  detailPointerGesture = e.composedPath().includes($("detail-wrap"));
}, true);
document.addEventListener("pointerup", (e) => {
  detailPointerGesture ||= e.composedPath().includes($("detail-wrap"));
}, true);
window.addEventListener("pointercancel", () => { detailPointerGesture = false; }, true);
window.addEventListener("blur", () => { detailPointerGesture = false; });
document.addEventListener("click", (e) => {
  const touchedDetail = detailPointerGesture;
  detailPointerGesture = false;
  if ((!S.selected && !S.selectedColumn) || document.body.hasAttribute("data-inspecting")) return;
  // Text selection can end outside the panel and retarget click to a common ancestor.
  if (touchedDetail && e.detail > 0) return;
  // A tab can replace its own DOM before this listener runs. Preserve the original click origin.
  if (e.composedPath().includes($("detail-wrap"))) return;
  if (e.target.closest("#detail-wrap, #rows tbody tr, #rows thead th, #health-table tbody tr, #modal-root, #menu-root, [data-dev-inspector]")) return;
  deselect();
});
// An outside click cancels this draft; that click must not also open a TC sidebar.
document.addEventListener("click", (e) => {
  if (cellEdit && !e.target.closest(".cell-editor, #modal-root, [data-dev-inspector]")) {
    cellEdit.cancel();
    e.preventDefault();
    e.stopImmediatePropagation();
  }
}, true);
guard("데이터 읽기", async () => {
  BOOK = (await api("GET", "/books")).books.find((b) => b.focused);
  await loadState();
  const params = new URLSearchParams(location.search);
  const scope = params.get("scope"), id = params.get("case");
  if (!scope || !id) return loadTcs();
  const matches = S.state.sources.filter(s => s.scope === scope);
  if (matches.length !== 1) throw Error("연결한 Suite가 없거나 중복됩니다.");
  S.source = matches[0].index;
  renderSourceList();
  await loadTcs();
  showView("rows");
  if (S.issues.length || !S.tcs.some(t => t.id === id)) throw Error("연결한 TC가 없거나 Suite에 오류가 있습니다.");
  select(id, "trace");
  document.querySelector("tr.sel")?.scrollIntoView({ block: "center" });
});

// ---------- footer ----------
function renderFooter() {
  if (!S.state) return;
  const s = S.state.sources[S.source];
  if (!s) return;
  $("footer-info").textContent = `${BOOK.name} · Suite ${s.label} · 시트 탭 "${s.sheet}" · TC ${S.tcs.length}개 · 마지막 적용 ${s.syncedAt ? new Date(s.syncedAt).toLocaleString() : "없음"}`;
}

// ---------- modal ----------
// One modal at a time. actions: [{ label, kind?: "primary"|"danger", run?: () => any, disabled? }];
// an action without run just closes. run may return false to keep the modal open.
const MODAL = { close: null };
// back: what Esc does in a window opened from another one.
function openModal({ id, title, body, actions = [], back }) {
  if (MODAL.close) MODAL.close();
  const close = () => {
    backdrop.remove();
    MODAL.close = null;
    MODAL.back = null;
    if (prevFocus?.isConnected) prevFocus.focus();
  };
  const prevFocus = document.activeElement;
  const buttons = actions.map((a) => h("button", {
    type: "button",
    class: a.kind ?? "",
    disabled: a.disabled,
    onclick: async () => {
      if (!a.run) return close();
      const keep = await a.run();
      if (keep !== false) close();
    },
  }, a.label));
  const dialog = h("div", { class: "modal", role: "dialog", "aria-modal": "true", "aria-label": title, "data-ui-id": `tc.modal.${id}` },
    h("header", {}, title, h("button", { type: "button", "aria-label": "닫기", onclick: close }, "×")),
    h("div", { class: "modal-body" }, body),
    buttons.length ? h("footer", {}, buttons) : null,
  );
  // Close on a click outside only when the press also started outside: dragging out of the modal keeps it open.
  let pressedOutside = false;
  const backdrop = h("div", { class: "modal-backdrop",
    onpointerdown: (e) => { pressedOutside = e.target === backdrop; },
    onclick: (e) => { if (pressedOutside && e.target === backdrop) close(); pressedOutside = false; } }, dialog);
  $("modal-root").append(backdrop);
  MODAL.close = close;
  MODAL.back = back ? () => { close(); back(); } : null;
  (dialog.querySelector("input, .primary, .danger") ?? buttons.at(-1))?.focus();
  return close;
}

// ---------- row context menu and delete ----------
function closeMenu() {
  const had = $("menu-root").firstChild !== null;
  $("menu-root").replaceChildren();
  return had;
}

function openRowMenu(e, id) {
  if (e.target.closest(".cell-editor")) return; // Keep the native text editing menu.
  e.preventDefault();
  if (cellEdit) return;
  closeMenu();
  const column = e.target.closest("td")?.dataset.column;
  const tc = S.tcs.find((t) => t.id === id);
  const menu = h("div", { class: "ctx-menu", role: "menu", "data-ui-id": "tc.rows.menu", "data-ui-instance": id },
    h("button", { type: "button", role: "menuitem", "data-ui-id": "tc.rows.menu.edit", disabled: !column || column === S.state.idColumn,
      onclick: () => { closeMenu(); if (tc) editCell(tc, column); } }, "편집"),
    h("button", { type: "button", role: "menuitem", onclick: () => { closeMenu(); select(id); } }, "열기"),
  );
  $("menu-root").append(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(e.clientX, innerWidth - r.width - 8)}px`;
  menu.style.top = `${Math.min(e.clientY, innerHeight - r.height - 8)}px`;
  menu.querySelector("button")?.focus();
}

let addingRow = false;
async function addSingleRow() {
  if (addingRow || cellEdit) return;
  addingRow = true;
  renderTools();
  try {
    const result = await api("POST", `${src()}/rows`, {});
    $("filter").value = "";
    await loadTcs();
    await loadState();
    showView("rows");
    const row = [...$("rows").querySelectorAll("tbody tr")].find((r) => r.dataset.uiInstance === result.id);
    row?.scrollIntoView({ block: "nearest" });
    say("빈 행 하나를 추가했습니다.", "ok");
  } catch (e) { say(e.message, "err"); }
  finally { addingRow = false; renderTools(); }
}

async function showColumn(column) {
  if (cellEdit) return;
  markSelectedCell(null, null);
  S.selected = null; S.selectedColumn = column;
  $("app").classList.add("detail-open");
  $("detail").setAttribute("data-ui-instance", column);
  fill($("detail"), h("div", { class: "detail-head" }, h("strong", {}, column), h("button", { onclick: deselect, "aria-label": "상세 닫기" }, "×")), h("p", { class: "muted" }, "공통 컬럼 설정 JSON · 인증정보를 제외한 표시용 정보"));
  try {
    const metadata = await api("GET", "/columns");
    if (S.selectedColumn !== column) return;
    $("detail").append(h("pre", { class: "code", "data-ui-id": "tc.detail.column.json" }, JSON.stringify({ selectedColumn: column, ...metadata }, null, 2)));
  } catch (e) { if (S.selectedColumn === column) say(e.message, "err"); }
  for (const th of $("rows").querySelectorAll("thead th")) th.classList.toggle("column-selected", th.dataset.column === column);
}

function renameColumnInput(th, from) {
  if (cellEdit || th.querySelector("input")) return;
  const input = h("input", { type: "text", value: from, "aria-label": "컬럼 이름" });
  input.addEventListener("click", (e) => e.stopPropagation());
  input.addEventListener("dblclick", (e) => e.stopPropagation());
  input.addEventListener("blur", () => { if (input.isConnected) fill(th, from); });
  input.addEventListener("keydown", (e) => {
    e.stopPropagation(); if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape") { e.preventDefault(); fill(th, from); }
    if (e.key !== "Enter") return;
    e.preventDefault(); const to = input.value.trim(); fill(th, from);
    if (!to || to === from) return;
    openModal({ id: "column-rename", title: "컬럼 이름 변경", body: [h("p", {}, "정말 이름을 바꾸겠습니까?"), h("p", {}, `${from} → ${to}`), h("p", { class: "muted" }, "공통 설정과 모든 Suite의 로컬 TC 필드 이름을 바꿉니다. 시트의 열 이름은 별도로 맞춰야 하며, Preview에서 확인 전 적용하지 마세요.")],
      actions: [{ label: "취소" }, { label: "확인", kind: "primary", run: async () => {
        try { await api("POST", "/columns", { from, to }); S.selectedColumn = null; await loadState(); await loadTcs(); showColumn(to); }
        catch (e) { say(e.message, "err"); return false; }
      } }] });
  });
  fill(th, input); input.focus(); input.select();
}

function columnMenu(e, column) {
  closeMenu();
  const menu = h("div", { class: "ctx-menu", role: "menu", "data-ui-id": "tc.columns.menu" },
    h("button", { onclick: () => { closeMenu(); const th = [...$("rows").querySelectorAll("thead th")].find((t) => t.dataset.column === column); if (th) renameColumnInput(th, column); } }, "이름 변경"),
    h("button", { disabled: column === S.state.idColumn, onclick: () => { closeMenu(); const n = S.tcs.filter((tc) => (tc.fields[column] ?? "").trim()).length; if (n) confirmHide(column, n); else setColumnHidden(column, true); } }, "열 숨기기"));
  $("menu-root").append(menu);
  menu.style.left = `${Math.max(8, Math.min(e.clientX, innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(e.clientY, innerHeight - menu.offsetHeight - 8))}px`;
}

// ---------- import (불러오기) ----------
// Each file may hold one TC ({schemaVersion?, id, fields}) or an array of them.
async function importFiles(files) {
  const records = [];
  const local = [];
  for (const f of files) {
    let data;
    try {
      data = JSON.parse((await f.text()).replace(/^﻿/, ""));
    } catch (e) {
      local.push({ name: f.name, id: null, action: "invalid", changed: [], reason: `JSON이 아님 (${e.message})` });
      continue;
    }
    const list = Array.isArray(data) ? data : [data];
    list.forEach((r, i) => records.push({ ...(typeof r === "object" && r !== null ? r : {}), name: list.length > 1 ? `${f.name} [${i + 1}]` : f.name }));
  }
  let plan = { planId: null, counts: { add: 0, update: 0, same: 0, invalid: 0 }, items: [] };
  if (records.length) {
    try {
      plan = await api("POST", `${src()}/import`, { records });
    } catch (e) {
      say(`불러오기 실패: ${e.message}`, "err");
      return;
    }
  }
  const items = [...plan.items, ...local];
  const counts = { ...plan.counts, invalid: plan.counts.invalid + local.length };
  const writes = counts.add + counts.update;
  const ACT = { add: ["추가", "act-add"], update: ["수정", "act-update"], same: ["같음", "act-same"], invalid: ["건너뜀", "act-invalid"] };
  openModal({
    id: "import",
    back: () => manageModal("load"),
    title: `JSON 불러오기 · Suite ${S.state.sources[S.source].label}`,
    body: [
      h("p", {}, `파일 ${files.length}개 · 추가 ${counts.add} · 수정 ${counts.update} · 같음 ${counts.same} · 건너뜀 ${counts.invalid}`),
      h("p", { class: "muted" }, "로컬 JSON만 바뀝니다. 수정은 파일 내용으로 TC 전체를 바꿉니다. 시트에는 쓰지 않습니다."),
      h("table", { class: "grid diff" },
        h("thead", {}, h("tr", {}, h("th", {}, "파일"), h("th", {}, "ID"), h("th", {}, "동작"), h("th", {}, "내용"))),
        h("tbody", {}, items.map((x) => h("tr", {},
          h("td", {}, x.name), h("td", {}, x.id ?? "—"),
          h("td", { class: ACT[x.action][1] }, ACT[x.action][0]),
          h("td", { class: "muted" }, x.action === "invalid" ? x.reason : x.action === "same" ? "" : x.changed.join(", "))))),
      ),
    ],
    actions: [
      { label: "취소" },
      { label: writes ? `${writes}개 가져오기` : "가져올 것 없음", kind: "primary", disabled: !writes, run: () => guard("불러오기", async () => {
        const r = await api("POST", `${src()}/import`, { records, apply: true, planId: plan.planId });
        const s = S.state.sources[S.source];
        workOrigins.set(s.key || s.sheet, `이번 세션에서 가져옴: ${[...new Set(plan.items.filter((x) => x.action === "add" || x.action === "update").map((x) => x.name))].join(", ")} · 기존 TC와 합침`);
        await loadTcs();
        await loadState();
        return `${r.applied}개 반영`;
      }) },
    ],
  });
}

// ---------- export (내보내기) ----------
function download(name, blob) {
  const a = h("a", { href: URL.createObjectURL(blob), download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

// One saved state as TC files: a single TC as .json, more as a .zip.
async function exportSnapshot(x) {
  const s = S.state.sources[S.source];
  await guard("내보내기", async () => {
    const { files } = await api("GET", `${src()}/snapshots/${x.id}/export`);
    if (!files.length) throw new Error("저장 기록에 TC가 없습니다.");
    const te = new TextEncoder();
    const folder = (s.key || s.sheet).replace(/[\\/:*?"<>|]/g, "_");
    const out = files.map((f) => ({ name: `${folder}/${f.name}`, data: te.encode(JSON.stringify(f.record, null, 2) + "\n") }));
    if (out.length === 1) download(files[0].name, new Blob([out[0].data], { type: "application/json" }));
    else download(`tc-${folder}-${x.id}.zip`, makeZip(out));
    return `TC ${out.length}개`;
  });
}

// Minimal ZIP writer (stored, no compression; UTF-8 names). Enough for a few thousand small JSON files.
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function makeZip(files) {
  const te = new TextEncoder();
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const name = te.encode(f.name);
    const crc = crc32(f.data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(8, 0, true); // stored
    local.setUint16(10, time, true);
    local.setUint16(12, date, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, f.data.length, true);
    local.setUint32(22, f.data.length, true);
    local.setUint16(26, name.length, true);
    parts.push(local, name, f.data);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true);
    cen.setUint16(4, 20, true);
    cen.setUint16(6, 20, true);
    cen.setUint16(8, 0x0800, true);
    cen.setUint16(10, 0, true);
    cen.setUint16(12, time, true);
    cen.setUint16(14, date, true);
    cen.setUint32(16, crc, true);
    cen.setUint32(20, f.data.length, true);
    cen.setUint32(24, f.data.length, true);
    cen.setUint16(28, name.length, true);
    cen.setUint32(42, offset, true);
    central.push(cen, name);
    offset += 30 + name.length + f.data.length;
  }
  const cenSize = central.reduce((n, p) => n + p.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cenSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end], { type: "application/zip" });
}

// ---------- snapshots (저장) ----------
const fmtTime = (iso) => new Date(iso).toLocaleString();
const diffText = (d) => [d.added && `추가 ${d.added}`, d.removed && `삭제 ${d.removed}`, d.changed && `수정 ${d.changed}`].filter(Boolean).join(" · ");

function renderDirty() {
  renderWorkOrigin();
  const st = S.snapshot;
  const dirty = Boolean(st?.dirty);
  $("save-dot").hidden = !dirty;
  $("dirty").hidden = !dirty;
  if (!dirty) return;
  const text = st.error ? `저장 기록을 읽지 못함` : !st.latest ? "저장 기록 없음" : `저장 안 된 변경 (${diffText(st.diff)})`;
  $("dirty-text").textContent = text;
  $("dirty").title = st.error ? st.error : `마지막 저장 ${st.latest ? fmtTime(st.latest.at) : "없음"} · 눌러서 저장`;
}

function renderWorkOrigin() {
  const s = S.state?.sources[S.source];
  if (!s) return;
  const files = S.tcs.map((tc) => tc.file);
  const latest = S.snapshot?.latest;
  const parts = [`Suite ${s.label}`];
  if (latest) parts.push(`마지막 저장: ${latest.label || latest.id} (${latest.id}.json)`);
  $("work-origin").textContent = parts.join(" · ");
  $("work-origin").title = [...parts, ...files].join("\n");
}

// ---------- TC 관리 (저장 · 불러오기 · 내보내기) ----------
const MANAGE_TABS = [["books", "TC 선택"], ["save", "저장"], ["load", "불러오기"], ["export", "내보내기"]];
let manageTab = "save";

async function manageModal(tab = manageTab) {
  const s = S.state.sources[S.source];
  let data;
  try {
    data = await api("GET", tab === "books" ? "/books" : `${src()}/snapshots`);
  } catch (e) {
    say(`${tab === "books" ? "TC" : "저장"} 목록 실패: ${e.message}`, "err");
    return;
  }
  manageTab = tab;
  const body = tab === "books" ? booksTab(data) : tab === "save" ? saveTab(data) : tab === "load" ? loadTab(data) : exportTab(data);
  const content = [
    h("div", { class: "tc-tabs", role: "tablist" }, MANAGE_TABS.map(([key, text]) => h("button", { type: "button", role: "tab", "aria-selected": String(key === tab), "data-ui-id": `tc.modal.manage.tab.${key}`, onclick: () => manageModal(key) }, text))),
    h("div", { class: "tc-manager" }, body),
  ];
  // A tab swaps the page inside the open window; opening it again would replay the backdrop.
  const page = $("modal-root").querySelector('[data-ui-id="tc.modal.manage"] > .modal-body');
  if (page) fill(page, ...content);
  else openModal({ id: "manage", title: `TC 관리 · ${BOOK.name} · Suite ${s.label}`, body: content });
  const title = $("modal-root").querySelector('[data-ui-id="tc.modal.manage"] > header');
  if (title) title.firstChild.textContent = `TC 관리 · ${BOOK.name} · Suite ${s.label}`;
  $("modal-root").querySelector('.tc-manager input[type="text"], .tc-tabs [aria-selected="true"]')?.focus();
}

// ---------- TC 선택: which spreadsheet this workbench shows ----------
// Everything shown (JSON, history, save records, display settings) belongs to the focused document.
async function changeBooks(body) {
  const { books } = await api("POST", "/books", body);
  const next = books.find((b) => b.focused);
  if (next.id !== BOOK.id) {
    BOOK = next;
    Object.assign(S, { source: 0, selected: null, selectedColumn: null, selectedCell: null, sheet: null });
    S.cov = { a: "", b: "", data: null, cell: null };
    workOrigins.clear();
    saveDrafts.clear();
    await loadState();
    await loadTcs();
    showView("rows");
  }
  return next.name;
}

function booksTab({ books }) {
  const url = h("input", { type: "text", placeholder: "https://docs.google.com/spreadsheets/d/…", "aria-label": "스프레드시트 주소", autocomplete: "off" });
  const name = h("input", { type: "text", placeholder: "이름 (예: 결제 회귀)", "aria-label": "TC 이름", maxlength: 80, autocomplete: "off" });
  const sheet = h("input", { type: "text", placeholder: "시트 탭 이름 (비우면 TC)", "aria-label": "시트 탭 이름", autocomplete: "off" });
  const act = (label, body) => guard(label, async () => { const now = await changeBooks(body); await manageModal("books"); return `지금 TC: ${now}`; });
  return [
    h("section", {},
      h("h3", {}, `TC ${books.length}개`),
      h("ul", { class: "snap-list", "data-ui-id": "tc.modal.manage.books" }, books.map((b) => h("li", { class: b.focused ? "latest" : "", "data-ui-instance": b.id },
        h("span", { class: "snap-name" }, b.name),
        h("span", { class: "snap-meta" }, [b.focused && "지금 보는 TC", b.sheet && `시트 탭 ${b.sheet}`].filter(Boolean).join(" · ")),
        h("span", { class: "snap-acts" },
          b.focused ? null : h("button", { type: "button", onclick: () => act("TC 선택", { action: "focus", id: b.id }) }, "선택"),
          b.id === "default" ? null : h("button", { type: "button", class: "danger", title: "목록에서만 뺍니다. JSON과 저장 기록 폴더는 남습니다.", onclick: () => act("TC 목록에서 빼기", { action: "remove", id: b.id }) }, "빼기"),
        ),
        b.url ? h("p", { class: "snap-note" }, h("a", { href: b.url, target: "_blank", rel: "noopener noreferrer" }, b.url)) : null,
      ))),
    ),
    h("section", {},
      h("h3", {}, "TC URL 추가"),
      h("p", { class: "muted" }, "서비스 계정에 그 스프레드시트의 편집 권한을 먼저 주세요. 추가한 뒤 '선택'하고 Spread Sheets 화면에서 내용을 가져옵니다."),
      url, name, sheet,
      h("button", { type: "button", class: "primary", "data-ui-id": "tc.modal.manage.books.add", onclick: () => act("TC URL 추가", { action: "add", url: url.value, name: name.value, sheet: sheet.value }) }, "추가"),
    ),
  ];
}

// What was typed in the save tab, kept while other tabs are open.
const saveDrafts = new Map();
// The footer status is behind the window, so the result of a save is shown in it once.
let saveResult = "";
let saving = false;

// The save records with search and sort; each tab gives its own buttons.
function snapshotList({ snapshots, max }, acts) {
  const latestId = snapshots.at(-1)?.id;
  const list = h("ul", { class: "snap-list", "data-ui-id": "tc.modal.manage.list" });
  const search = h("input", { type: "search", placeholder: "이름·메모 검색", "aria-label": "저장 기록 검색", "data-ui-id": "tc.modal.manage.search" });
  let newestFirst = true;
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    const found = snapshots.filter((x) => `${x.label}\n${x.note ?? ""}`.toLowerCase().includes(q));
    if (newestFirst) found.reverse();
    fill(list, found.length ? found.map((x) => h("li", { class: x.id === latestId ? "latest" : "", "data-ui-instance": x.id },
      h("span", { class: "snap-name" }, x.label || "(이름 없음)"),
      h("span", { class: "snap-meta" }, [fmtTime(x.at), `TC ${x.count}개`, x.diff && (diffText(x.diff) || "직전 저장과 같음"), x.id === latestId && "최신"].filter(Boolean).join(" · ")),
      h("span", { class: "snap-acts" }, acts(x)),
      x.note ? h("p", { class: "snap-note" }, x.note) : null,
    )) : h("li", { class: "muted" }, snapshots.length ? "검색 결과 없음" : "저장 기록이 없습니다."));
  };
  search.addEventListener("input", draw);
  const sort = h("button", { type: "button", "data-ui-id": "tc.modal.manage.sort", onclick: () => { newestFirst = !newestFirst; sort.textContent = newestFirst ? "최신순" : "오래된순"; draw(); } }, "최신순");
  draw();
  return h("section", {}, h("h3", {}, `저장 기록 ${snapshots.length}/${max}`), h("div", { class: "snap-tools" }, search, sort), list);
}

function saveTab(data) {
  const { snapshots, max, state } = data;
  const label = h("input", { type: "text", placeholder: "이름 (선택, 예: 릴리스 1.2 전)", maxlength: 80, autocomplete: "off" });
  const note = h("textarea", { placeholder: "메모 (선택)", maxlength: 2000, "aria-label": "메모" });
  const key = S.state.sources[S.source].key;
  [label.value, note.value] = saveDrafts.get(key) ?? ["", ""];
  for (const el of [label, note]) el.addEventListener("input", () => saveDrafts.set(key, [label.value, note.value]));
  const full = snapshots.length >= max;
  const willDrop = full ? snapshots.find((x) => !x.pinned) : null;
  const allPinned = full && !willDrop;
  const save = async () => {
    if (saving) return;
    saving = true;
    const body = { label: label.value, note: note.value };
    await guard("저장", async () => {
      const r = await api("POST", `${src()}/snapshots`, body);
      saveDrafts.delete(key);
      await loadTcs();
      return `${r.saved.label || r.saved.id} (TC ${r.saved.count}개)${r.dropped.length ? ` · 오래된 ${r.dropped.map((x) => x.label || x.id).join(", ")} 지움` : ""}`;
    });
    saveResult = $("status").textContent;
    saving = false;
    await manageModal("save");
  };
  const result = saveResult;
  saveResult = "";
  label.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing && !allPinned) { e.preventDefault(); save(); } });
  return [
    snapshotList(data, (x) => [
      h("button", { type: "button", onclick: () => compareModal(x) }, "비교"),
      h("button", { type: "button", class: x.pinned ? "pinned" : "", "aria-pressed": String(Boolean(x.pinned)), onclick: () => guard(x.pinned ? "고정 해제" : "고정", async () => { await api("POST", `${src()}/snapshots/${x.id}/pin`, { pinned: !x.pinned }); manageModal(); }) }, "고정"),
      h("button", { type: "button", class: "danger", onclick: () => removeSnapshot(x) }, "삭제"),
    ]),
    h("section", {},
      h("h3", {}, "지금 상태 저장"),
      h("p", {}, state.dirty
        ? (state.latest ? `마지막 저장 이후 ${diffText(state.diff)}.` : "아직 저장한 적이 없습니다.")
        : "마지막 저장과 같습니다."),
      h("p", { class: "muted" }, `로컬 JSON(지금 작업대 상태)을 기록합니다. 시트는 읽지 않습니다. Suite마다 최대 ${max}개, 넘으면 고정하지 않은 가장 오래된 것부터 지웁니다.`),
      label, note,
      willDrop ? h("p", { class: "warn" }, `${max}개가 차 있어 저장하면 "${willDrop.label || willDrop.id}"(${fmtTime(willDrop.at)})가 지워집니다.`) : null,
      allPinned ? h("p", { class: "warn" }, `${max}개가 모두 고정돼 저장할 수 없습니다. 고정을 풀거나 하나를 지우세요.`) : null,
      h("button", { type: "button", class: "primary", disabled: allPinned, "data-ui-id": "tc.modal.manage.save", onclick: save }, "저장"),
      result ? h("p", { role: "status" }, result) : null,
      h("h3", {}, `현재 TC ${S.tcs.length}행`),
      h("pre", { class: "code", tabindex: 0, "aria-label": "현재 TC 목록" }, S.tcs.map((tc, i) => `${i + 1}. ${tc.id}`).join("\n")),
    ),
  ];
}

function loadTab(data) {
  return [
    snapshotList(data, (x) => h("button", { type: "button", onclick: () => restoreModal(x) }, "불러오기…")),
    h("section", {},
      h("h3", {}, "JSON 파일에서"),
      h("p", { class: "muted" }, "내보낸 JSON(압축을 푼 파일)을 하나 또는 여러 개 고릅니다. 시트 내용은 Spread Sheets 화면에서 가져옵니다."),
      h("button", { type: "button", "data-ui-id": "tc.modal.manage.file", onclick: () => $("import-file").click() }, "파일 고르기…"),
    ),
  ];
}

function exportTab(data) {
  return [
    snapshotList(data, (x) => h("button", { type: "button", onclick: () => exportSnapshot(x) }, "내보내기")),
    h("section", {},
      h("h3", {}, "JSON 파일로 내보내기"),
      h("p", { class: "muted" }, "왼쪽에서 저장 기록을 고르면 그 시점의 TC를 내려받습니다. TC가 1개면 .json, 2개 이상이면 TC당 파일 하나를 담은 .zip입니다."),
      data.state.dirty ? h("p", { class: "warn" }, "저장 안 된 변경은 들어가지 않습니다. 필요하면 먼저 저장하세요.") : null,
    ),
  ];
}

function removeSnapshot(x) {
  openModal({
    id: "snapshot-delete",
    back: () => manageModal(),
    title: "저장 기록 삭제",
    body: [h("p", {}, `"${x.label || x.id}"(${fmtTime(x.at)})를 지웁니다.`), h("p", { class: "muted" }, "TC JSON은 바뀌지 않습니다. 커밋해 둔 기록은 Git 이력에 남습니다.")],
    actions: [{ label: "취소", run: () => { manageModal(); return false; } }, { label: "삭제", kind: "danger", run: async () => {
      await guard("저장 기록 삭제", async () => { await api("DELETE", `${src()}/snapshots/${x.id}`); await loadTcs(); });
      saveResult = $("status").textContent; // shown in the window: a failure must not hide behind it
      await manageModal();
      return false;
    } }],
  });
}

async function compareModal(x) {
  let d;
  try {
    d = await api("GET", `${src()}/snapshots/${x.id}/diff`);
  } catch (e) {
    say(`비교 실패: ${e.message}`, "err");
    return;
  }
  const none = !d.added.length && !d.removed.length && !d.changed.length;
  openModal({
    id: "snapshot-diff",
    back: () => manageModal(),
    title: `비교 · ${x.label || x.id} → 지금`,
    body: none ? h("p", {}, "저장 당시와 같습니다.") : [
      d.added.length ? [h("h3", {}, `그 뒤 추가된 TC ${d.added.length}`), h("ul", { class: "diff-list" }, d.added.map((id) => h("li", {}, id)))] : null,
      d.removed.length ? [h("h3", {}, `그 뒤 없어진 TC ${d.removed.length}`), h("ul", { class: "diff-list" }, d.removed.map((id) => h("li", {}, id)))] : null,
      d.changed.length ? [h("h3", {}, `바뀐 TC ${d.changed.length}`), d.changed.map((id) => [h("strong", {}, id),
        h("table", { class: "grid diff" },
          h("thead", {}, h("tr", {}, h("th", {}, "필드"), h("th", {}, "저장 당시"), h("th", {}, "지금"))),
          h("tbody", {}, d.fields[id].map((f) => h("tr", {}, h("td", {}, f.field), h("td", { class: "before" }, f.snapshot), h("td", { class: "after" }, f.current)))))])] : null,
    ],
    actions: [{ label: "목록으로", run: () => { manageModal(); return false; } }],
  });
}

async function restoreModal(x) {
  let plan;
  try {
    plan = await api("POST", `${src()}/snapshots/${x.id}/restore`, {});
  } catch (e) {
    say(`불러오기 미리 보기 실패: ${e.message}`, "err");
    return;
  }
  const n = plan.restore.length + plan.rollback.length + plan.remove.length;
  const list = (title, ids) => ids.length ? [h("h3", {}, `${title} ${ids.length}`), h("ul", { class: "diff-list" }, ids.map((id) => h("li", {}, id)))] : null;
  openModal({
    id: "snapshot-restore",
    back: () => manageModal(),
    title: `불러오기 · ${x.label || x.id}`,
    body: n === 0 ? h("p", {}, "저장 당시와 같아 바꿀 것이 없습니다.") : [
      h("p", {}, `로컬 JSON에 ${fmtTime(x.at)} 저장 상태를 불러옵니다.`),
      h("p", { class: "muted" }, "시트에는 쓰지 않습니다. 불러오기 전에 지금 상태를 먼저 저장해 두면 다시 돌아올 수 있습니다."),
      list("다시 생기는 TC", plan.restore),
      list("저장 당시 내용으로 바뀌는 TC", plan.rollback),
      list("지워지는 TC(저장 뒤 추가됨)", plan.remove),
    ],
    actions: [{ label: "취소", run: () => { manageModal(); return false; } }, { label: n ? `${n}개 불러오기` : "바꿀 것 없음", kind: "danger", disabled: !n, run: () => guard("불러오기", async () => {
      const r = await api("POST", `${src()}/snapshots/${x.id}/restore`, { apply: true, planId: plan.planId });
      const s = S.state.sources[S.source];
      workOrigins.set(s.key || s.sheet, `이번 세션 복원: ${x.label || x.id} (${x.id}.json)`);
      S.selected = null;
      await loadTcs();
      await loadState();
      return `${r.restore.length + r.rollback.length + r.remove.length}개 반영`;
    }) }],
  });
}
