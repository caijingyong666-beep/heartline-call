"use strict";

/* =========================================================
   心跳线 · 核心模块
   工具函数 / 全局状态 / 密钥协商 / 信令打包 / PeerConnection
   ========================================================= */

const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const enc = new TextEncoder();
const dec = new TextDecoder();
const OUT_RATE = 24000;
const TYPE_AUDIO = 1;
const TYPE_CTRL = 2;

/* ---------------- 基础工具 ---------------- */

function toast(msg, ms) {
  const t = document.createElement("div");
  t.className = "toast";
  t.textContent = msg;
  document.body.appendChild(t);
  requestAnimationFrame(() => t.classList.add("show"));
  setTimeout(() => {
    t.classList.remove("show");
    setTimeout(() => t.remove(), 320);
  }, ms || 2600);
}

const b64u = {
  enc(buf) {
    const b = new Uint8Array(buf);
    let s = "";
    const CH = 0x8000;
    for (let i = 0; i < b.length; i += CH) {
      s += String.fromCharCode.apply(null, b.subarray(i, i + CH));
    }
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  },
  dec(str) {
    let s = String(str).replace(/-/g, "+").replace(/_/g, "/").replace(/\s+/g, "");
    while (s.length % 4) s += "=";
    const raw = atob(s);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes;
  },
};

function concatBytes() {
  let n = 0;
  for (let i = 0; i < arguments.length; i++) n += arguments[i].length;
  const out = new Uint8Array(n);
  let o = 0;
  for (let i = 0; i < arguments.length; i++) {
    out.set(arguments[i], o);
    o += arguments[i].length;
  }
  return out;
}

function hex(buf) {
  const b = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, "0");
  return s;
}

function showScreen(id) {
  $$(".screen").forEach((el) => el.classList.toggle("active", el.id === id));
}

/* ---------------- 状态 ---------------- */

const state = {
  role: null,
  psk: "",
  kp: null,
  peerPub: null,
  pc: null,
  dc: null,
  sendKey: null,
  recvKey: null,
  ivPrefix: null,
  seq: 0,
  lastRecvSeq: -1,
  decryptFails: 0,
  audioCtx: null,
  micStream: null,
  capNode: null,
  playNode: null,
  analyser: null,
  muted: false,
  startedAt: 0,
  timerId: null,
  rafId: null,
  outCode: "",
  session: 0,
};

let sessionCounter = 0;
const nextSession = () => ++sessionCounter;

/* ---------------- 密钥 ---------------- */

async function genKeyPair() {
  return crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
}

async function exportPub(kp) {
  return new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
}

async function deriveSessionKeys(privateKey, peerPubRaw, psk) {
  const peerKey = await crypto.subtle.importKey(
    "raw", peerPubRaw, { name: "ECDH", namedCurve: "P-256" }, false, []
  );
  const shared = await crypto.subtle.deriveBits(
    { name: "ECDH", public: peerKey }, privateKey, 256
  );
  const pskHash = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(psk)));

  const base = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveBits"]);
  const okm = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: pskHash, info: enc.encode("heartline/p2p-call/v1") },
    base, 512
  );

  const k1 = await crypto.subtle.importKey("raw", okm.slice(0, 32), "AES-GCM", false, ["encrypt", "decrypt"]);
  const k2 = await crypto.subtle.importKey("raw", okm.slice(32, 64), "AES-GCM", false, ["encrypt", "decrypt"]);

  const isHost = state.role === "host";
  state.sendKey = isHost ? k1 : k2;
  state.recvKey = isHost ? k2 : k1;

  const myPub = await exportPub(state.kp);
  const pubs = [hex(myPub), hex(peerPubRaw)].sort().join("|");
  const sasBuf = await crypto.subtle.digest(
    "SHA-256", concatBytes(enc.encode(pubs), new Uint8Array(shared), pskHash)
  );
  const n = new DataView(sasBuf).getUint32(0) % 1000000;
  return String(n).padStart(6, "0");
}

/* ---------------- 信令包 ---------------- */

function encodePack(obj) {
  return "HL1" + b64u.enc(enc.encode(JSON.stringify(obj)));
}

function decodePack(text) {
  let s = String(text || "").trim().replace(/\s+/g, "");
  const i = s.lastIndexOf("HL1");
  if (i >= 0) s = s.slice(i + 3);
  if (!s) throw new Error("内容是空的");
  let json;
  try {
    json = dec.decode(b64u.dec(s));
  } catch (e) {
    throw new Error("这段内容不完整，请从头到尾完整复制");
  }
  try {
    return JSON.parse(json);
  } catch (e) {
    throw new Error("这段内容格式不对，请重新复制");
  }
}

/* ---------------- 连接 ---------------- */

function iceConfig() {
  const withStun = $("#stun").checked;
  if (!withStun) return { iceServers: [] };
  return {
    iceServers: [
      {
        urls: [
          "stun:stun.l.google.com:19302",
          "stun:stun.cloudflare.com:3478",
          "stun:stun.miwifi.com:3478",
          "stun:stun.chat.bilibili.com:3478",
        ],
      },
    ],
  };
}

function createPC(sess) {
  const pc = new RTCPeerConnection(iceConfig());

  pc.onconnectionstatechange = () => {
    if (sess !== state.session) return;
    const s = pc.connectionState;
    if (s === "connected") {
      setLock("ok", "已加密 · 点对点");
      $("#orb").classList.remove("connecting");
      reportRoute();
    } else if (s === "disconnected") {
      setLock("warn", "连接不稳定…");
    } else if (s === "failed") {
      setLock("warn", "连接失败");
      $("#call-hint").textContent = "连不上：试试两人同 Wi-Fi，并在高级设置里关掉 STUN 后重来";
      toast("连接失败。常见原因是双方网络太严格，换同一 Wi-Fi 再试一次", 5000);
    }
  };

  return pc;
}

function waitIce(pc, timeoutMs) {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === "complete") return resolve();
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      pc.removeEventListener("icegatheringstatechange", onChange);
      resolve();
    };
    const onChange = () => {
      if (pc.iceGatheringState === "complete") finish();
    };
    pc.addEventListener("icegatheringstatechange", onChange);
    setTimeout(finish, timeoutMs || 2800);
  });
}

/* ---------------- 音频上下文预热 ---------------- */

let primedCtx = null;
function primeAudio() {
  try {
    if (!primedCtx) primedCtx = new AudioContext({ sampleRate: 48000, latencyHint: "interactive" });
    if (primedCtx.state === "suspended") primedCtx.resume();
  } catch (e) {}
}
