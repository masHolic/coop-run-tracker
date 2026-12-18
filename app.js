import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getDatabase, ref, set, onValue, off, update } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js"; // 👈 update を追加
// 👇 Firebase Authentication ログイン用モジュール
import { getAuth, signInWithEmailAndPassword, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";

const config = {
  apiKey: "AIzaSyBidqYo595Sy9EFkHWbr18au4_aJ1r2tf4",
  authDomain: "coop-run-tracker.firebaseapp.com",
  databaseURL: "https://coop-run-tracker-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "coop-run-tracker",
  appId: "1:263865834148:web:eb71ff04820ac544722431"
};

const app = initializeApp(config);
const db = getDatabase(app);
const auth = getAuth(app); // 👈 認証（Authentication）インスタンスの初期化
const DURATION_MS = 12 * 60 * 60 * 1000;

const escapeHtml = (str) => String(str ?? "")
  .replace(/&/g, "&amp;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;")
  .replace(/'/g, "&#39;");

const MATERIAL_PRESETS = {
  extinction: {
    preset: "extinction",
    columns: [
      { id: "heart", name: "汚染心臓", collected: 0 },
      { id: "venom", name: "ティタ毒", collected: 0 },
      { id: "sail", name: "スピノ帆", collected: 0 },
      { id: "alpha_rex", name: "αREX歯", collected: 0 },
      { id: "giga_heart", name: "ギガ心臓", collected: 0 },
      { id: "sarco", name: "サルコ皮", collected: 0 },
      { id: "talon", name: "火鉤爪", collected: 0 },
      { id: "rex_arm", name: "REX腕", collected: 0 },
      { id: "vertebra", name: "仙骨", collected: 0 },
      { id: "theri_claw", name: "テリ爪", collected: 0 },
      { id: "trophy_gamma", name: "γトロフィー", collected: 0 },
      { id: "trophy_beta", name: "βトロフィー", collected: 0 }
    ],
    rows: [
      { id: "k_alpha", name: "コロタンα", required: 2, current: 0, costs: { heart: 300, venom: 20, sail: 20, alpha_rex: 10, giga_heart: 20, trophy_beta: 1 } },
      { id: "k_beta", name: "コロタンβ", required: 3, current: 0, costs: { heart: 300, venom: 20, alpha_rex: 10, trophy_gamma: 1 } },
      { id: "k_gamma", name: "コロタンγ", required: 4, current: 0, costs: { heart: 150, venom: 10, alpha_rex: 5 } },
      { id: "desert", name: "デザタン", required: 10, current: 0, costs: { heart: 100, sarco: 10, talon: 10 } },
      { id: "forest", name: "フォレタン", required: 10, current: 0, costs: { heart: 100, rex_arm: 10, vertebra: 10 } },
      { id: "ice", name: "アイタン", required: 10, current: 0, costs: { heart: 100, sail: 10, theri_claw: 10 } }
    ]
  },
  blank: {
    preset: "blank",
    columns: [{ id: "mat_1", name: "素材1", collected: 0 }],
    rows: [{ id: "target_1", name: "ボス1", required: 1, current: 0, costs: { mat_1: 1 } }]
  }
};

const clonePreset = (key) => structuredClone(MATERIAL_PRESETS[key] || MATERIAL_PRESETS.blank);

const normalizeMaterialTracker = (rawMt) => {
  const base = clonePreset(rawMt?.preset || "blank");
  if (!rawMt || typeof rawMt !== "object") return base;

  const columns = Array.isArray(rawMt.columns) && rawMt.columns.length > 0
    ? rawMt.columns.map((c, i) => ({
        id: String(c?.id || `c_${i}`),
        name: typeof c?.name === "string" ? c.name : `素材${i + 1}`,
        collected: Math.max(0, Number(c?.collected) || 0)
      }))
    : base.columns;

  const colIds = new Set(columns.map((c) => c.id));
  const rows = Array.isArray(rawMt.rows)
    ? rawMt.rows.map((r, i) => {
        const cleanCosts = {};
        if (r?.costs && typeof r.costs === "object") {
          Object.entries(r.costs).forEach(([k, v]) => {
            if (colIds.has(k)) cleanCosts[k] = Math.max(0, Number(v) || 0);
          });
        }
        return {
          id: String(r?.id || `r_${i}`),
          name: typeof r?.name === "string" ? r.name : `ターゲット${i + 1}`,
          required: Math.max(0, Number(r?.required) || 0),
          current: Math.max(0, Number(r?.current) || 0),
          costs: cleanCosts
        };
      })
    : base.rows;

  return {
    preset: MATERIAL_PRESETS[rawMt.preset] ? rawMt.preset : "blank",
    columns,
    rows
  };
};

// 新規ルーム作成時は1ステージ目も作られないよう「stages: []」の完全白紙に設定
const DEFAULT_STATE = {
  updatedAt: Date.now(), 
  memo: "",
  roomTitle: "Coop Run Tracker", 
  timerLimit: 12, 
  freeMode: false,
  timer: { running: false, elapsedMs: 0, startTimestamp: null }, // 👈 変更
  stages: [],
  materialTracker: clonePreset("blank")
};

let currentRoomId = localStorage.getItem("coop_room_id") || "";
let state = structuredClone(DEFAULT_STATE), lastKnownGoodState = structuredClone(DEFAULT_STATE);
let activeRef = null, isApplyingRemote = false, memoDebounceTimer = null;
let isResultDismissed = false, isDeleting = false; // 👈 isDeleting を追加
let singleView = localStorage.getItem("coop_single_view") === "true";
let isPlayMode = false;
let activeStageIndex = parseInt(localStorage.getItem("coop_active_stage_idx") || "0", 10);

// 👇 ここに追加（3つまとめて）
const getBottomTabStorageKey = (roomId) => `coop_bottom_tab_${roomId}`;

const loadBottomTabForRoom = (roomId) => {
  if (!roomId) return "memo";
  const saved = localStorage.getItem(getBottomTabStorageKey(roomId));
  return saved === "materials" ? "materials" : "memo";
};

const saveBottomTabForRoom = (roomId, tab) => {
  if (!roomId) return;
  localStorage.setItem(getBottomTabStorageKey(roomId), tab === "materials" ? "materials" : "memo");
};

// 👇 ついでにこの1行も、ルームIDを使って読み込む形に変更
let activeBottomTab = loadBottomTabForRoom(currentRoomId);

// let activeBottomTab = localStorage.getItem("coop_bottom_tab") || "memo";

const el = {
  syncStatus: document.getElementById("syncStatus"), timerDisplay: document.getElementById("timerDisplay"),
  btnResetTimer: document.getElementById("btnResetTimer"),
  roomIdInput: document.getElementById("roomIdInput"), btnConnectRoom: document.getElementById("btnConnectRoom"),
  roomSelect: document.getElementById("roomSelect"), btnToggleMode: document.getElementById("btnToggleMode"),
  roomTitleDisplay: document.getElementById("roomTitleDisplay"), roomTitleInput: document.getElementById("roomTitleInput"),
  timerLimitInput: document.getElementById("timerLimitInput"), progressContainer: document.getElementById("progressContainer"),
  btnDeleteRoom: document.getElementById("btnDeleteRoom"), freeModeInput: document.getElementById("freeModeInput"),
  btnShowResults: document.getElementById("btnShowResults"), // 👈 リザルト再表示用ボタン
  btnExportJson: document.getElementById("btnExportJson"), btnImportJson: document.getElementById("btnImportJson"),
  fileInputJson: document.getElementById("fileInputJson"), btnPrevStage: document.getElementById("btnPrevStage"),
  btnNextStage: document.getElementById("btnNextStage"), currentStageLabel: document.getElementById("currentStageLabel"),
  btnToggleView: document.getElementById("btnToggleView"), newStageInput: document.getElementById("newStageInput"),
  btnAddStage: document.getElementById("btnAddStage"), stagesContainer: document.getElementById("stagesContainer"),
  memoInput: document.getElementById("memoInput"),
  tabMemo: document.getElementById("tabMemo"),
  tabMaterials: document.getElementById("tabMaterials"),
  memoTabPanel: document.getElementById("memoTabPanel"),
  materialTabPanel: document.getElementById("materialTabPanel"),
  materialToolbar: document.getElementById("materialToolbar"),
  materialPresetSelect: document.getElementById("materialPresetSelect"),
  btnAddMaterialRow: document.getElementById("btnAddMaterialRow"),
  btnAddMaterialCol: document.getElementById("btnAddMaterialCol"),
  btnResetMaterials: document.getElementById("btnResetMaterials"),
  materialSummary: document.getElementById("materialSummary"),
  materialTable: document.getElementById("materialTable")
};

el.roomIdInput.value = "";
const setSyncStatus = (text, cls = "") => { 
  el.syncStatus.textContent = text; 
  el.syncStatus.className = `sync-status ${cls}`.trim(); 
};
const getLimitMs = () => (state.timerLimit || 12) * 60 * 60 * 1000;

const normalizeState = (raw) => {
  const merged = { 
    ...structuredClone(DEFAULT_STATE), 
    ...(raw || {}), 
    timer: { ...structuredClone(DEFAULT_STATE.timer), ...((raw && raw.timer) || {}) } 
  };
  
  // 👈 【自動補正】将来削除する移行用の補正ロジック
  if (raw && raw.timer) {
    const limitMs = (merged.timerLimit || 12) * 60 * 60 * 1000;
    if (merged.timer.elapsedMs === undefined) {
      merged.timer.elapsedMs = typeof raw.timer.remainingMs === "number" ? Math.max(0, limitMs - raw.timer.remainingMs) : 0;
    }
    if (merged.timer.running && !merged.timer.startTimestamp) {
      merged.timer.startTimestamp = typeof raw.timer.endTimestamp === "number" ? raw.timer.endTimestamp - limitMs : Date.now();
    }
  }

  merged.stages = raw && Array.isArray(raw.stages) ? raw.stages : [];
  merged.roomTitle = raw && typeof raw.roomTitle === "string" ? raw.roomTitle : "Coop Run Tracker";
  merged.timerLimit = raw && typeof raw.timerLimit === "number" ? raw.timerLimit : 12;
  merged.freeMode = raw && typeof raw.freeMode === "boolean" ? raw.freeMode : false;
  merged.materialTracker = normalizeMaterialTracker(raw && raw.materialTracker);
  return merged;
};

const makeDisconnectedState = () => normalizeState({
  timer: { running: false, elapsedMs: 0, startTimestamp: null },
  stages: [],
  roomTitle: "ルーム未選択",
  memo: ""
});

const pushState = async () => {
  if (isApplyingRemote || !activeRef) return;
  state.updatedAt = Date.now();
  try { 
    await set(activeRef, state); 
    lastKnownGoodState = structuredClone(state); 
    setSyncStatus(`同期中 (${currentRoomId})`, "ok"); 
  } catch (e) { 
    setSyncStatus("同期エラー", "err"); 
    state = structuredClone(lastKnownGoodState); // ロールバック
    renderAll(); // 以前の正常な状態に画面を戻す
  }
};

const connectRoom = (roomId) => {
  const cleanId = (roomId || "").trim(); if (!cleanId) return;
  if (activeRef) off(activeRef);
  currentRoomId = cleanId; localStorage.setItem("coop_room_id", currentRoomId);
  activeBottomTab = loadBottomTabForRoom(cleanId);
  activeRef = ref(db, `rooms/${currentRoomId}/state`); setSyncStatus(`接続中...`);
  onValue(activeRef, s => {
    if (isDeleting) return; // 👈 【追加】削除中なら再作成（レースコンディション）を完全にブロック！
    isApplyingRemote = true;
    try { 
      state = normalizeState(s.exists() ? s.val() : DEFAULT_STATE);
      lastKnownGoodState = structuredClone(state); // 受信した正常データを保存
      
      // データが未完了（リセット）状態になったら、個人の「閉じた」フラグを自動初期化
      let total = 0, done = 0;
      state.stages.forEach(s => { (s.items || []).forEach(it => { total++; if (it.done) done++; }); });
      if (total === 0 || done < total) {
        isResultDismissed = false; 
      }

      if (!s.exists()) {
        // 【アトミック化】roomsの初期値と、room_indexの登録を一撃で同時に書き込み！
        const updates = {};
        updates[`rooms/${currentRoomId}/state`] = state;
        updates[`room_index/${currentRoomId}`] = true;
        update(ref(db), updates);
      } else {
        // 既存ルームへのアクセス時はインデックスだけを上書き
        set(ref(db, `room_index/${currentRoomId}`), true); 
      }
      
      renderAll(); setSyncStatus(`同期中 (${currentRoomId})`, "ok"); 
    }
    finally { isApplyingRemote = false; }
  }, () => setSyncStatus("接続エラー", "err"));
};

const getElapsedMs = () => state.timer.running && typeof state.timer.startTimestamp === "number" ? Date.now() - state.timer.startTimestamp : state.timer.elapsedMs || 0;
const getRemainingMs = () => Math.max(0, getLimitMs() - getElapsedMs());

const formatDuration = (ms) => {
  const s = Math.max(0, Math.floor(Math.abs(ms) / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return `${ms < 0 ? "-" : ""}${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};

const renderTimer = () => {
  const rem = getRemainingMs(); el.timerDisplay.textContent = formatDuration(rem);
  // 👇 停止中（runningがfalse）ならグリーン（--accent-2）、計測中なら通常色（--text）に色を動的変化
  el.timerDisplay.style.color = state.timer.running ? "var(--text)" : "var(--accent-2)";
  el.timerDisplay.className = `timer-display ${rem < 0 ? "over" : rem <= 3600000 ? "warn" : ""}`;
};

const renderProgressBar = () => {
  el.progressContainer.innerHTML = "";
  let previousStagesComplete = true;
  state.stages.forEach(s => {
    const total = (s.items || []).length, done = (s.items || []).filter(it => it.done).length;
    const pct = total > 0 ? (done / total) * 100 : 100;
    // 👇 「フリーモード（freeMode）がON」であれば前ステージ未完ロックを完全に無視して個別に進行可能に！
    const displayPct = (state.freeMode === true || previousStagesComplete) ? pct : 0;
    const segment = document.createElement("div");
    segment.style.flex = "1"; segment.style.background = "var(--panel-2)";
    segment.style.borderRadius = "3px"; segment.style.overflow = "hidden";
    segment.style.height = "100%"; segment.style.border = "1px solid var(--border)";
    const fill = document.createElement("div");
    fill.style.height = "100%"; fill.style.width = `${displayPct}%`;
    fill.style.background = displayPct === 100 ? "var(--accent-2)" : "var(--accent)";
    fill.style.transition = "width 0.3s ease";
    segment.appendChild(fill); el.progressContainer.appendChild(segment);
    if (pct < 100) previousStagesComplete = false;
  });
};




const renderStages = () => {
  const total = state.stages.length;
  activeStageIndex = Math.max(0, Math.min(activeStageIndex, total - 1));
  el.currentStageLabel.textContent = `ステージ ${activeStageIndex + 1} / ${total}`;
  el.btnToggleView.textContent = singleView ? "🔍 単独表示モード" : "🌐 全体表示モード";
  el.stagesContainer.className = `stages-grid ${singleView ? "single-view" : ""}`;
  el.stagesContainer.innerHTML = "";

  const list = singleView ? [{ stage: state.stages[activeStageIndex], stageIdx: activeStageIndex }] : state.stages.map((s, i) => ({ stage: s, stageIdx: i }));
  list.forEach(({ stage, stageIdx }) => {
    if (!stage) return;
    const card = document.createElement("article");
    card.className = `stage-card ${stageIdx === activeStageIndex ? "active" : ""}`;
    const doneCount = (stage.items || []).filter(it => it.done).length;

    card.innerHTML = `<div class="stage-header"><input type="text" class="stage-title-input" value="${stage.title}" style="background:transparent; border:none; font-size:0.85rem; font-weight:700; color:var(--text); flex:1; min-width:0; margin-right:8px; padding:0;" /><div class="group"><span class="badge">${doneCount} / ${(stage.items || []).length}</span><button class="secondary small-btn" id="stgup-${stageIdx}">▲</button><button class="secondary small-btn" id="stgdown-${stageIdx}">▼</button><button class="danger small-btn" id="del-${stageIdx}">ステージ削除</button></div></div><ul class="item-list" id="list-${stageIdx}"></ul><form class="add-row" id="add-form-${stageIdx}"><input type="text" placeholder="タスクを入力..." required><button type="submit" class="small-btn">タスク追加</button></form>`;

    const titleInp = card.querySelector(".stage-title-input");
    titleInp.onchange = () => { stage.title = titleInp.value; pushState(); };

    card.querySelector(`#del-${stageIdx}`).onclick = () => { if (state.stages.length <= 0) return; state.stages.splice(stageIdx, 1); activeStageIndex = Math.max(0, activeStageIndex - 1); localStorage.setItem("coop_active_stage_idx", activeStageIndex); renderAll(); pushState(); };

    card.querySelector(`#stgup-${stageIdx}`).onclick = () => {
      if (stageIdx === 0) return;
      [state.stages[stageIdx], state.stages[stageIdx - 1]] = [state.stages[stageIdx - 1], state.stages[stageIdx]];
      activeStageIndex = stageIdx - 1; localStorage.setItem("coop_active_stage_idx", activeStageIndex);
      renderAll(); pushState();
    };
    card.querySelector(`#stgdown-${stageIdx}`).onclick = () => {
      if (stageIdx === state.stages.length - 1) return;
      [state.stages[stageIdx], state.stages[stageIdx + 1]] = [state.stages[stageIdx + 1], state.stages[stageIdx]];
      activeStageIndex = stageIdx + 1; localStorage.setItem("coop_active_stage_idx", activeStageIndex);
      renderAll(); pushState();
    };

    const ul = card.querySelector(`#list-${stageIdx}`);
    (stage.items || []).forEach((item, itemIdx) => {
      const li = document.createElement("li"); li.className = "item-row";
      
      let timeLabel = "";
      if (item.done && item.doneBy) {
        if (state.freeMode === true || state.freeMode === "true") {
          const d = new Date(item.completedAt || Date.now());
          timeLabel = `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
        } else {
          // 👇 RTAモード：残り時間ではなく「保存された経過時間」を表示！
          timeLabel = formatDuration(item.elapsedMsAtCheck || 0);
        }
      }
      // 👇 (🧑‍🌾) 絵文字を完全に削除しました！ [2.2]
      const badgeText = (item.done && item.doneBy) ? `<span style="font-size:0.7rem; color:var(--muted); margin-left:4px;">(${item.doneBy} / ${timeLabel})</span>` : "";

      li.innerHTML = `<input type="checkbox" ${item.done ? "checked" : ""}><input type="text" class="task-inp ${item.done ? 'done' : ''}" value="${item.text}" style="background:transparent; border:none; color:inherit; font:inherit; outline:none; flex:1; padding:0;">${badgeText}<button class="secondary small-btn" id="up-${stageIdx}-${itemIdx}">▲</button><button class="secondary small-btn" id="down-${stageIdx}-${itemIdx}">▼</button><button class="secondary small-btn" id="del-${stageIdx}-${itemIdx}">×</button>`;
      
      li.onclick = (e) => {
        if (e.target.classList.contains("task-inp") || e.target.tagName === "BUTTON") return;
        if (e.target.type === "checkbox") {
          item.done = e.target.checked;
        } else {
          item.done = !item.done;
        }
        if (item.done) {
          const email = auth.currentUser ? auth.currentUser.email : "";
          item.doneBy = email ? email.split("@")[0] : "プレイヤー";
          item.completedAt = Date.now();
          // 👇 データベース保存値を「残り時間」から「経過時間」に変更！
          item.elapsedMsAtCheck = getElapsedMs();
        } else {
          item.doneBy = ""; item.completedAt = null; item.elapsedMsAtCheck = null;
        }
        
        let total = 0, done = 0;
        state.stages.forEach(stg => {
          (stg.items || []).forEach(it => {
            total++; if (it.done) done++;
          });
        });
        if (total > 0 && total === done && state.timer.running) {
          state.timer.remainingMs = getRemainingMs();
          state.timer.running = false;
          state.timer.endTimestamp = null;
        }
        renderAll(); pushState();
      };
      
      const taskInp = li.querySelector(".task-inp");
      taskInp.onchange = () => { item.text = taskInp.value; pushState(); };
      
      li.querySelector(`#up-${stageIdx}-${itemIdx}`).onclick = () => {
        if (itemIdx === 0) return;
        const items = stage.items;
        [items[itemIdx], items[itemIdx - 1]] = [items[itemIdx - 1], items[itemIdx]];
        renderAll(); pushState();
      };
      
      li.querySelector(`#down-${stageIdx}-${itemIdx}`).onclick = () => {
        if (itemIdx === stage.items.length - 1) return;
        const items = stage.items;
        [items[itemIdx], items[itemIdx + 1]] = [items[itemIdx + 1], items[itemIdx]];
        renderAll(); pushState();
      };
      
      li.querySelector(`#del-${stageIdx}-${itemIdx}`).onclick = () => { stage.items.splice(itemIdx, 1); renderAll(); pushState(); };
      ul.appendChild(li);
    });

    card.querySelector(`#add-form-${stageIdx}`).onsubmit = (e) => {
      e.preventDefault(); const t = e.target.querySelector("input"); if (!t.value.trim()) return;
      if (!stage.items) stage.items = [];
      stage.items.push({ id: `i-${Date.now()}`, text: t.value.trim(), done: false });
      t.value = ""; renderAll(); pushState();
    };
    el.stagesContainer.appendChild(card);
  });
};

const renderMemo = () => { 
  if (document.activeElement !== el.memoInput) el.memoInput.value = state.memo || ""; 
  el.roomTitleDisplay.textContent = state.roomTitle || "Coop Run Tracker";
  if (document.activeElement !== el.roomTitleInput) el.roomTitleInput.value = state.roomTitle || "";
  if (document.activeElement !== el.timerLimitInput) el.timerLimitInput.value = state.timerLimit || 12;
  el.freeModeInput.checked = state.freeMode === true;

  const isUnconnected = !currentRoomId;
  [
    el.btnDeleteRoom, el.btnExportJson, el.btnImportJson, el.roomTitleInput, el.timerLimitInput,
    el.btnPrevStage, el.btnNextStage, el.btnToggleView, el.newStageInput, el.btnAddStage,
    el.btnToggleMode, el.btnResetTimer, el.memoInput, el.freeModeInput,
    el.materialPresetSelect, el.btnAddMaterialRow, el.btnAddMaterialCol, el.btnResetMaterials
  ].forEach((node) => { if (node) node.disabled = isUnconnected; });
};

const computeMaterialTotals = (mt) => {
  const colTotals = {};
  mt.columns.forEach((c) => { colTotals[c.id] = 0; });
  mt.rows.forEach((r) => {
    const rem = Math.max(0, (Number(r.required) || 0) - (Number(r.current) || 0));
    mt.columns.forEach((c) => {
      colTotals[c.id] += rem * (Number(r.costs?.[c.id]) || 0);
    });
  });
  return colTotals;
};

const renderMaterialTracker = () => {
  if (!el.tabMemo || !el.tabMaterials || !el.memoTabPanel || !el.materialTabPanel) return;
  const mt = normalizeMaterialTracker(state.materialTracker);
  state.materialTracker = mt;

  const isMemo = activeBottomTab === "memo";
  el.memoTabPanel.style.display = isMemo ? "block" : "none";
  el.materialTabPanel.style.display = isMemo ? "none" : "block";
  if (el.materialToolbar) el.materialToolbar.style.display = isMemo ? "none" : "flex";
  el.tabMemo.className = isMemo ? "small-btn" : "secondary small-btn";
  el.tabMaterials.className = isMemo ? "secondary small-btn" : "small-btn";
  if (isMemo) return;

  if (el.materialPresetSelect) el.materialPresetSelect.value = mt.preset;

  const totals = computeMaterialTotals(mt);
  if (el.materialSummary) {
    el.materialSummary.innerHTML = mt.columns.map((c) => {
      const need = Math.max(0, totals[c.id] - (Number(c.collected) || 0));
      return `<span class="material-chip ${need === 0 ? "done" : ""}">${escapeHtml(c.name)}: ${need === 0 ? "達成 (0)" : need.toLocaleString()}</span>`;
    }).join("");
  }

  if (!el.materialTable) return;
  const headCols = mt.columns.map((c) => `
    <th>
      <input class="name-input" data-col-name="${escapeHtml(c.id)}" value="${escapeHtml(c.name)}" />
      <button type="button" class="secondary small-btn" data-del-col="${escapeHtml(c.id)}">×</button>
    </th>`).join("");

  const bodyRows = mt.rows.map((r, rIdx) => {
    const rem = Math.max(0, (Number(r.required) || 0) - (Number(r.current) || 0));
    const cells = mt.columns.map((c) =>
      `<td><input type="number" min="0" data-cost-row="${rIdx}" data-cost-col="${escapeHtml(c.id)}" value="${Number(r.costs?.[c.id]) || 0}" /></td>`
    ).join("");
    return `
      <tr>
        <td>
          <input class="name-input" data-row-name="${rIdx}" value="${escapeHtml(r.name)}" />
          <button type="button" class="secondary small-btn" data-del-row="${rIdx}">×</button>
        </td>
        <td><input type="number" min="0" data-row-req="${rIdx}" value="${Number(r.required) || 0}" /></td>
        <td><input type="number" min="0" data-row-cur="${rIdx}" value="${Number(r.current) || 0}" /></td>
        <td>${rem}</td>
        ${cells}
      </tr>`;
  }).join("");

  const totalCells = mt.columns.map((c) => `<td>${totals[c.id]}</td>`).join("");
  const collectedCells = mt.columns.map((c) =>
    `<td><input type="number" min="0" data-col-collected="${escapeHtml(c.id)}" value="${Number(c.collected) || 0}" /></td>`
  ).join("");
  const remainCells = mt.columns.map((c) => {
    const need = Math.max(0, totals[c.id] - (Number(c.collected) || 0));
    return `<td>${need === 0 ? '<span class="material-done-badge">達成</span>' : need}</td>`;
  }).join("");

  el.materialTable.innerHTML = `
    <thead><tr><th>ターゲット</th><th>必要</th><th>現在</th><th>残</th>${headCols}</tr></thead>
    <tbody>
      ${bodyRows}
      <tr><td>必要数合計</td><td colspan="3"></td>${totalCells}</tr>
      <tr><td>収集済み</td><td colspan="3"></td>${collectedCells}</tr>
      <tr><td>あとどんだけ必要</td><td colspan="3"></td>${remainCells}</tr>
    </tbody>`;
};

const showResults = () => {
  const summaryEl = document.getElementById("resultSummary");
  
  if (state.freeMode === true || state.freeMode === "true") {
    summaryEl.style.display = "none"; // 👈 フリーモード時はタイム表示を隠す
  } else {
    summaryEl.style.display = "block"; // 通常時は表示する
    summaryEl.innerHTML = `最終タイム: ${formatDuration(getElapsedMs())}`;
  }

  const timelineEl = document.getElementById("resultTimeline"); timelineEl.innerHTML = "";
  
  const completedTasks = [];
  state.stages.forEach(stg => {
    (stg.items || []).forEach(it => {
      if (it.done && it.completedAt) completedTasks.push({ ...it, stageTitle: stg.title });
    });
  });
  completedTasks.sort((a, b) => a.completedAt - b.completedAt);
  
  if (completedTasks.length === 0) {
    timelineEl.innerHTML = "<div>クリアしたタスクはありません。</div>";
  } else {
    completedTasks.forEach(it => {
      const timeStr = (state.freeMode === true || state.freeMode === "true")
        ? (() => { const d = new Date(it.completedAt); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; })()
        : formatDuration(it.elapsedMsAtCheck || 0);
      const row = document.createElement("div");
      row.style = "border-bottom: 1px solid var(--border); padding: 4px 0; display: flex; justify-content: space-between;";
      row.innerHTML = `<span>[${it.stageTitle}] ${it.text}</span> <span style="color: var(--muted); margin-left: 8px;">(${it.doneBy} / ${timeStr})</span>`;
      timelineEl.appendChild(row);
    });
  }
  document.getElementById("resultModal").style.display = "flex";
};

const renderAll = () => { 
  renderTimer(); renderStages(); renderMemo(); renderProgressBar(); renderMaterialTracker();
  // ...既存の完走判定・モーダル制御...
  
  let total = 0, done = 0;
  state.stages.forEach(s => { (s.items || []).forEach(it => { total++; if (it.done) done++; }); });
  const isComplete = total > 0 && total === done;
  
  // 👇 完走状態クラスをbodyに動的トグル
  document.body.classList.toggle("run-complete", isComplete);
  
  // 👇 【追加】フリーモード状態（state.freeMode）をbodyクラスに動的トグル！
  document.body.classList.toggle("free-mode-active", state.freeMode === true);
  
  el.btnShowResults.style.display = isComplete ? "inline-block" : "none";
  if (isComplete && !isResultDismissed && document.getElementById("resultModal").style.display !== "flex") {
    showResults();
  }
  // 👇 未完了（チェックが外れた）なら、開いているモーダルを自動で強制非表示にする！
  if (!isComplete) {
    document.getElementById("resultModal").style.display = "none";
  }
};

// 素材トラッカーのイベント委譲（1回だけ登録）
if (el.materialTable) {
  el.materialTable.onchange = (e) => {
    const t = e.target;
    const mt = state.materialTracker;
    if (!mt) return;
    if (t.dataset.rowName !== undefined) mt.rows[t.dataset.rowName].name = t.value;
    else if (t.dataset.rowReq !== undefined) mt.rows[t.dataset.rowReq].required = Math.max(0, Number(t.value) || 0);
    else if (t.dataset.rowCur !== undefined) mt.rows[t.dataset.rowCur].current = Math.max(0, Number(t.value) || 0);
    else if (t.dataset.costRow !== undefined) {
      const row = mt.rows[t.dataset.costRow];
      row.costs = row.costs || {};
      row.costs[t.dataset.costCol] = Math.max(0, Number(t.value) || 0);
    } else if (t.dataset.colName !== undefined) {
      const col = mt.columns.find((c) => c.id === t.dataset.colName);
      if (col) col.name = t.value;
    } else if (t.dataset.colCollected !== undefined) {
      const col = mt.columns.find((c) => c.id === t.dataset.colCollected);
      if (col) col.collected = Math.max(0, Number(t.value) || 0);
    } else return;
    renderMaterialTracker();
    pushState();
  };

  el.materialTable.onclick = (e) => {
    const mt = state.materialTracker;
    if (!mt) return;
    const delRow = e.target.dataset.delRow;
    const delCol = e.target.dataset.delCol;
    if (delRow !== undefined) {
      mt.rows.splice(Number(delRow), 1);
      renderMaterialTracker();
      pushState();
    } else if (delCol !== undefined) {
      mt.columns = mt.columns.filter((c) => c.id !== delCol);
      mt.rows.forEach((r) => { if (r.costs) delete r.costs[delCol]; });
      renderMaterialTracker();
      pushState();
    }
  };
}

if (el.tabMemo) el.tabMemo.onclick = () => { activeBottomTab = "memo"; saveBottomTabForRoom(currentRoomId, "memo"); renderMaterialTracker(); };
if (el.tabMaterials) el.tabMaterials.onclick = () => { activeBottomTab = "materials"; saveBottomTabForRoom(currentRoomId, "materials"); renderMaterialTracker(); };
if (el.materialPresetSelect) {
  el.materialPresetSelect.onchange = (e) => {
    if (!confirm("プリセットを切り替えると現在の素材表が上書きされます。よろしいですか？")) {
      e.target.value = state.materialTracker.preset;
      return;
    }
    state.materialTracker = clonePreset(e.target.value);
    renderMaterialTracker(); pushState();
  };
}
if (el.btnAddMaterialRow) {
  el.btnAddMaterialRow.onclick = () => {
    state.materialTracker.rows.push({ id: `r-${Date.now()}`, name: "新規ターゲット", required: 1, current: 0, costs: {} });
    renderMaterialTracker(); pushState();
  };
}
if (el.btnAddMaterialCol) {
  el.btnAddMaterialCol.onclick = () => {
    const id = `c-${Date.now()}`;
    state.materialTracker.columns.push({ id, name: "新規素材", collected: 0 });
    renderMaterialTracker(); pushState();
  };
}
if (el.btnResetMaterials) {
  el.btnResetMaterials.onclick = () => {
    if (!confirm("素材トラッカーを初期データに戻しますか？")) return;
    state.materialTracker = clonePreset(state.materialTracker.preset || "extinction");
    renderMaterialTracker(); pushState();
  };
}

el.btnConnectRoom.onclick = () => {
  const newId = el.roomIdInput.value.trim(); if (!newId) return;
  connectRoom(newId); el.roomIdInput.value = "";
};

// 👇 制限解除！プレイモード中（isPlayMode = true）でも時計のクリックでタイマー制御可能に！
el.timerDisplay.onclick = () => {
  if (!currentRoomId) return;
  if (state.timer.running) {
    state.timer.elapsedMs = getElapsedMs(); state.timer.running = false; state.timer.startTimestamp = null;
  } else {
    state.timer.running = true; state.timer.startTimestamp = Date.now() - (state.timer.elapsedMs || 0);
  }
  renderTimer(); pushState();
};

// 👇 リセット時にタイマーと完了チェック（done）および経過時間を一括クリア！
el.btnResetTimer.onclick = () => {
  state.timer.running = false; state.timer.elapsedMs = 0; state.timer.startTimestamp = null; // 👈 変更
  state.stages.forEach(stg => { (stg.items || []).forEach(it => { it.done = false; it.elapsedMsAtCheck = null; }); });
  document.getElementById("resultModal").style.display = "none";
  isResultDismissed = false;
  renderAll(); pushState();
};

el.btnPrevStage.onclick = () => { activeStageIndex = (activeStageIndex - 1 + state.stages.length) % state.stages.length; localStorage.setItem("coop_active_stage_idx", activeStageIndex); renderAll(); };
el.btnNextStage.onclick = () => { activeStageIndex = (activeStageIndex + 1) % state.stages.length; localStorage.setItem("coop_active_stage_idx", activeStageIndex); renderAll(); };
el.btnToggleView.onclick = () => { singleView = !singleView; localStorage.setItem("coop_single_view", singleView); renderAll(); };
el.btnAddStage.onclick = () => {
  const t = el.newStageInput.value.trim(); if (!t) return;
  const insertIdx = activeStageIndex + 1;
  state.stages.splice(insertIdx, 0, { id: `stg-${Date.now()}`, title: t, items: [] });
  activeStageIndex = insertIdx; localStorage.setItem("coop_active_stage_idx", activeStageIndex); el.newStageInput.value = ""; renderAll(); pushState();
};
el.memoInput.oninput = () => { state.memo = el.memoInput.value; clearTimeout(memoDebounceTimer); memoDebounceTimer = setTimeout(pushState, 250); };
    
el.roomTitleInput.oninput = () => {
  state.roomTitle = el.roomTitleInput.value; el.roomTitleDisplay.textContent = state.roomTitle || "Coop Run Tracker";
  clearTimeout(memoDebounceTimer); memoDebounceTimer = setTimeout(pushState, 250);
};

el.timerLimitInput.oninput = () => {
  const val = parseInt(el.timerLimitInput.value, 10); if (isNaN(val) || val <= 0) return;
  state.timerLimit = val; renderTimer(); 
  clearTimeout(memoDebounceTimer); memoDebounceTimer = setTimeout(pushState, 250);
};

el.freeModeInput.onchange = () => { state.freeMode = el.freeModeInput.checked; renderAll(); pushState(); };

el.btnDeleteRoom.onclick = async () => {
  if (!currentRoomId) { setSyncStatus("削除するルームが未選択です", "err"); return; }
  if (!confirm(`本当に現在のRoomID「${currentRoomId}」のデータを完全に削除しますか？\nこの操作は元に戻せません。`)) return;
  
  setSyncStatus("ルーム削除中...", "ok");
  isDeleting = true; // 👈 【追加】削除プロセス開始！
  try {
    // 【アトミック化】roomsとroom_indexの両方を一撃で同時に削除！
    const updates = {};
    updates[`rooms/${currentRoomId}`] = null;
    updates[`room_index/${currentRoomId}`] = null;
    await update(ref(db), updates);
    
    // 削除成功時のみデータ監視を切る
    if (activeRef) off(activeRef);
    
    currentRoomId = ""; localStorage.removeItem("coop_room_id");
    state = { timer: { running: false, remainingMs: 43200000 }, stages: [], roomTitle: "ルーム未選択", memo: "" };
    renderAll(); setSyncStatus("ルーム未選択");
  } catch (e) {
    console.error("削除エラー:", e);
    let errMsg = "削除に失敗しました";
    if (e && (e.code === "PERMISSION_DENIED" || (e.message && e.message.toUpperCase().includes("PERMISSION")))) {
      errMsg = "削除権限がありません";
    } else if (!navigator.onLine) {
      errMsg = "通信エラー: ネットワーク未接続";
    }
    setSyncStatus(errMsg, "err");
  } finally {
    isDeleting = false; // 👈 【追加】削除終了、フラグを戻す
  }
};

el.btnExportJson.onclick = () => {
  const payload = { ...state, timer: { running: false, remainingMs: getRemainingMs(), endTimestamp: null } };
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }));
  a.download = `coop-run-${currentRoomId}.json`; a.click();
};
el.btnImportJson.onclick = () => el.fileInputJson.click();
el.fileInputJson.onchange = async (e) => {
  const f = e.target.files?.[0]; if (!f) return;
  try { state = normalizeState(JSON.parse(await f.text())); renderAll(); await pushState(); } catch (err) { alert("JSONエラー"); }
  e.target.value = "";
};

