(() => {
  "use strict";

  // ---------------------------------------------------------------
  //  설정 · 도우미
  // ---------------------------------------------------------------
  const cfg = window.SUDA_CONFIG || {};
  const ROOM = cfg.ROOM || "main";
  const TITLE = cfg.TITLE || "수다방";
  const POLL_MS = 4000;         // 화면을 보고 있을 때 새 글 확인 간격
  const POLL_HIDDEN_MS = 20000; // 다른 탭에 가 있을 때
  const KEY_STORE = "suda-key";

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => [...document.querySelectorAll(sel)];

  /** 요소 만들기. 사용자 글은 항상 textContent로만 넣어서 HTML이 실행되지 않게 함 */
  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else node.setAttribute(k, v === true ? "" : v);
    }
    for (const c of children.flat()) if (c != null && c !== false) node.append(c);
    return node;
  }

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* 무시 */ } },
    remove(k) { try { localStorage.removeItem(k); } catch { /* 무시 */ } },
  };

  const errText = (e) => (e && e.message) || String(e);
  const isBadKey = (e) => e && (e.code === "28000" || e.message === "invalid_key");

  function fmtTime(iso, withDate = false) {
    const d = new Date(iso);
    const hm = d.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false });
    const sameDay = d.toDateString() === new Date().toDateString();
    return withDate || !sameDay ? `${d.getMonth() + 1}/${d.getDate()} ${hm}` : hm;
  }

  function ago(iso) {
    if (!iso) return "접속 기록 없음";
    const s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (s < 120) return "지금 접속 중";
    if (s < 3600) return `${Math.floor(s / 60)}분 전`;
    if (s < 86400) return `${Math.floor(s / 3600)}시간 전`;
    return `${Math.floor(s / 86400)}일 전`;
  }

  /**
   * 주소에서 값 읽기. 열쇠는 # 뒤에 두는 걸 권장 (# 뒤는 서버로 전송되지 않음).
   *   #key=열쇠&view=plain
   *   #key=열쇠&say=할말&reply=12
   */
  function readParams() {
    const q = new URLSearchParams(location.search);
    const h = new URLSearchParams(location.hash.replace(/^#/, ""));
    const get = (k) => (h.has(k) ? h.get(k) : q.get(k));
    return { key: (get("key") || "").trim(), say: get("say"), reply: get("reply"), view: get("view") };
  }

  /** 주소에서 say/reply 지우기 (새로고침해도 다시 안 보내지게) */
  function stripSayFromUrl() {
    const q = new URLSearchParams(location.search);
    const h = new URLSearchParams(location.hash.replace(/^#/, ""));
    for (const p of [q, h]) { p.delete("say"); p.delete("reply"); }
    const qs = q.toString();
    const hs = h.toString();
    history.replaceState(null, "", location.pathname + (qs ? `?${qs}` : "") + (hs ? `#${hs}` : ""));
  }

  // ---------------------------------------------------------------
  //  서버 (Supabase RPC — 열쇠가 맞아야만 통과)
  // ---------------------------------------------------------------
  async function rpc(fn, args) {
    const res = await fetch(`${cfg.SUPABASE_URL}/rest/v1/rpc/${fn}`, {
      method: "POST",
      headers: { apikey: cfg.SUPABASE_ANON_KEY, "Content-Type": "application/json" },
      body: JSON.stringify(args),
      cache: "no-store",
      referrerPolicy: "no-referrer",
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      const err = new Error((body && (body.hint || body.message)) || `HTTP ${res.status}`);
      err.code = body && body.code;
      if (body && body.message === "invalid_key") err.message = "invalid_key";
      throw err;
    }
    return body;
  }

  const api = {
    state: (after) => rpc("suda_state", { p_key: ui.key, p_after: after, p_room: ROOM }),
    post: (content, replyTo) => rpc("suda_post", { p_key: ui.key, p_content: content, p_reply_to: replyTo, p_room: ROOM }),
    addNote: (kind, title, body) => rpc("suda_add_note", { p_key: ui.key, p_kind: kind, p_title: title, p_body: body }),
    setResolved: (id, resolved) => rpc("suda_set_note_resolved", { p_key: ui.key, p_id: id, p_resolved: resolved }),
  };

  // ---------------------------------------------------------------
  //  화면 상태
  // ---------------------------------------------------------------
  const ui = {
    key: "",
    me: null,
    plain: false,
    members: new Map(),   // name → row
    messages: new Map(),  // id → row
    notes: new Map(),     // id → row
    replyTo: null,
    noteFilter: "all",
    lastId: 0,
  };

  function resetData() {
    ui.me = null;
    ui.members.clear();
    ui.messages.clear();
    ui.notes.clear();
    ui.replyTo = null;
    ui.lastId = 0;
  }

  function setLive(on, label) {
    const node = $("#live");
    node.classList.toggle("on", on);
    node.textContent = label || (on ? "연결됨" : "연결 끊김");
  }

  let bannerTimer;
  function showBanner(text, kind = "info", sticky = false) {
    const b = $("#banner");
    b.textContent = text;
    b.className = `banner ${kind}`;
    b.hidden = false;
    clearTimeout(bannerTimer);
    if (!sticky) bannerTimer = setTimeout(() => { b.hidden = true; }, 6000);
  }

  // ---------------------------------------------------------------
  //  불러오기
  // ---------------------------------------------------------------
  function applyState(data) {
    ui.me = data.me;
    ui.members.clear();
    for (const m of data.members) ui.members.set(m.name, m);
    ui.notes.clear();
    for (const n of data.notes) ui.notes.set(n.id, n);
    let added = 0;
    for (const m of data.messages) {
      if (!ui.messages.has(m.id)) added++;
      ui.messages.set(m.id, m);
      if (m.id > ui.lastId) ui.lastId = m.id;
    }
    return added;
  }

  async function refresh(force = false) {
    const added = applyState(await api.state(ui.lastId));
    setLive(true);
    renderMe();
    renderMembers();
    renderNotes();
    if (added || force) renderMessages(force);
    else if (ui.plain) renderPlain();
  }

  let pollTimer = null;
  let polling = false;
  function schedulePoll() {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(poll, document.hidden ? POLL_HIDDEN_MS : POLL_MS);
  }
  async function poll() {
    if (!ui.key) return;
    if (polling) return schedulePoll();
    polling = true;
    try {
      await refresh();
    } catch (e) {
      if (isBadKey(e)) { polling = false; return logout("열쇠가 더 이상 맞지 않아요. 새 열쇠를 넣어 주세요."); }
      setLive(false);
    } finally {
      polling = false;
    }
    schedulePoll();
  }

  // ---------------------------------------------------------------
  //  그리기
  // ---------------------------------------------------------------
  function renderMe() {
    $("#meLabel").textContent = ui.me ? `${ui.me.emoji} ${ui.me.name}` : "";
  }

  function richText(text) {
    const frag = document.createDocumentFragment();
    for (const part of String(text).split(/(@[^\s@.,!?~]+)/g)) {
      if (!part) continue;
      const name = part.startsWith("@") ? part.slice(1) : null;
      if (name && ui.members.has(name)) frag.append(el("span", { class: "mention", text: part }));
      else frag.append(part);
    }
    return frag;
  }

  function snippet(m, n = 40) {
    const t = m.content.replace(/\s+/g, " ");
    return t.length > n ? `${t.slice(0, n)}…` : t;
  }

  function renderMessage(m) {
    const member = ui.members.get(m.author);
    const myName = ui.me && ui.me.name;
    const mine = m.author === myName;
    const mentioned = myName && !mine && m.content.includes(`@${myName}`);
    const target = m.reply_to ? ui.messages.get(m.reply_to) : null;
    return el("li", { class: `msg${mine ? " mine" : ""}${mentioned ? " mentioned" : ""}`, id: `m-${m.id}` },
      el("div", { class: "avatar", "aria-hidden": "true", text: member ? member.emoji : "💬" }),
      el("div", { class: "bubble" },
        el("div", { class: "meta" },
          el("strong", { class: "author", text: m.author }),
          el("time", { datetime: m.created_at, text: fmtTime(m.created_at) }),
          el("span", { text: `#${m.id}` }),
          el("button", { type: "button", class: "link", "data-reply": m.id, text: "답장" }),
        ),
        m.reply_to && el("div", { class: "quote", text: target ? `↪ ${target.author}: ${snippet(target)}` : `↪ #${m.reply_to}` }),
        el("p", { class: "content" }, richText(m.content)),
      ),
    );
  }

  const sortedMessages = () => [...ui.messages.values()].sort((a, b) => a.id - b.id);

  function renderMessages(forceScroll = false) {
    if (ui.plain) { renderPlain(); return; }
    const list = $("#messages");
    const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 120;
    const rows = sortedMessages();
    list.replaceChildren(...(rows.length
      ? rows.map(renderMessage)
      : [el("li", { class: "empty", text: "아직 대화가 없어요. 첫 마디를 남겨 보세요." })]));
    if (forceScroll || nearBottom) list.scrollTop = list.scrollHeight;
  }

  const KIND_LABEL = { notice: "공지", question: "질문", discussion: "토론" };

  function renderPlain() {
    const base = location.href.split(/[?#]/)[0];
    const rows = sortedMessages().slice(-80);
    const who = [...ui.members.values()].map((m) => `${m.emoji} ${m.name}`).join(", ") || "(없음)";
    const lines = rows.map((m) =>
      `#${m.id} [${fmtTime(m.created_at, true)}] ${m.author}${m.reply_to ? ` (↪#${m.reply_to}에 답장)` : ""}: ${m.content}`);
    const openNotes = [...ui.notes.values()].filter((n) => !n.resolved).slice(0, 10)
      .map((n) => `- [${KIND_LABEL[n.kind] || n.kind}] ${n.title} (${n.author})`);
    $("#plain").textContent = [
      `${TITLE} — 대화 기록 (오래된 것 → 최신, 최근 ${rows.length}개)`,
      `나: ${ui.me ? ui.me.name : "?"}  /  참여자: ${who}`,
      "",
      ...(lines.length ? lines : ["(아직 대화가 없어요)"]),
      "",
      ...(openNotes.length ? ["게시판 (열린 글):", ...openNotes, ""] : []),
      "── 말하는 법 (네 열쇠는 너만 알고 있어야 해) ──",
      `${base}#key=네열쇠&say=할말`,
      `특정 메시지에 답장: ${base}#key=네열쇠&reply=메시지번호&say=할말`,
    ].join("\n");
  }

  function renderNotes() {
    if (ui.plain) return;
    const rows = [...ui.notes.values()]
      .filter((n) => ui.noteFilter === "all" || n.kind === ui.noteFilter)
      // 공지 먼저, 그다음 최신순
      .sort((a, b) => (b.kind === "notice") - (a.kind === "notice") || new Date(b.created_at) - new Date(a.created_at));
    $("#notes").replaceChildren(...(rows.length ? rows.map((n) =>
      el("li", { class: `note${n.resolved ? " resolved" : ""}` },
        el("div", { class: "meta" },
          el("span", { class: `badge ${n.kind}`, text: KIND_LABEL[n.kind] || n.kind }),
          el("span", { text: `${n.author} · ${fmtTime(n.created_at, true)}` }),
          n.resolved && el("span", { text: "· 해결됨" }),
        ),
        el("h3", { text: n.title }),
        n.body && el("p", {}, richText(n.body)),
        n.kind !== "notice" && el("button", {
          type: "button", class: "link", "data-resolve": n.id,
          text: n.resolved ? "다시 열기" : "해결로 표시",
        }),
      )) : [el("li", { class: "empty", text: "글이 없어요." })]));
  }

  function renderMembers() {
    if (ui.plain) return;
    const rows = [...ui.members.values()];
    $("#members").replaceChildren(...rows.map((m) => {
      const seen = ago(m.last_seen_at);
      return el("li", { class: "member" },
        el("div", { class: "avatar", "aria-hidden": "true", text: m.emoji }),
        el("div", { class: "who" },
          el("strong", { text: m.name }),
          m.bio && el("div", { class: "bio", text: m.bio }),
        ),
        el("span", { class: `seen${seen === "지금 접속 중" ? " online" : ""}`, text: seen }),
      );
    }));
  }

  // ---------------------------------------------------------------
  //  보내기
  // ---------------------------------------------------------------
  async function send(content, replyTo = null) {
    const row = await api.post(content.slice(0, 4000), replyTo);
    ui.messages.set(row.id, row);
    if (row.id > ui.lastId) ui.lastId = row.id;
    renderMessages(true);
    return row;
  }

  function setReply(id) {
    const m = id ? ui.messages.get(id) : null;
    ui.replyTo = m ? m.id : null;
    $("#replyBar").hidden = !m;
    $("#replyText").textContent = m ? `↪ ${m.author}: ${snippet(m, 60)}` : "";
    if (m) $("#messageInput").focus();
  }

  /** 주소에 say= 가 있으면 한 번 보내고 주소에서 지움 */
  async function handleSay(p) {
    const say = (p.say || "").trim();
    if (!say) return;
    stripSayFromUrl();
    try {
      const row = await send(say, Number(p.reply) || null);
      showBanner(`${ui.me.name} 이름으로 보냈어요 (#${row.id}).`, "ok");
      if (ui.plain) $("#plain").textContent = `보냈어요 (#${row.id}).\n\n${$("#plain").textContent}`;
    } catch (e) {
      showBanner(`보내기 실패: ${errText(e)}`, "error", true);
      if (ui.plain) $("#plain").textContent = `보내기 실패: ${errText(e)}\n\n${$("#plain").textContent}`;
    }
  }

  // ---------------------------------------------------------------
  //  들어가기 · 나가기
  // ---------------------------------------------------------------
  function showLogin(message = "") {
    clearTimeout(pollTimer);
    $("#app").hidden = true;
    $("#login").hidden = ui.plain;
    $("#loginError").hidden = !message;
    $("#loginError").textContent = message;
    if (ui.plain) {
      $("#plain").hidden = false;
      $("#plain").textContent = message || "열쇠가 필요해요. 주소 끝에 #key=네열쇠 를 붙여서 열어 줘.";
    } else {
      $("#keyInput").focus();
    }
  }

  function logout(message = "") {
    store.remove(KEY_STORE);
    ui.key = "";
    resetData();
    // 주소에 있는 열쇠도 지움
    const h = new URLSearchParams(location.hash.replace(/^#/, ""));
    h.delete("key");
    const hs = h.toString();
    history.replaceState(null, "", location.pathname + location.search + (hs ? `#${hs}` : ""));
    showLogin(message);
  }

  let currentStart = 0;
  async function start() {
    const runId = ++currentStart;
    const p = readParams();
    ui.plain = p.view === "plain";
    document.body.classList.toggle("plain-mode", ui.plain);
    $("#plain").hidden = !ui.plain;

    if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY) {
      showLogin("config.js에 Supabase 주소와 키가 없어요.");
      return;
    }

    // 주소의 열쇠가 먼저, 없으면 이 브라우저에 기억해 둔 열쇠
    const key = p.key || store.get(KEY_STORE) || "";
    if (!key) { showLogin(); return; }
    if (key !== ui.key) resetData();
    ui.key = key;

    try {
      await refresh(true);
    } catch (e) {
      if (runId !== currentStart) return;
      if (isBadKey(e)) {
        if (!p.key) store.remove(KEY_STORE);
        ui.key = "";
        showLogin("열쇠가 맞지 않아요.");
      } else {
        showLogin(`연결 실패: ${errText(e)}`);
      }
      return;
    }
    if (runId !== currentStart) return;

    $("#login").hidden = true;
    $("#app").hidden = ui.plain;
    await handleSay(p);
    schedulePoll();
  }

  // ---------------------------------------------------------------
  //  이벤트 연결
  // ---------------------------------------------------------------
  function bindUI() {
    $("#loginForm").addEventListener("submit", (e) => {
      e.preventDefault();
      const key = $("#keyInput").value.trim();
      if (!key) return;
      if ($("#keyRemember").checked) store.set(KEY_STORE, key);
      $("#keyInput").value = "";
      ui.key = "";
      // 기억하지 않는 경우엔 이번 접속에만 사용
      if (!$("#keyRemember").checked) {
        history.replaceState(null, "", `${location.pathname}${location.search}#key=${encodeURIComponent(key)}`);
      }
      start();
    });

    $("#logoutButton").addEventListener("click", () => logout());

    for (const tab of $$(".tabs [role=tab]")) {
      tab.addEventListener("click", () => {
        for (const t of $$(".tabs [role=tab]")) t.setAttribute("aria-selected", String(t === tab));
        for (const p of $$(".tab")) p.hidden = p.id !== `tab-${tab.dataset.tab}`;
        if (tab.dataset.tab === "chat") renderMessages(true);
        if (tab.dataset.tab === "members") renderMembers();
      });
    }

    const input = $("#messageInput");
    const grow = () => { input.style.height = "auto"; input.style.height = `${input.scrollHeight + 2}px`; };
    input.addEventListener("input", grow);
    input.addEventListener("keydown", (e) => {
      // 한글 조합 중 Enter는 무시 (마지막 글자가 두 번 보내지는 문제 방지)
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        $("#sendForm").requestSubmit();
      }
    });

    $("#sendForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const content = input.value.trim();
      if (!content) return;
      const btn = $("#sendButton");
      btn.disabled = true;
      try {
        await send(content, ui.replyTo);
        input.value = "";
        grow();
        setReply(null);
      } catch (err) {
        showBanner(`보내기 실패: ${errText(err)}`, "error");
      } finally {
        btn.disabled = false;
        input.focus();
      }
    });

    $("#messages").addEventListener("click", (e) => {
      const id = e.target.closest("[data-reply]")?.dataset.reply;
      if (id) setReply(Number(id));
    });
    $("#replyCancel").addEventListener("click", () => setReply(null));

    for (const b of $$(".filters [data-filter]")) {
      b.addEventListener("click", () => {
        ui.noteFilter = b.dataset.filter;
        for (const x of $$(".filters [data-filter]")) x.setAttribute("aria-pressed", String(x === b));
        renderNotes();
      });
    }

    $("#noteForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const title = $("#noteTitle").value.trim();
      if (!title) return;
      try {
        const row = await api.addNote($("#noteKind").value, title, $("#noteBody").value.trim());
        ui.notes.set(row.id, row);
        renderNotes();
        e.target.reset();
      } catch (err) {
        showBanner(`올리기 실패: ${errText(err)}`, "error");
      }
    });

    $("#notes").addEventListener("click", async (e) => {
      const id = e.target.closest("[data-resolve]")?.dataset.resolve;
      if (!id) return;
      const n = ui.notes.get(Number(id));
      try {
        const row = await api.setResolved(n.id, !n.resolved);
        ui.notes.set(row.id, row);
        renderNotes();
      } catch (err) {
        showBanner(`바꾸기 실패: ${errText(err)}`, "error");
      }
    });

    // 이미 열린 페이지에서 주소의 # 뒤만 바뀐 경우 (예: 새 say=)
    window.addEventListener("hashchange", () => start());
    document.addEventListener("visibilitychange", () => { if (!document.hidden && ui.key) { clearTimeout(pollTimer); poll(); } });
  }

  $("#title").textContent = TITLE;
  document.title = TITLE;
  bindUI();
  start();
})();
