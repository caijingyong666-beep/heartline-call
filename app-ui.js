/* =========================================================
   心跳线 · 流程与界面模块
   发起 / 回答 / 加入 / 事件绑定 / 自检
   ========================================================= */

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (e) {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch (e2) {
      return false;
    }
  }
}

function getPsk() {
  const v = $("#psk").value.trim();
  if (v.length < 4) {
    toast("口令至少 4 个字，两个人用同一个");
    return null;
  }
  try { localStorage.setItem("heartline.psk", v); } catch (e) {}
  return v;
}

/* ---------------- 发起方 ---------------- */

async function hostStart() {
  const psk = getPsk();
  if (!psk) return;
  primeAudio();

  state.session = nextSession();
  const sess = state.session;
  state.role = "host";
  state.psk = psk;

  try {
    state.kp = await genKeyPair();
    const pub = await exportPub(state.kp);

    const pc = createPC(sess);
    state.pc = pc;
    const dc = pc.createDataChannel("hl", { ordered: false, maxRetransmits: 0 });
    bindDC(dc, sess);

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitIce(pc, 2800);
    if (sess !== state.session) return;

    const code = encodePack({ v: 1, k: "o", sdp: pc.localDescription.sdp, pub: b64u.enc(pub) });
    state.outCode = code;

    const link = location.origin + location.pathname + location.search + "#" + code;
    $("#link-out").value = link;
    $("#code-out").value = code;
    showScreen("s-signal");
    $("#sig-title").textContent = "把邀请发给对方";
    $("#sig-desc").textContent = "对方打开后，会生成一段回信，你把它粘到下面的框里";
    $("#answer-wrap").classList.remove("hide");
    $("#reply-wrap").classList.add("hide");
    $("#waiting").classList.remove("hide");
  } catch (e) {
    console.error(e);
    toast("创建失败：" + (e.message || "浏览器不支持"), 4000);
    teardown(true);
  }
}

async function hostAcceptAnswer() {
  const raw = $("#answer-in").value.trim();
  if (!raw) { toast("先粘贴对方发回来的那段内容"); return; }
  const sess = state.session;
  let pack;
  try {
    pack = decodePack(raw);
  } catch (e) {
    toast(e.message, 3400);
    return;
  }
  if (pack.k !== "a") { toast("这像是邀请，不是回信"); return; }

  try {
    state.peerPub = b64u.dec(pack.pub);
    await state.pc.setRemoteDescription({ type: "answer", sdp: pack.sdp });
    $("#waiting").classList.add("hide");
    $("#answer-wrap").classList.add("hide");
    $("#sig-desc").textContent = "正在建立点对点连接…";
  } catch (e) {
    console.error(e);
    toast("回信无法识别，请让对方重新生成一次", 4000);
  }
}

/* ---------------- 加入方 ---------------- */

async function guestJoin(raw) {
  const psk = getPsk();
  if (!psk) return;
  primeAudio();

  let pack;
  try {
    pack = decodePack(raw);
  } catch (e) {
    toast(e.message, 3400);
    return;
  }
  if (pack.k !== "o") { toast("这不是一段邀请内容"); return; }

  state.session = nextSession();
  const sess = state.session;
  state.role = "guest";
  state.psk = psk;

  try {
    state.kp = await genKeyPair();
    const pub = await exportPub(state.kp);

    const pc = createPC(sess);
    state.pc = pc;
    pc.ondatachannel = (ev) => {
      if (sess !== state.session) return;
      bindDC(ev.channel, sess);
    };

    await pc.setRemoteDescription({ type: "offer", sdp: pack.sdp });
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await waitIce(pc, 2800);
    if (sess !== state.session) return;

    state.peerPub = b64u.dec(pack.pub);
    const code = encodePack({ v: 1, k: "a", sdp: pc.localDescription.sdp, pub: b64u.enc(pub) });
    state.outCode = code;

    $("#reply-out").value = code;
    showScreen("s-signal");
    $("#sig-title").textContent = "把回信发回去";
    $("#sig-desc").textContent = "把下面这段完整发给对方，等它自己接通";
    $("#answer-wrap").classList.add("hide");
    $("#reply-wrap").classList.remove("hide");
    $("#waiting").classList.remove("hide");
  } catch (e) {
    console.error(e);
    toast("连接准备失败：" + (e.message || "请重试"), 4000);
    teardown(true);
  }
}

/* ---------------- 事件 ---------------- */

