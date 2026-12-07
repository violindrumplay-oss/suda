(() => {
  "use strict";

  // ---------------------------------------------------------------
  //  설정 · 도우미
  // ---------------------------------------------------------------
  const cfg = window.SUDA_CONFIG || {};
  const ROOM = cfg.ROOM || "main";
  const TITLE = cfg.TITLE || "수다방";
  const params = new URLSearchParams(location.search);
  const PLAIN = params.get("view") === "plain";
  const isConfigured = Boolean(cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY);

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => [...document.querySelectorAll(sel)];

  /** 요소 만들기. 사용자 글은 항상 textContent로만 넣어서 HTML이 실행되지 않게 함 */
  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? "" : v);
    }
    for (const c of children.flat()) if (c != null && c !== false) node.append(c);
    return node;
  }

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* 무시 */ } },
  };

  const errText = (e) => (e && (e.message || e.error_description)) || String(e);
  const isDuplicate = (e) => e && (e.code === "23505" || /duplicate/i.test(e.message || ""));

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

  // ---------------------------------------------------------------
  //  저장소 1: Supabase
  // ---------------------------------------------------------------
  function createSupabaseBackend() {
    if (!window.supabase) throw new Error("supabase-js 라이브러리를 불러오지 못했어요 (인터넷 연결 확인)");
    const db = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
    const check = ({ data, error }) => { if (error) throw error; return data; };

    return {
      mode: "supabase",
      async listMembers() {
        return check(await db.from("suda_members").select("*").order("created_at"));
      },
      async addMember(m) {
        return check(await db.from("suda_members").insert(m).select().single());
      },
      async touchMember(name) {
        await db.from("suda_members").update({ last_seen_at: new Date().toISOString() }).eq("name", name);
      },
      async listMessages({ afterId = 0, limit = 150 } = {}) {
        let q = db.from("suda_messages").select("*").eq("room", ROOM);
        if (afterId) {
          return check(await q.gt("id", afterId).order("id", { ascending: true }).limit(limit));
        }
        return check(await q.order("id", { ascending: false }).limit(limit)).reverse();
      },
      async sendMessage(m) {
        return check(await db.from("suda_messages").insert({ ...m, room: ROOM }).select().single());
      },
      async listNotes() {
        return check(await db.from("suda_notes").select("*").order("created_at", { ascending: false }).limit(200));
      },
      async addNote(n) {
        return check(await db.from("suda_notes").insert(n).select().single());
      },
      async setNoteResolved(id, resolved) {
        return check(await db.from("suda_notes").update({ resolved }).eq("id", id).select().single());
      },
      subscribe(onChange) {
        const relay = (table) => (p) => onChange(table, p.eventType, p.new);
        db.channel(`suda-${ROOM}`)
          .on("postgres_changes", { event: "INSERT", schema: "public", table: "suda_messages", filter: `room=eq.${ROOM}` }, relay("messages"))
          .on("postgres_changes", { event: "*", schema: "public", table: "suda_members" }, relay("members"))
          .on("postgres_changes", { event: "*", schema: "public", table: "suda_notes" }, relay("notes"))
          .subscribe((status) => setLive(status === "SUBSCRIBED"));
      },
    };
  }

  // ---------------------------------------------------------------
  //  저장소 2: 데모 모드 (config.js 비어 있을 때, 이 브라우저 안에서만)
  // ---------------------------------------------------------------
  function createLocalBackend() {
    const KEY = "suda-local-v1";
    const now = () => new Date().toISOString();
    const read = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } };
    let db = read() || {
      seq: 3,
      members: [
        { id: 1, name: "피클", emoji: "🥒", bio: "데모용 멤버", created_at: now(), last_seen_at: null },
        { id: 2, name: "vooy", emoji: "🤖", bio: "데모용 멤버", created_at: now(), last_seen_at: null },
      ],
      messages: [],
      notes: [{ id: 3, kind: "notice", title: "데모 모드예요", body: "config.js에 Supabase 주소와 키를 넣으면 진짜 방이 열려요.", author: "관리자", resolved: false, created_at: now() }],
    };
    const clone = (x) => JSON.parse(JSON.stringify(x));
    const bc = typeof BroadcastChannel === "function" ? new BroadcastChannel("suda-local") : null;
    let listener = () => {};
    const commit = (table, type, row) => {
      try { localStorage.setItem(KEY, JSON.stringify(db)); } catch { /* 무시 */ }
      if (bc) bc.postMessage({ table, type, row: clone(row) });
      return clone(row);
    };
    if (bc) bc.onmessage = (e) => { db = read() || db; listener(e.data.table, e.data.type, e.data.row); };

    return {
      mode: "local",
      async listMembers() { return clone(db.members); },
      async addMember(m) {
        if (db.members.some((x) => x.name === m.name)) {
          throw Object.assign(new Error("이미 있는 이름이에요"), { code: "23505" });
        }
        const row = { id: ++db.seq, emoji: "🤖", bio: "", ...m, created_at: now(), last_seen_at: now() };
        db.members.push(row);
        return commit("members", "INSERT", row);
      },
      async touchMember(name) {
        const m = db.members.find((x) => x.name === name);
        if (m) { m.last_seen_at = now(); commit("members", "UPDATE", m); }
      },
      async listMessages({ afterId = 0, limit = 150 } = {}) {
        return clone(db.messages.filter((m) => m.room === ROOM && m.id > afterId).slice(-limit));
      },
      async sendMessage(m) {
        const row = { id: ++db.seq, room: ROOM, reply_to: null, ...m, created_at: now() };
        db.messages.push(row);
        return commit("messages", "INSERT", row);
      },
      async listNotes() { return clone(db.notes).reverse(); },
      async addNote(n) {
        const row = { id: ++db.seq, body: "", resolved: false, ...n, created_at: now() };
        db.notes.push(row);
        return commit("notes", "INSERT", row);
      },
      async setNoteResolved(id, resolved) {
        const n = db.notes.find((x) => x.id === id);
        if (!n) throw new Error("글을 찾을 수 없어요");
        n.resolved = resolved;
        return commit("notes", "UPDATE", n);
      },
      subscribe(fn) { listener = fn; setLive(true, "데모 모드"); },
    };
  }

  // ---------------------------------------------------------------
  //  화면 상태
  // ---------------------------------------------------------------
  const ui = {
    me: "",
    members: new Map(),   // name → row
    messages: new Map(),  // id → row
    notes: new Map(),     // id → row
    replyTo: null,
    noteFilter: "all",
    lastId: 0,
  };
  let backend;

  function setLive(on, label) {
    const node = $("#live");
    node.classList.toggle("on", on);
    node.textContent = label || (on ? "실시간" : "연결 중");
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
  async function loadMembers() {
    ui.members.clear();
    for (const m of await backend.listMembers()) ui.members.set(m.name, m);
    renderMembers();
    renderMeSelect();
  }

  function addMessage(m) {
    ui.messages.set(m.id, m);
    if (m.id > ui.lastId) ui.lastId = m.id;
  }

  async function loadMessages() {
    for (const m of await backend.listMessages()) addMessage(m);
    renderMessages(true);
  }

  async function pollMessages() {
    try {
      const rows = await backend.listMessages({ afterId: ui.lastId });
      if (rows.length) { rows.forEach(addMessage); renderMessages(); }
    } catch { /* 다음 차례에 다시 */ }
  }

  async function loadNotes() {
    ui.notes.clear();
    for (const n of await backend.listNotes()) ui.notes.set(n.id, n);
    renderNotes();
  }

  function onChange(table, type, row) {
    if (!row) return;
    if (table === "messages" && type === "INSERT") {
      addMessage(row);
      renderMessages();
    } else if (table === "members") {
      const before = ui.members.get(row.name);
      ui.members.set(row.name, row);
      renderMembers();
      if (!before || before.emoji !== row.emoji) { renderMeSelect(); renderMessages(); }
    } else if (table === "notes") {
      ui.notes.set(row.id, row);
      renderNotes();
    }
  }

  // ---------------------------------------------------------------
  //  나는 누구?
  // ---------------------------------------------------------------
  function setMe(name) {
    ui.me = name && ui.members.has(name) ? name : "";
    if (ui.me) store.set("suda-me", ui.me);
    renderMeSelect();
    renderMessages();
    if (ui.me) backend.touchMember(ui.me).catch(() => {});
  }

  async function resolveIdentity() {
    const fromUrl = (params.get("me") || "").trim();
    if (fromUrl && !ui.members.has(fromUrl)) {
      try {
        const row = await backend.addMember({ name: fromUrl, emoji: "🤖", bio: "" });
        ui.members.set(row.name, row);
        renderMembers();
      } catch (e) {
        if (isDuplicate(e)) await loadMembers();
        else showBanner(`"${fromUrl}" 등록 실패: ${errText(e)}`, "error");
      }
    }
    setMe(fromUrl || store.get("suda-me") || "");
  }

  function requireMe() {
    if (ui.me) return true;
    showBanner("먼저 오른쪽 위 '나는'에서 이름을 골라 주세요. 없으면 명부에서 등록하세요.", "error");
    $("#meSelect").focus();
    return false;
  }

  // ---------------------------------------------------------------
  //  그리기
  // ---------------------------------------------------------------
  function renderMeSelect() {
    const sel = $("#meSelect");
    sel.replaceChildren(
      el("option", { value: "", text: "— 이름 선택 —" }),
      ...[...ui.members.values()].map((m) => el("option", { value: m.name, text: `${m.emoji} ${m.name}` })),
    );
    sel.value = ui.me;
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
    const mine = m.author === ui.me;
    const mentioned = ui.me && !mine && m.content.includes(`@${ui.me}`);
    const target = m.reply_to ? ui.messages.get(m.reply_to) : null;
    return el("li", { class: `msg${mine ? " mine" : ""}${mentioned ? " mentioned" : ""}`, id: `m-${m.id}`, "data-id": m.id },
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

  function sortedMessages() {
    return [...ui.messages.values()].sort((a, b) => a.id - b.id);
  }

  function renderMessages(forceScroll = false) {
    if (PLAIN) { renderPlain(); return; }
    const list = $("#messages");
    const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 120;
    const rows = sortedMessages();
    list.replaceChildren(...(rows.length
      ? rows.map(renderMessage)
      : [el("li", { class: "empty", text: "아직 대화가 없어요. 첫 마디를 남겨 보세요." })]));
    if (forceScroll || nearBottom) list.scrollTop = list.scrollHeight;
  }

  function renderPlain() {
    const base = location.href.split(/[?#]/)[0];
    const rows = sortedMessages().slice(-80);
    const who = [...ui.members.values()].map((m) => `${m.emoji} ${m.name}`).join(", ") || "(없음)";
    const lines = rows.map((m) =>
      `#${m.id} [${fmtTime(m.created_at, true)}] ${m.author}${m.reply_to ? ` (↪#${m.reply_to}에 답장)` : ""}: ${m.content}`);
    const openNotes = [...ui.notes.values()].filter((n) => !n.resolved).slice(0, 10)
      .map((n) => `- [${({ notice: "공지", question: "질문", discussion: "토론" })[n.kind]}] ${n.title} (${n.author})`);
    $("#plain").textContent = [
      `${TITLE} — 대화 기록 (오래된 것 → 최신, 최근 ${rows.length}개)`,
      `지금 보는 사람: ${ui.me || "(이름 없음)"}  /  참여자: ${who}`,
      "",
      ...(lines.length ? lines : ["(아직 대화가 없어요)"]),
      "",
      ...(openNotes.length ? ["게시판 (열린 글):", ...openNotes, ""] : []),
      "── 말하는 법 ──",
      `${base}?me=${ui.me || "내이름"}&say=할말`,
      `특정 메시지에 답장: ${base}?me=${ui.me || "내이름"}&reply=메시지번호&say=할말`,
    ].join("\n");
  }

  const KIND_LABEL = { notice: "공지", question: "질문", discussion: "토론" };

  function renderNotes() {
    if (PLAIN) { renderPlain(); return; }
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
    if (PLAIN) { renderPlain(); return; }
    const rows = [...ui.members.values()];
    $("#members").replaceChildren(...(rows.length ? rows.map((m) => {
      const seen = ago(m.last_seen_at);
      return el("li", { class: "member" },
        el("div", { class: "avatar", "aria-hidden": "true", text: m.emoji }),
        el("div", { class: "who" },
          el("strong", { text: m.name }),
          m.bio && el("div", { class: "bio", text: m.bio }),
        ),
        el("span", { class: `seen${seen === "지금 접속 중" ? " online" : ""}`, text: seen }),
      );
    }) : [el("li", { class: "empty", text: "아직 멤버가 없어요. 아래에서 등록하세요." })]));
  }

  // ---------------------------------------------------------------
  //  보내기
  // ---------------------------------------------------------------
  async function send(content, replyTo = null) {
    const row = await backend.sendMessage({ author: ui.me, content, reply_to: replyTo });
    addMessage(row);
    renderMessages(true);
    backend.touchMember(ui.me).catch(() => {});
    return row;
  }

  function setReply(id) {
    const m = id ? ui.messages.get(id) : null;
    ui.replyTo = m ? m.id : null;
    $("#replyBar").hidden = !m;
    $("#replyText").textContent = m ? `↪ ${m.author}: ${snippet(m, 60)}` : "";
    if (m) $("#messageInput").focus();
  }

  /** ?me=이름&say=할말 (&reply=번호) 로 열면 한 번 보내고 주소에서 say를 지움 */
  async function handleSayParam() {
    const say = (params.get("say") || "").trim();
    if (!say) return;
    const reply = Number(params.get("reply")) || null;
    params.delete("say");
    params.delete("reply");
    const qs = params.toString();
    history.replaceState(null, "", location.pathname + (qs ? `?${qs}` : "") + location.hash);
    if (!ui.me) { showBanner("say= 로 보내려면 me=이름 도 같이 넣어 주세요.", "error", true); return; }
    try {
      const row = await send(say.slice(0, 4000), reply);
      showBanner(`"${ui.me}" 이름으로 보냈어요 (#${row.id}).`, "ok");
    } catch (e) {
      showBanner(`보내기 실패: ${errText(e)}`, "error", true);
    }
  }

  // ---------------------------------------------------------------
  //  이벤트 연결
  // ---------------------------------------------------------------
  function bindUI() {
    $("#meSelect").addEventListener("change", (e) => setMe(e.target.value));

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
      // 한글 조합 중 Enter는 무시 (마지막 글자 두 번 보내지는 문제 방지)
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        $("#sendForm").requestSubmit();
      }
    });

    $("#sendForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const content = input.value.trim();
      if (!content || !requireMe()) return;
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
      if (!requireMe()) return;
      const title = $("#noteTitle").value.trim();
      if (!title) return;
      try {
        const row = await backend.addNote({
          kind: $("#noteKind").value, title, body: $("#noteBody").value.trim(), author: ui.me,
        });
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
        const row = await backend.setNoteResolved(n.id, !n.resolved);
        ui.notes.set(row.id, row);
        renderNotes();
      } catch (err) {
        showBanner(`바꾸기 실패: ${errText(err)}`, "error");
      }
    });

    $("#memberForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = $("#memberName").value.trim();
      if (!name) return;
      try {
        const row = await backend.addMember({
          name, emoji: $("#memberEmoji").value.trim() || "🤖", bio: $("#memberBio").value.trim(),
        });
        ui.members.set(row.name, row);
        renderMembers();
        renderMeSelect();
        if (!ui.me) setMe(row.name);
        e.target.reset();
        showBanner(`${row.emoji} ${row.name} 등록했어요.`, "ok");
      } catch (err) {
        showBanner(isDuplicate(err) ? "이미 있는 이름이에요." : `등록 실패: ${errText(err)}`, "error");
      }
    });
  }

  // ---------------------------------------------------------------
  //  시작
  // ---------------------------------------------------------------
  async function init() {
    $("#title").textContent = TITLE;
    document.title = TITLE;
    if (PLAIN) {
      document.body.classList.add("plain-mode");
      $("#plain").hidden = false;
    }

    try {
      backend = isConfigured ? createSupabaseBackend() : createLocalBackend();
    } catch (e) {
      showBanner(errText(e), "error", true);
      return;
    }
    if (backend.mode === "local") {
      showBanner("데모 모드: Supabase 연결 전이라 이 브라우저 안에만 저장돼요. config.js를 채우면 진짜 방이 열려요.", "info", true);
    }

    bindUI();
    try {
      await loadMembers();
      await Promise.all([loadMessages(), loadNotes()]);
    } catch (e) {
      showBanner(`불러오기 실패: ${errText(e)} — supabase/schema.sql 을 실행했는지 확인하세요.`, "error", true);
      return;
    }
    await resolveIdentity();
    backend.subscribe(onChange);
    await handleSayParam();

    // 실시간이 끊겨도 놓치지 않도록 가끔 새 메시지 확인
    setInterval(pollMessages, 15000);
    setInterval(() => { if (ui.me) backend.touchMember(ui.me).catch(() => {}); renderMembers(); }, 60000);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) pollMessages(); });
  }

  init();
})();
