import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getDatabase, ref, set, onValue, off } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";
// 👇 認証用のモジュール（getAuth、ログイン処理、状態監視）を追加 [2.1]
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
const auth = getAuth(app); // 👈 認証インスタンスの初期化
const DURATION_MS = 12 * 60 * 60 * 1000;

const DEFAULT_STATE = {
  updatedAt: Date.now(), memo: "", roomTitle: "Coop Run Tracker", timerLimit: 12, freeMode: false,
  timer: { running: false, remainingMs: 43200000, endTimestamp: null },
  stages: []
};

let currentRoomId = localStorage.getItem("coop_room_id") || "";
let state = structuredClone(DEFAULT_STATE), activeRef = null, isApplyingRemote = false, memoDebounceTimer = null;
let singleView = localStorage.getItem("coop_single_view") === "true";
let isPlayMode = false;
let activeStageIndex = parseInt(localStorage.getItem("coop_active_stage_idx") || "0", 10);

const el = {
  syncStatus: document.getElementById("syncStatus"), timerDisplay: document.getElementById("timerDisplay"),
  btnResetTimer: document.getElementById("btnResetTimer"),
  roomIdInput: document.getElementById("roomIdInput"), btnConnectRoom: document.getElementById("btnConnectRoom"),
  roomSelect: document.getElementById("roomSelect"), btnToggleMode: document.getElementById("btnToggleMode"),
  roomTitleDisplay: document.getElementById("roomTitleDisplay"), roomTitleInput: document.getElementById("roomTitleInput"),
  timerLimitInput: document.getElementById("timerLimitInput"), progressContainer: document.getElementById("progressContainer"),
  btnDeleteRoom: document.getElementById("btnDeleteRoom"), freeModeInput: document.getElementById("freeModeInput"),
  btnExportJson: document.getElementById("btnExportJson"), btnImportJson: document.getElementById("btnImportJson"),
  fileInputJson: document.getElementById("fileInputJson"), btnPrevStage: document.getElementById("btnPrevStage"),
  btnNextStage: document.getElementById("btnNextStage"), currentStageLabel: document.getElementById("currentStageLabel"),
  btnToggleView: document.getElementById("btnToggleView"), newStageInput: document.getElementById("newStageInput"),
  btnAddStage: document.getElementById("btnAddStage"), stagesContainer: document.getElementById("stagesContainer"),
  memoInput: document.getElementById("memoInput")
};

el.roomIdInput.value = "";
const setSyncStatus = (text, cls = "") => { el.syncStatus.textContent = text; el.syncStatus.className = `sync-status ${cls}`.trim(); };
const getLimitMs = () => (state.timerLimit || 12) * 60 * 60 * 1000;

const normalizeState = (raw) => {
  const merged = { ...structuredClone(DEFAULT_STATE), ...(raw || {}), timer: { ...structuredClone(DEFAULT_STATE.timer), ...((raw && raw.timer) || {}) } };
  if (raw) merged.stages = Array.isArray(raw.stages) ? raw.stages : [];
  merged.roomTitle = raw && typeof raw.roomTitle === "string" ? raw.roomTitle : "Coop Run Tracker";
  merged.timerLimit = raw && typeof raw.timerLimit === "number" ? raw.timerLimit : 12;
  // ➔ 【変更後：どちらの型が来ても正しく中身を保持するように修正】
  merged.freeMode = raw && (raw.freeMode === true || raw.freeMode === "true");
  return merged;
};

const pushState = async () => {
  if (isApplyingRemote || !activeRef) return;
  state.updatedAt = Date.now();
  try { await set(activeRef, state); setSyncStatus(`同期中 (${currentRoomId})`, "ok"); }
  catch (e) { setSyncStatus("同期エラー", "err"); }
};

const connectRoom = (roomId) => {
  const cleanId = (roomId || "").trim(); if (!cleanId) return;
  if (activeRef) off(activeRef);
  currentRoomId = cleanId; localStorage.setItem("coop_room_id", currentRoomId);
  activeRef = ref(db, `rooms/${currentRoomId}/state`); setSyncStatus(`接続中...`);
  onValue(activeRef, s => {
    isApplyingRemote = true;
    try { 
      state = normalizeState(s.exists() ? s.val() : DEFAULT_STATE); 
      if (!s.exists()) set(activeRef, state); 
      renderAll(); setSyncStatus(`同期中 (${currentRoomId})`, "ok"); 
    }
    finally { isApplyingRemote = false; }
  }, () => setSyncStatus("接続エラー", "err"));
};