const showLoginModal = () => {
  if (document.getElementById("loginOverlay")) return;
  const div = document.createElement("div"); div.id = "loginOverlay";
  div.innerHTML = `<div class="login-card"><h2>Coop Run Tracker ログイン</h2><input id="loginEmail" type="text" placeholder="ID (メールアドレス形式)" required /><input id="loginPassword" type="password" placeholder="パスワード" required /><button id="btnLogin" class="success">ログイン</button><div id="loginError" class="login-error"></div></div>`;
  document.body.appendChild(div);
  
  document.getElementById("btnLogin").onclick = async () => {
    const email = document.getElementById("loginEmail").value.trim(), password = document.getElementById("loginPassword").value, errorEl = document.getElementById("loginError");
    try { await signInWithEmailAndPassword(auth, email, password); div.remove(); }
    catch(e) { errorEl.textContent = "IDまたはパスワードが違います。"; }
  };
};

onAuthStateChanged(auth, user => {
  if (user) {
    if (currentRoomId) { connectRoom(currentRoomId); }
    else { state = { timer: { running: false, remainingMs: 43200000 }, stages: [], roomTitle: "ルーム未選択", memo: "" }; renderAll(); setSyncStatus("ルーム未選択"); }

    onValue(ref(db, "room_index"), sn => { // 👈 監視ノードを room_index に変更
      const elS = el.roomSelect; elS.innerHTML = '<option value="">ルーム一覧...</option>';
      if (sn.exists()) {
        Object.keys(sn.val()).forEach(id => {
          const o = document.createElement("option"); o.value = id; o.textContent = id;
          if (id === currentRoomId) o.selected = true; elS.appendChild(o);
        });
      }
    }, err => {
      console.error("ルーム一覧の監視エラー:", err);
      setSyncStatus("一覧同期エラー", "err");
    });
  } else { showLoginModal(); }
});