function bindEvents() {
  $("#btn-host").addEventListener("click", hostStart);
  $("#btn-join").addEventListener("click", () => {
    const raw = $("#invite-in").value.trim();
    if (!raw) { toast("先把对方发给你的内容粘进来"); return; }
    guestJoin(raw);
  });
  $("#btn-accept").addEventListener("click", hostAcceptAnswer);

  $("#btn-copy-link").addEventListener("click", async () => {
    const code = $("#code-out").value;
    const text = $("#link-out").value || code;
    if (navigator.share && window.isSecureContext) {
      try {
        await navigator.share({ title: "心跳线", text: "点开就是我们的加密通话", url: text });
        return;
      } catch (e) {}
    }
    const ok = await copyText(text);
    toast(ok ? "邀请已复制，发给她吧" : "复制失败，请长按选择复制", 3000);
  });

  $("#btn-copy-reply").addEventListener("click", async () => {
    const ok = await copyText($("#reply-out").value);
    toast(ok ? "回信已复制，发回给对方" : "复制失败，请长按选择复制", 3000);
  });

  $("#btn-copy-code").addEventListener("click", async () => {
    const ok = await copyText($("#code-out").value);
    toast(ok ? "已复制" : "复制失败，请长按选择复制");
  });

  $("#btn-hangup").addEventListener("click", () => {
    sendCtrl({ t: "bye" });
    setTimeout(() => teardown(true), 180);
  });

  $("#btn-mute").addEventListener("click", () => {
    state.muted = !state.muted;
    if (state.capNode) state.capNode.port.postMessage({ mute: state.muted });
    $("#btn-mute").classList.toggle("off", state.muted);
    toast(state.muted ? "已静音" : "已开启麦克风", 1500);
  });

  $("#btn-back").addEventListener("click", () => {
    sendCtrl({ t: "bye" });
    setTimeout(() => teardown(true), 120);
  });

  $("#btn-cancel").addEventListener("click", () => teardown(true));

  $("#btn-adv").addEventListener("click", () => {
    const p = $("#adv-panel");
    p.classList.toggle("open");
    $("#btn-adv").setAttribute("aria-expanded", p.classList.contains("open") ? "true" : "false");
  });

  $("#psk").addEventListener("keydown", (e) => {
    if (e.key === "Enter") hostStart();
  });

  $("#invite-in").addEventListener("input", () => {
    const v = $("#invite-in").value;
    if (v.indexOf("HL1") >= 0) {
      $("#join-hint").textContent = "已识别邀请，点下面的按钮就行";
    }
  });
}

/* ---------------- 自检 ---------------- */

function installDiagnostics() {
  window.__hl = () => ({
    role: state.role,
    connected: !!(state.pc && state.pc.connectionState === "connected"),
    channel: state.dc ? state.dc.readyState : "none",
    keysReady: !!(state.sendKey && state.recvKey),
    sentFrames: state.seq,
    recvFrames: state.lastRecvSeq + 1,
    decryptFails: state.decryptFails,
    mic: !!state.micStream,
    audioState: state.audioCtx ? state.audioCtx.state : "none",
    sampleRate: state.audioCtx ? state.audioCtx.sampleRate : 0,
    route: $("#route-badge").textContent,
    sas: $("#sas").textContent,
    muted: state.muted,
  });

  if (new URLSearchParams(location.search).get("debug") === "1") {
    setInterval(() => {
      const d = window.__hl();
      document.documentElement.dataset.hl = JSON.stringify({
        sent: d.sentFrames,
        recv: d.recvFrames,
        fails: d.decryptFails,
        mic: d.mic,
        ctx: d.audioState,
        sr: d.sampleRate,
        sas: d.sas,
        route: d.route,
        conn: d.connected,
        ch: d.channel,
      });
    }, 800);
  }
}

/* ---------------- 启动 ---------------- */

function boot() {
  bindEvents();
  installDiagnostics();

  try {
    const saved = localStorage.getItem("heartline.psk");
    if (saved) $("#psk").value = saved;
  } catch (e) {}

  let pending = "";
  try {
    if (location.hash && location.hash.length > 1) {
      pending = decodeURIComponent(location.hash.slice(1));
    }
  } catch (e) {}

  if (pending) {
    state.pendingCode = pending;
    $("#invite-in").value = pending;
    $("#join-hint").textContent = "收到一条邀请，填写同一个口令后点「接通」";
    try { history.replaceState(null, "", location.pathname + location.search); } catch (e) {}
    setTimeout(() => {
      $("#psk").focus();
      toast("填好你们约定的口令，就能接通", 4000);
    }, 420);
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", boot);
} else {
  boot();
}