const getRemainingMs = () => state.timer.running && typeof state.timer.endTimestamp === "number" ? state.timer.endTimestamp - Date.now() : state.timer.remainingMs || getLimitMs();
const formatDuration = (ms) => {
  const s = Math.max(0, Math.floor(Math.abs(ms) / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return `${ms < 0 ? "-" : ""}${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};

// 変更後：停止中（runningがfalse）のときにグリーン（--accent-2）にする
const renderTimer = () => {
  const rem = getRemainingMs(); el.timerDisplay.textContent = formatDuration(rem);
  el.timerDisplay.style.color = state.timer.running ? "var(--text)" : "var(--accent-2)";
  el.timerDisplay.className = `timer-display ${rem < 0 ? "over" : rem <= 3600000 ? "warn" : ""}`;
};

const renderProgressBar = () => {
  el.progressContainer.innerHTML = "";
  let previousStagesComplete = true;
  state.stages.forEach(s => {
    const total = (s.items || []).length, done = (s.items || []).filter(it => it.done).length;
    const pct = total > 0 ? (done / total) * 100 : 100;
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
  el.btnToggleView.textContent = singleView ? "1ステージ表示" : "全ステージ表示";
  el.stagesContainer.className = `stages-grid ${singleView ? "single-view" : ""}`;
  el.stagesContainer.innerHTML = "";

  const list = singleView ? [{ stage: state.stages[activeStageIndex], stageIdx: activeStageIndex }] : state.stages.map((s, i) => ({ stage: s, stageIdx: i }));
  list.forEach(({ stage, stageIdx }) => {
    if (!stage) return;
    const card = document.createElement("article");
    card.className = `stage-card ${stageIdx === activeStageIndex ? "active" : ""}`;
    const doneCount = (stage.items || []).filter(it => it.done).length;

    // 👇 ステージヘッダー内にステージ並び替え用の「▲」「▼」ボタン（小サイズ）を配置
    card.innerHTML = `<div class="stage-header"><input type="text" class="stage-title-input" value="${stage.title}" style="background:transparent; border:none; font-size:0.85rem; font-weight:700; color:var(--text); flex:1; min-width:0; margin-right:8px; padding:0;" /><div class="group"><span class="badge">${doneCount} / ${(stage.items || []).length}</span><button class="secondary small-btn" id="sel-${stageIdx}">選択</button><button class="secondary small-btn" id="stgup-${stageIdx}">▲</button><button class="secondary small-btn" id="stgdown-${stageIdx}">▼</button><button class="danger small-btn" id="del-${stageIdx}">ステージ削除</button></div></div><ul class="item-list" id="list-${stageIdx}"></ul><form class="add-row" id="add-form-${stageIdx}"><input type="text" placeholder="タスクを入力..." required><button type="submit" class="small-btn">タスク追加</button></form>`;

    const titleInp = card.querySelector(".stage-title-input");
    titleInp.onchange = () => { stage.title = titleInp.value; pushState(); };

    card.querySelector(`#sel-${stageIdx}`).onclick = () => { activeStageIndex = stageIdx; localStorage.setItem("coop_active_stage_idx", activeStageIndex); renderAll(); };
    card.querySelector(`#del-${stageIdx}`).onclick = () => { if (state.stages.length <= 0) return; state.stages.splice(stageIdx, 1); activeStageIndex = Math.max(0, activeStageIndex - 1); localStorage.setItem("coop_active_stage_idx", activeStageIndex); renderAll(); pushState(); };

    // 👇 ステージの順序入れ替え「▲」ボタンの処理
    card.querySelector(`#stgup-${stageIdx}`).onclick = () => {
      if (stageIdx === 0) return;
      [state.stages[stageIdx], state.stages[stageIdx - 1]] = [state.stages[stageIdx - 1], state.stages[stageIdx]];
      activeStageIndex = stageIdx - 1; localStorage.setItem("coop_active_stage_idx", activeStageIndex);
      renderAll(); pushState();
    };
    // 👇 ステージの順序入れ替え「▼」ボタンの処理
    card.querySelector(`#stgdown-${stageIdx}`).onclick = () => {
      if (stageIdx === state.stages.length - 1) return;
      [state.stages[stageIdx], state.stages[stageIdx + 1]] = [state.stages[stageIdx + 1], state.stages[stageIdx]];
      activeStageIndex = stageIdx + 1; localStorage.setItem("coop_active_stage_idx", activeStageIndex);
      renderAll(); pushState();
    };

    const ul = card.querySelector(`#list-${stageIdx}`);
    (stage.items || []).forEach((item, itemIdx) => {
      const li = document.createElement("li"); li.className = "item-row";
          
      // 👇 1. 完了時に「誰が」「タイマー残り何時間か」を表示するバッジを作成
      // 変更後：フリーモードのON/OFFに応じて表示する時間を自動切替
      let timeLabel = "";
      if (item.done && item.doneBy) {
        // 真偽値でも文字列でも「true」であればフリーモードと判定します
        if (state.freeMode === true || state.freeMode === "true") {
          // フリーモード：現実の完了日時（月/日 時:分）を整形して表示
          const d = new Date(item.completedAt || Date.now());
          timeLabel = `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
        } else {
          // RTAモード：計測タイマーの残りスプリット時間を表示
          timeLabel = formatDuration(item.remainingMsAtCheck || 0);
        }
      }

      const badgeText = (item.done && item.doneBy) 
        ? `<span style="font-size:0.7rem; color:var(--muted); margin-left:4px;">(🧑‍🌾 ${item.doneBy} / ${timeLabel})</span>` 
        : "";
          
      // リスト行のHTML生成（バッジを挟み込みます）
      li.innerHTML = `<input type="checkbox" ${item.done ? "checked" : ""}><input type="text" class="task-inp ${item.done ? 'done' : ''}" value="${item.text}" style="background:transparent; border:none; color:inherit; font:inherit; outline:none; flex:1; padding:0;">${badgeText}<button class="secondary small-btn" id="up-${stageIdx}-${itemIdx}">▲</button><button class="secondary small-btn" id="down-${stageIdx}-${itemIdx}">▼</button><button class="secondary small-btn" id="del-${stageIdx}-${itemIdx}">×</button>`;
          
      // 👇 2. クリックトグル時に「ユーザー名」「タイムスタンプ」「残り時間」を自動記録
      li.onclick = (e) => {
        if (e.target.classList.contains("task-inp") || e.target.tagName === "BUTTON") return;
        
        if (e.target.type === "checkbox") {
          item.done = e.target.checked;
        } else {
          item.done = !item.done;
        }
            
        if (item.done) {
          // ログイン中のメールからID名を取得、タイムスタンプと現在の残り時間を自動保存！ [2.1, 2.2]
          const email = auth.currentUser ? auth.currentUser.email : "";
          item.doneBy = email ? email.split("@")[0] : "プレイヤー";
          item.completedAt = Date.now();
          item.remainingMsAtCheck = getRemainingMs();
        } else {
          // チェック解除時はデータを消去
          item.doneBy = "";
          item.completedAt = null;
          item.remainingMsAtCheck = null;
        }
            
        // 👇 【追加】すべてのタスクが100%完了した時にタイマーを自動停止する処理
        let total = 0, done = 0;
        state.stages.forEach(stg => {
          (stg.items || []).forEach(it => {
            total++;
            if (it.done) done++;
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
  el.btnDeleteRoom.disabled = isUnconnected;
  el.btnExportJson.disabled = isUnconnected;
  el.btnImportJson.disabled = isUnconnected;
  el.roomTitleInput.disabled = isUnconnected;
  el.timerLimitInput.disabled = isUnconnected;
  el.btnPrevStage.disabled = isUnconnected;
  el.btnNextStage.disabled = isUnconnected;
  el.btnToggleView.disabled = isUnconnected;
  el.newStageInput.disabled = isUnconnected;
  el.btnAddStage.disabled = isUnconnected;
  el.btnToggleMode.disabled = isUnconnected;
  el.btnResetTimer.disabled = isUnconnected;
  el.memoInput.disabled = isUnconnected;
  el.freeModeInput.disabled = isUnconnected;
};
const renderAll = () => { renderTimer(); renderStages(); renderMemo(); renderProgressBar(); };

el.btnConnectRoom.onclick = () => {
  const newId = el.roomIdInput.value.trim(); if (!newId) return;
  connectRoom(newId); el.roomIdInput.value = "";
};

// 👇 時計（タイマーDisplay）自体のクリックで「計測開始 / ストップ」を制御
el.timerDisplay.onclick = () => {
  if (!currentRoomId) return;
  if (state.timer.running) {
    state.timer.remainingMs = getRemainingMs(); state.timer.running = false; state.timer.endTimestamp = null;
  } else {
    state.timer.running = true; state.timer.endTimestamp = Date.now() + (state.timer.remainingMs || getLimitMs());
  }
  renderTimer(); pushState();
};

// 👇 リセットボタンクリック時に、タイマーだけでなく「すべてのタスクチェック」も一括で強制解除！
el.btnResetTimer.onclick = () => {
  state.timer.running = false; state.timer.remainingMs = getLimitMs(); state.timer.endTimestamp = null;
  state.stages.forEach(stg => {
    (stg.items || []).forEach(it => { it.done = false; });
  });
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
  state.timerLimit = val; if (!state.timer.running) { state.timer.remainingMs = getLimitMs(); renderTimer(); }
  clearTimeout(memoDebounceTimer); memoDebounceTimer = setTimeout(pushState, 250);
};

el.freeModeInput.onchange = () => { state.freeMode = el.freeModeInput.checked; renderAll(); pushState(); };

el.btnDeleteRoom.onclick = async () => {
  if (!currentRoomId) { alert("削除するルームが選択されていません。"); return; }
  if (!confirm(`本当に現在のRoomID「${currentRoomId}」のデータを完全に削除しますか？\nこの操作は元に戻せません。`)) return;
  try {
    if (activeRef) off(activeRef);
    await set(ref(db, `rooms/${currentRoomId}`), null);
    alert("ルームデータを削除しました。");
    currentRoomId = ""; localStorage.removeItem("coop_room_id");
    state = { timer: { running: false, remainingMs: 43200000 }, stages: [], roomTitle: "ルーム未選択", memo: "" };
    renderAll(); setSyncStatus("ルーム未選択");
  } catch (e) { alert("エラーが発生しました。"); }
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

onValue(ref(db, "rooms"), sn => {
  const elS = el.roomSelect; elS.innerHTML = '<option value="">ルーム一覧...</option>';
  if (sn.exists()) {
    Object.keys(sn.val()).forEach(id => {
      const o = document.createElement("option"); o.value = id; o.textContent = id;
      if (id === currentRoomId) o.selected = true;
      elS.appendChild(o);
    });
  }
});
el.roomSelect.onchange = e => { 
  if (e.target.value) { 
    connectRoom(e.target.value); 
  } else {
    if (activeRef) off(activeRef);
    currentRoomId = ""; localStorage.removeItem("coop_room_id");
    state = { timer: { running: false, remainingMs: 43200000 }, stages: [], roomTitle: "ルーム未選択", memo: "" };
    renderAll(); setSyncStatus("ルーム未選択");
  }
};

el.btnToggleMode.onclick = () => {
  isPlayMode = !isPlayMode; document.body.classList.toggle("play-mode", isPlayMode);
  el.btnToggleMode.textContent = isPlayMode ? "編集" : "プレイ開始";
  el.btnToggleMode.className = isPlayMode ? "secondary small-btn" : "success small-btn";
};

setInterval(renderTimer, 250);

// 👇 未ログイン時に画面全体を覆うログイン入力窓（モーダル）を自動生成する関数 [2.2]
const showLoginModal = () => {
  // 既にログイン窓が存在している場合は二重表示を防ぐために終了
  if (document.getElementById("loginOverlay")) return;

  const div = document.createElement("div");
  div.id = "loginOverlay";
  div.innerHTML = `
    <div class="login-card">
      <h2>Coop Run Tracker ログイン</h2>
      <input id="loginEmail" type="text" placeholder="ID (メールアドレス形式)" required />
      <input id="loginPassword" type="password" placeholder="パスワード" required />
      <button id="btnLogin" class="success">ログイン</button>
      <div id="loginError" class="login-error"></div>
    </div>
  `;
  document.body.appendChild(div);

  // ログインボタンがクリックされた時の処理 [2.2]
  document.getElementById("btnLogin").onclick = async () => {
    const email = document.getElementById("loginEmail").value.trim();
    const password = document.getElementById("loginPassword").value;
    const errorEl = document.getElementById("loginError");
    errorEl.textContent = "";

    try {
      // Firebase Authenticationのメールログインを実行 [2.2]
      await signInWithEmailAndPassword(auth, email, password);
      div.remove(); // ログイン成功時に自動で入力窓を消去します [2.2]
    } catch (error) {
      console.error("ログイン失敗:", error);
      errorEl.textContent = "IDまたはパスワードが違います。";
    }
  };
};

// 👇 ユーザーのログイン状態を常に自動監視するリスナーを設置します [2.1]
onAuthStateChanged(auth, user => {
  if (user) {
    // ログインに成功した場合：安全にお部屋の接続を開始します [2.1]
    if (currentRoomId) {
      connectRoom(currentRoomId);
    } else {
      state = { timer: { running: false, remainingMs: 43200000 }, stages: [], roomTitle: "ルーム未選択", memo: "" };
      renderAll(); setSyncStatus("ルーム未選択");
    }
    
    // お部屋の一覧取得も、ログイン成功後のみ開始するようにして完全に保護します [2.3]
    onValue(ref(db, "rooms"), sn => {
      const elS = el.roomSelect; elS.innerHTML = '<option value="">ルーム一覧...</option>';
      if (sn.exists()) {
        Object.keys(sn.val()).forEach(id => {
          const o = document.createElement("option"); o.value = id; o.textContent = id;
          if (id === currentRoomId) o.selected = true;
          elS.appendChild(o);
        });
      }
    });
  } else {
    // 未ログイン（初回やセッション切れ）の場合：ログイン画面を強制表示します [2.2]
    showLoginModal();
  }
});