el.roomSelect.onchange = e => { 
  if (e.target.value) { connectRoom(e.target.value); }
  else {
    if (activeRef) off(activeRef);
    currentRoomId = ""; localStorage.removeItem("coop_room_id");
    state = { timer: { running: false, remainingMs: 43200000 }, stages: [], roomTitle: "ルーム未選択", memo: "" };
    renderAll(); setSyncStatus("ルーム未選択");
  }
};

el.btnToggleMode.onclick = () => {
  isPlayMode = !isPlayMode; document.body.classList.toggle("play-mode", isPlayMode);
  el.btnToggleMode.textContent = isPlayMode ? "🎮 プレイモード" : "📝 編集モード";
  el.btnToggleMode.className = isPlayMode ? "secondary small-btn" : "success small-btn";
};

el.btnShowResults.onclick = () => showResults();
document.getElementById("btnCloseResult").onclick = () => { 
  document.getElementById("resultModal").style.display = "none"; 
  isResultDismissed = true; // 👈 修正（手動で閉じたことを記録）
};

document.getElementById("btnCopyResult").onclick = async () => {
  const elapsedMs = getElapsedMs();
  let text = `🏆 Coop Run Tracker 完走リザルト 🏆\nルーム名: ${state.roomTitle || "なし"} (RoomID: ${currentRoomId})\n`;
  
  if (state.freeMode !== true && state.freeMode !== "true") {
    text += `最終タイム: ${formatDuration(elapsedMs)}\n`;
  }
  text += `\n--- タイムライン ---\n`;

  const completed = [];
  state.stages.forEach(stg => {
    (stg.items || []).forEach(it => { if (it.done && it.completedAt) completed.push({ ...it, sTitle: stg.title }); });
  });
  completed.sort((a,b) => a.completedAt - b.completedAt);
  completed.forEach(it => {
    const timeStr = (state.freeMode === true || state.freeMode === "true")
      ? (() => { const d = new Date(it.completedAt || Date.now()); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; })()
      : formatDuration(it.elapsedMsAtCheck || 0);
    text += `[${timeStr}] [${it.sTitle}] ${it.text} (by ${it.doneBy})\n`;
  });
  
  try {
    // 👇 コピーが確実にOS側に完了するのを待ってから、完了アラート（alert）を出す！
    await navigator.clipboard.writeText(text); 
    alert("リザルトデータをクリップボードにコピーしました！");
  } catch (err) {
    console.error("コピー失敗:", err);
    alert("コピーに失敗しました。ブラウザの権限設定を確認してください。");
  }
};

setInterval(renderTimer, 250);
