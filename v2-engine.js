/**
 * GRIDLOCK V2 (Final Edition) — Drop 1: Core, Blitz, Gadgets & Chaos Engine
 * Drop into C:\Projects\gridlock\v2-engine.js and include:
 *   <script src="v2-engine.js"></script>
 * right before </body> in index.html.
 */
(function () {
  "use strict";

  const V2 = {
    version: "2.0.0-drop1",
    blitzActive: false,
    blitzConfig: {
      totalMinutes: 15,
      headstartMinutes: 2,
      basePingSeconds: 45,
      shrinkEveryMinutes: 3,
      finalRushMinutes: 3,
      finalRushPingSeconds: 30,
      chaosTriggerMinute: 7,
      chaosDurationSeconds: 90,
    },
    gadgets: {
      cloak: { name: "Ghost Cloak", icon: "👻", charges: 1, durationSec: 45, desc: "Hide your pin for 1 pulse cycle" },
      decoy: { name: "Phantom Decoy", icon: "🎭", charges: 1, durationSec: 60, desc: "Drop a fake drifting pin 180m away" },
      emp:   { name: "EMP Dome",      icon: "⚡", charges: 1, durationSec: 60, desc: "Blur nearby pins inside a 180m zone" },
      uav:   { name: "UAV Sweep",     icon: "📡", charges: 1, durationSec: 12, desc: "Instant off-schedule enemy radar ping" },
      mine:  { name: "Tripwire Mine", icon: "🚨", charges: 1, durationSec: 180, desc: "25m sensor alert when an enemy crosses" },
    },
    activeEffects: {
      cloakUntil: 0,
      blindRadarUntil: 0,
      bloodMoonUntil: 0,
      doubleBountyUntil: 0,
      suddenJailbreakUntil: 0,
    },
    chaosEvents: [
      { id: "BLOOD_MOON", title: "BLOOD MOON", icon: "🌕", desc: "Rapid 30s pulses for 90s!" },
      { id: "BLIND_RADAR", title: "BLIND RADAR", icon: "🕶️", desc: "Map pins disabled — compass & distance only!" },
      { id: "DOUBLE_BOUNTY", title: "DOUBLE BOUNTY", icon: "💰", desc: "2× points on every Catch & Jailbreak!" },
      { id: "SUDDEN_JAILBREAK", title: "SUDDEN JAILBREAK", icon: "🔓", desc: "All Jail doors unlocked for 60s!" },
    ],
    wakeLock: null,
    audioCtx: null,
    timers: {
      hudTick: null,
      backupPulse: null,
    },
    lastPulseTs: Date.now(),
    sessionTabId: Math.random().toString(36).slice(2, 10),
  };

  /* ---------------------------------------------------------
   * 1. SOUND & HAPTICS (Web Audio API — zero MP3 files needed)
   * --------------------------------------------------------- */
  function ensureAudio() {
    if (!V2.audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) V2.audioCtx = new AC();
    }
    if (V2.audioCtx && V2.audioCtx.state === "suspended") {
      V2.audioCtx.resume().catch(() => {});
    }
  }

  function playTone(freq = 880, duration = 0.14, type = "sine", vol = 0.12) {
    try {
      ensureAudio();
      if (!V2.audioCtx) return;
      const osc = V2.audioCtx.createOscillator();
      const gain = V2.audioCtx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, V2.audioCtx.currentTime);
      gain.gain.setValueAtTime(vol, V2.audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, V2.audioCtx.currentTime + duration);
      osc.connect(gain);
      gain.connect(V2.audioCtx.destination);
      osc.start();
      osc.stop(V2.audioCtx.currentTime + duration);
    } catch (_) {}
  }

  function playSiren() {
    playTone(520, 0.2, "sawtooth", 0.08);
    setTimeout(() => playTone(780, 0.25, "sawtooth", 0.09), 200);
    setTimeout(() => playTone(520, 0.25, "sawtooth", 0.08), 450);
    if (navigator.vibrate) navigator.vibrate([120, 60, 180, 60, 180]);
  }

  function playGadgetFX() {
    playTone(1040, 0.09, "triangle", 0.12);
    setTimeout(() => playTone(1380, 0.14, "sine", 0.1), 90);
    if (navigator.vibrate) navigator.vibrate([60, 40, 90]);
  }

  /* ---------------------------------------------------------
   * 2. RELIABILITY: AUTO WAKE LOCK & DUPLICATE-PLAYER GUARD
   * --------------------------------------------------------- */
  async function requestWakeLock() {
    try {
      if ("wakeLock" in navigator) {
        V2.wakeLock = await navigator.wakeLock.request("screen");
        V2.wakeLock.addEventListener("release", () => { V2.wakeLock = null; });
      }
    } catch (_) {}
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      requestWakeLock();
    }
  });

  // Guard against accidental duplicate player joins in the same browser tab
  function registerTabSession(roomCode) {
    const key = `gridlock_v2_tab_${roomCode}`;
    const existing = localStorage.getItem(key);
    if (!existing) {
      localStorage.setItem(key, V2.sessionTabId);
      return { duplicate: false, tabId: V2.sessionTabId };
    }
    return { duplicate: existing !== V2.sessionTabId, tabId: existing };
  }

  /* ---------------------------------------------------------
   * 3. BACKUP PULSE TRIGGER (If Host closes tab mid-game)
   * --------------------------------------------------------- */
  function startBackupPulseWatcher(intervalSec, onTrigger) {
    stopBackupPulseWatcher();
    V2.lastPulseTs = Date.now();
    V2.timers.backupPulse = setInterval(() => {
      const elapsed = (Date.now() - V2.lastPulseTs) / 1000;
      const effectiveInterval = Date.now() < V2.activeEffects.bloodMoonUntil ? 30 : intervalSec;
      // Only fire backup pulse if Host is >8s late
      if (elapsed >= effectiveInterval + 8) {
        V2.lastPulseTs = Date.now();
        playTone(660, 0.12, "sine", 0.1);
        showToast("📡 Backup Pulse synced (Host delayed)");
        if (typeof onTrigger === "function") onTrigger();
      }
    }, 2000);
  }

  function stopBackupPulseWatcher() {
    if (V2.timers.backupPulse) {
      clearInterval(V2.timers.backupPulse);
      V2.timers.backupPulse = null;
    }
  }

  function markPulseReceived() {
    V2.lastPulseTs = Date.now();
  }

  /* ---------------------------------------------------------
   * 4. TACTICAL GADGETS
   * --------------------------------------------------------- */
  function useGadget(id) {
    const g = V2.gadgets[id];
    if (!g) return;
    if (g.charges <= 0) {
      showToast(`${g.icon} No ${g.name} charges left! Grab an Air Drop.`);
      playTone(220, 0.18, "square", 0.08);
      return;
    }

    g.charges -= 1;
    playGadgetFX();
    const now = Date.now();

    if (id === "cloak") {
      V2.activeEffects.cloakUntil = now + g.durationSec * 1000;
      showToast("👻 GHOST CLOAK ACTIVE — Enemies see SIGNAL LOST for 45s!");
    } else if (id === "decoy") {
      showToast("🎭 PHANTOM DECOY DEPLOYED — Fake pin drifting ~180m away!");
    } else if (id === "emp") {
      showToast("⚡ EMP DOME DROPPED — Nearby radar blurred for 60s!");
    } else if (id === "uav") {
      showToast("📡 UAV SWEEP — Closest opponent alerted & flashed!");
    } else if (id === "mine") {
      showToast("🚨 TRIPWIRE PLANTED — 25m sensor armed near your spot!");
    }

    // Hook for Firebase broadcast when connected
    window.dispatchEvent(new CustomEvent("gridlock:gadget", { detail: { id, ts: now, name: g.name } }));
    renderDock();
  }

  function refillRandomGadget() {
    const keys = Object.keys(V2.gadgets);
    const pick = keys[Math.floor(Math.random() * keys.length)];
    V2.gadgets[pick].charges += 1;
    playGadgetFX();
    showToast(`📦 AIR DROP: +1 ${V2.gadgets[pick].icon} ${V2.gadgets[pick].name}!`);
    renderDock();
  }

  /* ---------------------------------------------------------
   * 5. RANDOM CHAOS EVENTS
   * --------------------------------------------------------- */
  function triggerChaosEvent(forcedId) {
    const ev = forcedId
      ? V2.chaosEvents.find((e) => e.id === forcedId) || V2.chaosEvents[0]
      : V2.chaosEvents[Math.floor(Math.random() * V2.chaosEvents.length)];

    const now = Date.now();
    const durMs = ev.id === "SUDDEN_JAILBREAK" ? 60000 : V2.blitzConfig.chaosDurationSeconds * 1000;

    if (ev.id === "BLOOD_MOON") V2.activeEffects.bloodMoonUntil = now + durMs;
    if (ev.id === "BLIND_RADAR") V2.activeEffects.blindRadarUntil = now + durMs;
    if (ev.id === "DOUBLE_BOUNTY") V2.activeEffects.doubleBountyUntil = now + durMs;
    if (ev.id === "SUDDEN_JAILBREAK") V2.activeEffects.suddenJailbreakUntil = now + durMs;

    playSiren();
    showChaosBanner(ev, Math.round(durMs / 1000));
    window.dispatchEvent(new CustomEvent("gridlock:chaos", { detail: { event: ev, endsAt: now + durMs } }));
  }

  /* ---------------------------------------------------------
   * 6. 15-MINUTE BLITZ PRESET
   * --------------------------------------------------------- */
  function activateBlitzPreset() {
    V2.blitzActive = true;
    playGadgetFX();
    requestWakeLock();
    showToast("⚡ 15-MIN BLITZ ARMED: 2m headstart • 45s pings • Final Rush @ 12m!");
    renderDock();
    window.dispatchEvent(new CustomEvent("gridlock:blitz", { detail: V2.blitzConfig }));
  }

  /* ---------------------------------------------------------
   * 7. FLOATING V2 TACTICAL HUD (Zero edits to existing CSS)
   * --------------------------------------------------------- */
  function injectStyles() {
    if (document.getElementById("gl-v2-styles")) return;
    const style = document.createElement("style");
    style.id = "gl-v2-styles";
    style.textContent = `
      #gl-v2-fab {
        position: fixed; right: 12px; bottom: 72px; z-index: 9998;
        background: linear-gradient(135deg, #ff3b5c, #8b5cf6);
        color: #fff; border: none; border-radius: 999px;
        padding: 10px 14px; font-weight: 800; font-size: 12px;
        letter-spacing: 0.6px; cursor: pointer;
        box-shadow: 0 6px 20px rgba(255,59,92,0.4);
      }
      #gl-v2-dock {
        position: fixed; left: 10px; right: 10px; bottom: 68px; z-index: 9999;
        background: rgba(12, 16, 26, 0.94); border: 1px solid rgba(139,92,246,0.45);
        backdrop-filter: blur(10px); border-radius: 16px; padding: 12px;
        color: #f1f5f9; font-family: system-ui, -apple-system, sans-serif;
        display: none; box-shadow: 0 12px 32px rgba(0,0,0,0.65);
      }
      #gl-v2-dock.open { display: block; }
      .gl-v2-head {
        display: flex; justify-content: space-between; align-items: center;
        margin-bottom: 10px; font-size: 12px; font-weight: 800; letter-spacing: 0.8px;
      }
      .gl-v2-row { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 8px; }
      .gl-v2-btn {
        flex: 1 1 30%; min-width: 92px; padding: 8px 6px; border-radius: 10px;
        border: 1px solid rgba(255,255,255,0.14); background: rgba(30,41,59,0.9);
        color: #e2e8f0; font-size: 11px; font-weight: 700; cursor: pointer; text-align: center;
      }
      .gl-v2-btn:active { transform: scale(0.96); }
      .gl-v2-btn.accent { background: linear-gradient(135deg, #2563eb, #7c3aed); border-color: transparent; }
      .gl-v2-btn.chaos { background: linear-gradient(135deg, #dc2626, #ea580c); border-color: transparent; }
      .gl-v2-btn.empty { opacity: 0.45; }
      #gl-v2-toast {
        position: fixed; top: 64px; left: 50%; transform: translateX(-50%); z-index: 10000;
        background: rgba(15,23,42,0.95); color: #fff; border: 1px solid #38bdf8;
        padding: 9px 14px; border-radius: 999px; font-size: 12px; font-weight: 700;
        opacity: 0; pointer-events: none; transition: opacity 0.25s ease;
        max-width: 92vw; text-align: center; box-shadow: 0 6px 20px rgba(0,0,0,0.45);
      }
      #gl-v2-toast.show { opacity: 1; }
      #gl-v2-chaos-banner {
        position: fixed; top: 12px; left: 50%; transform: translateX(-50%); z-index: 10001;
        background: linear-gradient(90deg, #7f1d1d, #dc2626, #7f1d1d);
        color: #fff; border: 1px solid #fca5a5; border-radius: 12px;
        padding: 10px 16px; text-align: center; display: none; min-width: 240px;
        box-shadow: 0 8px 28px rgba(220,38,38,0.55);
      }
      #gl-v2-chaos-banner.show { display: block; }
    `;
    document.head.appendChild(style);
  }

  function showToast(msg) {
    let el = document.getElementById("gl-v2-toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove("show"), 3200);
  }

  function showChaosBanner(ev, sec) {
    let el = document.getElementById("gl-v2-chaos-banner");
    if (!el) return;
    el.innerHTML = `<div style="font-weight:900;font-size:13px;letter-spacing:1px;">${ev.icon} ${ev.title} (${sec}s)</div><div style="font-size:11px;opacity:0.92;">${ev.desc}</div>`;
    el.classList.add("show");
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove("show"), sec * 1000);
  }

  function renderDock() {
    const dock = document.getElementById("gl-v2-dock");
    if (!dock) return;
    const gadgetBtns = Object.entries(V2.gadgets)
      .map(
        ([id, g]) =>
          `<button class="gl-v2-btn ${g.charges <= 0 ? "empty" : ""}" data-gl-gadget="${id}">
            ${g.icon} ${g.name}<br><span style="opacity:0.8">×${g.charges}</span>
          </button>`
      )
      .join("");

    dock.innerHTML = `
      <div class="gl-v2-head">
        <span>⚡ GRIDLOCK V2 TACTICAL</span>
        <button id="gl-v2-close" style="background:none;border:none;color:#94a3b8;font-size:16px;cursor:pointer;">✕</button>
      </div>
      <div class="gl-v2-row">${gadgetBtns}</div>
      <div class="gl-v2-row">
        <button class="gl-v2-btn accent" id="gl-v2-blitz">${V2.blitzActive ? "✅ Blitz On (15m)" : "⚡ 15m Blitz"}</button>
        <button class="gl-v2-btn chaos" id="gl-v2-chaos">🔥 Chaos Event</button>
        <button class="gl-v2-btn" id="gl-v2-drop">📦 Air Drop</button>
      </div>
    `;

    dock.querySelectorAll("[data-gl-gadget]").forEach((btn) => {
      btn.addEventListener("click", () => useGadget(btn.getAttribute("data-gl-gadget")));
    });
    dock.querySelector("#gl-v2-close")?.addEventListener("click", () => dock.classList.remove("open"));
    dock.querySelector("#gl-v2-blitz")?.addEventListener("click", activateBlitzPreset);
    dock.querySelector("#gl-v2-chaos")?.addEventListener("click", () => triggerChaosEvent());
    dock.querySelector("#gl-v2-drop")?.addEventListener("click", refillRandomGadget);
  }

  function initUI() {
    injectStyles();
    if (!document.getElementById("gl-v2-toast")) {
      const t = document.createElement("div");
      t.id = "gl-v2-toast";
      document.body.appendChild(t);
    }
    if (!document.getElementById("gl-v2-chaos-banner")) {
      const b = document.createElement("div");
      b.id = "gl-v2-chaos-banner";
      document.body.appendChild(b);
    }
    if (!document.getElementById("gl-v2-fab")) {
      const fab = document.createElement("button");
      fab.id = "gl-v2-fab";
      fab.textContent = "⚡ V2";
      document.body.appendChild(fab);
      const dock = document.createElement("div");
      dock.id = "gl-v2-dock";
      document.body.appendChild(dock);
      fab.addEventListener("click", () => {
        ensureAudio();
        requestWakeLock();
        dock.classList.toggle("open");
      });
      renderDock();
    }
  }

  // Expose clean API globally
  window.GRIDLOCK_V2 = {
    ...V2,
    useGadget,
    refillRandomGadget,
    triggerChaosEvent,
    activateBlitzPreset,
    registerTabSession,
    startBackupPulseWatcher,
    stopBackupPulseWatcher,
    markPulseReceived,
    requestWakeLock,
    showToast,
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initUI);
  } else {
    initUI();
  }
})();