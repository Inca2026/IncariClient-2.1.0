(() => {
  const WS_URL = "wss://backend.incariclient.org/v1/ws";
  const PROTOCOL_VERSION = 1;
  const CLIENT_BUILD = "incari/0.1.6";
  const STORAGE_KEY = "incari_chat_session_v1";

  const COPY_SVG = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>`;
  const CHECK_SVG = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#38d9a9" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`;

  const state = {
    ws: null,
    greeted: false,
    signedIn: false,
    guestMode: false,
    username: "Guest",
    nextId: 1,
    pending: new Map(),
    session: JSON.parse(localStorage.getItem(STORAGE_KEY) || "null"),
    friends: new Map(),
    requests: new Map(),
    conversations: new Map(),
    selectedFid: null
  };

  function sendReq(type, payload = {}) {
    return new Promise((resolve, reject) => {
      if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return reject(new Error("Offline"));
      if (type !== "hello" && !state.greeted) return reject(new Error("Connecting..."));
      const id = state.nextId++;
      const timer = setTimeout(() => { state.pending.delete(id); reject(new Error("Timeout")); }, 15000);
      state.pending.set(id, { resolve, reject, timer });
      state.ws.send(JSON.stringify({ t: type, id, ...payload }));
    });
  }

  window.syncPlaylistsToCloud = async (playlistsObj) => {
    if (!state.signedIn || !state.ws || state.ws.readyState !== WebSocket.OPEN) return;
    const cloudSafe = {};
    for (const [plName, tracks] of Object.entries(playlistsObj)) {
      cloudSafe[plName] = tracks.filter((t) => t.type !== "local");
    }
    try {
      await sendReq("profile", { playlists: cloudSafe });
    } catch {}
  };

  function connect() {
    if (state.ws && state.ws.readyState <= 1) return;
    const ws = new WebSocket(WS_URL);
    state.ws = ws;
    state.greeted = false;
    state.nextId = 1;

    ws.onopen = async () => {
      try {
        await sendReq("hello", { v: PROTOCOL_VERSION, client: CLIENT_BUILD });
        state.greeted = true;
        updateConnBadge(true);
        if (state.session?.token) {
          const res = await sendReq("resume", { token: state.session.token });
          if (res.account?.profile?.playlists && window.mergeCloudPlaylists) {
            window.mergeCloudPlaylists(res.account.profile.playlists);
          }
          onSignedIn(res.account?.username || state.session.username);
        }
      } catch { ws.close(); }
    };

    ws.onmessage = (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      if (typeof msg.id === "number" && state.pending.has(msg.id)) {
        const entry = state.pending.get(msg.id);
        state.pending.delete(msg.id);
        clearTimeout(entry.timer);
        msg.t === "ok" ? entry.resolve(msg) : entry.reject(new Error(msg.code || "error"));
        return;
      }
      handleEvent(msg);
    };

    ws.onclose = () => {
      updateConnBadge(false);
      setTimeout(connect, 2500);
    };
  }
  function updateConnBadge(ok) {
    const el = document.getElementById("incari-net-status");
    if (el) el.textContent = ok ? "Connected to Incari" : "Reconnecting...";
    const loginDot = document.getElementById("login-conn-status");
    if (loginDot) loginDot.textContent = ok ? "Incari Servers Online" : "Connecting to Incari...";
  }

  function onSignedIn(username) {
    state.signedIn = true;
    state.guestMode = false;
    state.username = username;
    document.getElementById("auth-overlay")?.classList.add("hidden");
    document.getElementById("signed-in-user").textContent = username;
    document.getElementById("account-role-label").textContent = "Incari Account (Playlists Synced)";
    document.getElementById("settings-account-label").textContent = `Signed in as ${username}`;
    document.getElementById("settings-auth-btn").textContent = "Sign Out of Incari";
    loadFriends();
  }

  function enterGuestMode() {
    state.signedIn = false;
    state.guestMode = true;
    state.username = "Guest";
    document.getElementById("auth-overlay")?.classList.add("hidden");
    document.getElementById("signed-in-user").textContent = "Guest";
    document.getElementById("account-role-label").textContent = "Guest Mode";
    document.getElementById("settings-account-label").textContent = "Currently in Guest Mode";
    document.getElementById("settings-auth-btn").textContent = "Sign In to Incari";
    renderSocialDashboard();
  }

  async function loadFriends() {
    const res = await sendReq("friends");
    state.friends.clear();
    state.requests.clear();
    (res.friends || []).forEach((f) => {
      state.friends.set(f.fid, {
        fid: f.fid,
        username: f.username,
        displayName: f.displayName || f.profile?.displayName || f.username,
        online: Boolean(f.online),
        server: f.server || null,
        score: (f.online ? 100 : 10) + (f.server ? 50 : 0)
      });
      if (!state.conversations.has(f.fid)) {
        state.conversations.set(f.fid, { messages: [], unread: f.unread || 0, loaded: false });
      }
    });
    (res.requests || []).forEach((r) => state.requests.set(r.rid, r));
    renderSocialDashboard();
  }

  function handleEvent(msg) {
    if (msg.t === "friend" && msg.friend) {
      const f = msg.friend;
      state.friends.set(f.fid, {
        fid: f.fid,
        username: f.username,
        displayName: f.displayName || f.profile?.displayName || f.username,
        online: Boolean(f.online),
        server: f.server || null,
        score: (f.online ? 100 : 10) + (f.server ? 50 : 0)
      });
      renderSocialDashboard();
    } else if (msg.t === "request" && msg.rid) {
      state.requests.set(msg.rid, msg);
      if (window.notifyUser) window.notifyUser(`Friend request from ${msg.label || "Player"}`, "social");
      renderSocialDashboard();
    } else if (msg.t === "requestgone" && msg.rid) {
      state.requests.delete(msg.rid);
      renderSocialDashboard();
    } else if (msg.t === "message" && msg.fid) {
      const conv = state.conversations.get(msg.fid) || { messages: [], unread: 0, loaded: true };
      conv.messages.push({ mine: false, text: msg.text, at: msg.at || Date.now() });
      const sender = state.friends.get(msg.fid)?.displayName || "Friend";
      if (state.selectedFid !== msg.fid) {
        conv.unread += 1;
        if (window.notifyUser) window.notifyUser(`${sender}: ${msg.text}`, "message");
      } else {
        sendReq("read", { fid: msg.fid, mid: msg.mid }).catch(() => {});
        if (window.playLauncherSfx) window.playLauncherSfx("pop");
      }
      state.conversations.set(msg.fid, conv);
      renderSocialDashboard();
      if (state.selectedFid === msg.fid) renderChatMessages();
    } else if (msg.t === "signedout") {
      signOutLocal();
    }
  }
  function signOutLocal() {
    state.signedIn = false;
    state.session = null;
    localStorage.removeItem(STORAGE_KEY);
    document.getElementById("auth-overlay")?.classList.remove("hidden");
    renderSocialDashboard();
  }

  window.copyServerIP = async (ip, btn) => {
    await navigator.clipboard.writeText(ip);
    if (window.playLauncherSfx) window.playLauncherSfx("click");
    btn.innerHTML = CHECK_SVG + (btn.dataset.label ? ` ${btn.dataset.label}` : "");
    if (window.notifyUser) window.notifyUser(`Copied server IP: ${ip}`, "info");
    setTimeout(() => {
      btn.innerHTML = COPY_SVG + (btn.dataset.label ? ` ${btn.dataset.label}` : "");
    }, 1600);
  };

  window.openFriendChat = async (fid) => {
    if (window.playLauncherSfx) window.playLauncherSfx("click");
    state.selectedFid = fid;
    const conv = state.conversations.get(fid) || { messages: [], unread: 0, loaded: false };
    conv.unread = 0;
    state.conversations.set(fid, conv);
    renderSocialDashboard();

    const f = state.friends.get(fid);
    const label = f ? f.displayName : "Direct Message";
    const peerEl = document.getElementById("dm-peer-label");
    if (peerEl) peerEl.textContent = label;

    if (!conv.loaded) {
      const res = await sendReq("history", { fid });
      conv.messages = (res.messages || []).sort((a, b) => a.at - b.at).map((m) => ({
        mine: m.from === "me", text: m.text, at: m.at
      }));
      conv.loaded = true;
    }
    renderChatMessages();
  };

  window.respondFriendReq = async (rid, action) => {
    if (window.playLauncherSfx) window.playLauncherSfx("click");
    const res = await sendReq(action, { rid });
    state.requests.delete(rid);
    if (action === "accept" && res.friend) {
      const f = res.friend;
      state.friends.set(f.fid, {
        fid: f.fid, username: f.username,
        displayName: f.displayName || f.username,
        online: Boolean(f.online), server: f.server || null,
        score: (f.online ? 100 : 10) + (f.server ? 50 : 0)
      });
    }
    renderSocialDashboard();
  };

  function escapeText(str) {
    return String(str).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  function renderLeaderboard() {
    const lbList = document.getElementById("leaderboard-list");
    if (!lbList) return;

    const entries = [
      { name: state.username, online: true, server: "In Launcher", score: 120, isMe: true },
      ...Array.from(state.friends.values()).map((f) => ({
        name: f.displayName,
        online: f.online,
        server: f.server || (f.online ? "Online" : "Offline"),
        score: f.score || 10,
        isMe: false
      }))
    ].sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));

    lbList.innerHTML = entries.map((p, idx) => {
      const rankBadge = idx === 0 ? "#1" : idx === 1 ? "#2" : idx === 2 ? "#3" : `#${idx + 1}`;
      const rankColor = idx === 0 ? "var(--accent)" : idx === 1 ? "#60a5fa" : idx === 2 ? "#fbbf24" : "var(--muted)";
      return `
        <div class="lb-row" style="${p.isMe ? "border-color:rgba(56,217,169,0.35);background:rgba(56,217,169,0.06);" : ""}">
          <div style="display:flex;align-items:center;gap:10px;min-width:0;">
            <span style="font-weight:800;font-size:12px;color:${rankColor};width:24px;">${rankBadge}</span>
            <div style="min-width:0;">
              <div style="font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                <span class="dot" style="background:${p.online ? "var(--accent)" : "#5c6675"};"></span>${escapeText(p.name)} ${p.isMe ? "(You)" : ""}
              </div>
              <div style="font-size:11px;color:var(--muted);margin-left:14px;">${escapeText(p.server)}</div>
            </div>
          </div>
          <span style="font-size:11px;font-weight:700;color:var(--muted);">${p.score} pts</span>
        </div>
      `;
    }).join("");
  }
  function renderSocialDashboard() {
    renderLeaderboard();

    const onlineFriends = Array.from(state.friends.values()).filter((f) => f.online);
    const offlineFriends = Array.from(state.friends.values()).filter((f) => !f.online);
    const allSorted = [...onlineFriends, ...offlineFriends];

    const dashFriends = document.getElementById("dash-friends-list");
    if (!dashFriends) return;

    if (!state.signedIn) {
      dashFriends.innerHTML = `
        <div class="info-card" style="text-align:center;padding:24px;">
          <p style="margin-bottom:12px;">Sign in to your Incari account to view friends, copy server IPs, and message players.</p>
          <button class="btn-primary" onclick="document.getElementById('auth-overlay').classList.remove('hidden')">Sign In Now</button>
        </div>
      `;
      return;
    }

    const reqHtml = Array.from(state.requests.values()).map((r) => `
      <div class="info-card" style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;padding:10px 14px;">
        <span><strong>${escapeText(r.label || "Player")}</strong> (${r.incoming ? "Incoming Request" : "Pending"})</span>
        <div>
          ${r.incoming ? `<button class="btn-small" style="margin:0;" onclick="window.respondFriendReq('${r.rid}','accept')">Accept</button>` : ""}
          <button class="btn-small" style="margin:0;" onclick="window.respondFriendReq('${r.rid}','decline')">Decline</button>
        </div>
      </div>
    `).join("");

    const friendsHtml = allSorted.map((f) => {
      const conv = state.conversations.get(f.fid) || { unread: 0 };
      return `
        <div class="info-card" style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;padding:12px 14px;">
          <div>
            <div style="font-weight:700;font-size:14px;">
              <span class="dot" style="background:${f.online ? "#38d9a9" : "#5c6675"};"></span>${escapeText(f.displayName)}
              ${conv.unread > 0 ? `<span class="brand-badge" style="margin-left:6px;">${conv.unread} new</span>` : ""}
            </div>
            <div style="font-size:12px;color:var(--muted);margin-top:4px;">
              ${f.online ? (f.server ? `Playing on: <code style="color:var(--accent);">${escapeText(f.server)}</code>` : "Online in Launcher") : "Offline"}
            </div>
          </div>
          <div style="display:flex;gap:6px;align-items:center;">
            ${f.online && f.server ? `<button class="btn-small" data-label="Copy IP" style="margin:0;display:inline-flex;align-items:center;gap:5px;" onclick="window.copyServerIP('${f.server.replace(/'/g, "\\'")}', this)">${COPY_SVG} Copy IP</button>` : ""}
            <button class="btn-small" style="margin:0;" onclick="window.openFriendChat('${f.fid}')">Chat</button>
          </div>
        </div>
      `;
    }).join("");

    dashFriends.innerHTML = reqHtml + (friendsHtml || `<p style="color:var(--muted);font-size:13px;">No friends added yet.</p>`);
  }

  function renderChatMessages() {
    const conv = state.conversations.get(state.selectedFid) || { messages: [] };
    const box = document.getElementById("dm-chat-log");
    if (!box) return;
    box.innerHTML = conv.messages.map((m) => `
      <div class="chat-msg" style="align-self:${m.mine ? "flex-end" : "flex-start"};background:${m.mine ? "rgba(56, 217, 169, 0.14)" : "rgba(255,255,255,0.04)"};border:1px solid ${m.mine ? "rgba(56, 217, 169, 0.3)" : "var(--border)"};max-width:82%;">
        <div>${escapeText(m.text)}</div>
      </div>
    `).join("");
    box.scrollTop = box.scrollHeight;
  }

  window.addEventListener("DOMContentLoaded", () => {
    connect();
    renderLeaderboard();

    document.getElementById("incari-login-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (window.playLauncherSfx) window.playLauncherSfx("click");
      const u = document.getElementById("login-user").value.trim();
      const p = document.getElementById("login-pass").value;
      const errEl = document.getElementById("login-err");
      errEl.textContent = "";
      try {
        const res = await sendReq("signin", { username: u, password: p });
        const canonical = res.account?.username || u;
        state.session = { username: canonical, token: res.token };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state.session));
        if (res.account?.profile?.playlists && window.mergeCloudPlaylists) {
          window.mergeCloudPlaylists(res.account.profile.playlists);
        }
        onSignedIn(canonical);
        if (window.notifyUser) window.notifyUser(`Signed in as ${canonical}`, "info");
      } catch (err) {
        errEl.textContent = `Sign-in failed: ${err.message}`;
      }
    });

    document.getElementById("skip-signin-btn")?.addEventListener("click", () => {
      if (window.playLauncherSfx) window.playLauncherSfx("click");
      enterGuestMode();
    });

    document.getElementById("settings-auth-btn")?.addEventListener("click", async () => {
      if (window.playLauncherSfx) window.playLauncherSfx("click");
      if (state.signedIn) {
        try { await sendReq("signout", { everywhere: false }); } catch {}
        signOutLocal();
      } else {
        document.getElementById("auth-overlay")?.classList.remove("hidden");
      }
    });

    document.getElementById("dash-add-friend-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const input = document.getElementById("dash-add-friend-input");
      const name = input.value.trim();
      if (!name) return;
      try {
        await sendReq("befriend", { username: name });
        input.value = "";
        loadFriends();
        if (window.notifyUser) window.notifyUser(`Friend request sent to ${name}`, "social");
      } catch (err) { alert(`Could not add friend: ${err.message}`); }
    });

    document.getElementById("dm-chat-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const input = document.getElementById("dm-chat-input");
      const text = input.value.trim();
      if (!text || !state.selectedFid) return;
      input.value = "";
      if (window.playLauncherSfx) window.playLauncherSfx("send");
      const conv = state.conversations.get(state.selectedFid);
      conv.messages.push({ mine: true, text, at: Date.now() });
      renderChatMessages();
      await sendReq("send", { fid: state.selectedFid, text });
    });
  });
})();
