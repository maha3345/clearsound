"use strict";

// ─── INJECTION GUARD ──────────────────────────────────────────
// Prevents the script from initialising twice if Chrome re-injects
// it (e.g. after extension update while tab is open).
if (window.__clearSoundInjected) {
  // Already running — do nothing.
} else {
  window.__clearSoundInjected = true;
  initClearSound();
}

function initClearSound() {

  // ── Get the site key directly from the page URL ────────────
  // No round-trip message to background needed — window.location
  // is always available and is faster and more reliable.
  const hostKey = location.hostname.replace(/^www\./, "");
  if (!hostKey) return; // Safety: bail on empty/invalid pages

  let audioContext      = null;
  let connectedVideoEl  = null;

  // Audio node singletons — created once and reused
  let elementSourceNode = null;
  let gainNode          = null;
  let voiceFilterNode   = null;
  let compressorNode    = null;

  // In-memory state — updated by storage listener
  const state = {
    gainValue:    1.0,
    voiceBoostOn: false,
    autoAdjustOn: false
  };

  // ── Reset audioConnected on every fresh page load ──────────
  // This fixes the bug where the green dot stayed lit on pages
  // that had no video — because the flag was set by a previous
  // page on the same domain and never cleared.
  chrome.storage.local.get(hostKey, (res) => {
    const existing = res[hostKey] || {};

    // Apply any saved settings immediately (volume, toggles etc.)
    if (existing) applySettingsObject(existing);

    // Reset the connected flag — the audio chain hasn't been built yet.
    // It will be set back to true once scanAndConnect() succeeds below.
    existing.audioConnected = false;
    chrome.storage.local.set({ [hostKey]: existing });
  });

  // ── Storage change listener ────────────────────────────────
  // Single unified listener that reacts to ALL storage changes for
  // this site: volume slider drags, toggle flips, keyboard shortcuts,
  // night mode alarm — everything flows through here.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[hostKey]) return;

    const oldSettings = changes[hostKey].oldValue || {};
    const newSettings = changes[hostKey].newValue || {};

    // Apply audio engine changes
    applySettingsObject(newSettings);

    // Show on-screen volume HUD when volume actually changed
    if (newSettings.volume !== undefined && newSettings.volume !== oldSettings.volume) {
      // Only show overlay in the top frame or when fullscreen
      if (window === window.top || document.fullscreenElement || document.webkitFullscreenElement) {
        showVolumeOverlay(`🔊 Volume: ${newSettings.volume}%`);
      }
    }
  });

  // ── Keyboard hotkey listener ───────────────────────────────
  // Uses capture phase (true) to intercept before video players
  // consume the arrow keys. Supports both Alt+Arrow (manifest command
  // fallback) and Ctrl+Arrow for convenience.
  // Sends to background.js which updates storage → triggers listener above.
  function handleGlobalHotkey(e) {
    // Self-destruct if extension was reloaded/uninstalled mid-session
    if (!chrome.runtime || !chrome.runtime.id) {
      window.removeEventListener("keydown", handleGlobalHotkey, true);
      return;
    }

    if ((e.altKey || e.ctrlKey) && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      e.stopImmediatePropagation();

      const direction = e.key === "ArrowUp" ? "up" : "down";

      try {
        chrome.runtime.sendMessage({ action: "webpageHotkey", direction });
      } catch (err) {
        if (err.message && err.message.includes("context invalidated")) {
          window.removeEventListener("keydown", handleGlobalHotkey, true);
        }
      }
    }
  }

  window.addEventListener("keydown", handleGlobalHotkey, true);

  // ── Poll for video elements ────────────────────────────────
  // SPAs (Netflix, YouTube) inject video elements dynamically.
  // We scan every 1.5s until we find and connect one.
  setInterval(scanAndConnect, 1500);
  scanAndConnect();

  // ── applySettingsObject ────────────────────────────────────
  // Called whenever storage changes. Updates state + audio nodes.
  function applySettingsObject(settings) {
    if (!settings) return;

    if (settings.volume    !== undefined) state.gainValue    = settings.volume / 100;
    if (settings.voiceBoost !== undefined) state.voiceBoostOn = settings.voiceBoost;
    if (settings.autoAdjust !== undefined) state.autoAdjustOn = settings.autoAdjust;

    applyVolumeNode(state.gainValue);
    applyVoiceBoostNode(state.voiceBoostOn);
    applyAutoAdjustNode(state.autoAdjustOn);

    // Night mode overlay — show once then clear the flag so it doesn't
    // re-show every time the storage listener fires
    if (settings.showNightOverlay) {
      if (window === window.top || document.fullscreenElement || document.webkitFullscreenElement) {
        showVolumeOverlay("🌙 Night Mode: Volume set to 50%");
      }
      // Remove the flag from storage
      chrome.storage.local.get(hostKey, (res) => {
        const existing = res[hostKey] || {};
        delete existing.showNightOverlay;
        chrome.storage.local.set({ [hostKey]: existing });
      });
    }
  }

  // ── scanAndConnect ─────────────────────────────────────────
  // Finds the first playable video/audio element and connects the
  // Web Audio chain to it. Skips if already connected to same element.
  function scanAndConnect() {
    const mediaElement = document.querySelector("video, audio");
    if (!mediaElement) return;

    // Check element has enough data to be worth connecting
    const isReady = mediaElement.readyState >= 1
      || mediaElement.duration > 0
      || mediaElement.src
      || mediaElement.srcObject;

    if (!isReady) return;

    // Already connected to this exact element — nothing to do
    if (mediaElement === connectedVideoEl) return;

    connectAudioChain(mediaElement);
  }

  // ── connectAudioChain ──────────────────────────────────────
  // Builds the Web Audio graph:
  //   MediaElementSource → GainNode → BiquadFilter → DynamicsCompressor → Destination
  function connectAudioChain(mediaElement) {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;

    // Create AudioContext once
    if (!audioContext) {
      audioContext = new AudioContextClass();
    }

    // Cross-origin attribute needed for some CDN-hosted video sources
    if (mediaElement.src && !mediaElement.src.startsWith(location.origin)) {
      if (!mediaElement.hasAttribute("crossorigin") && mediaElement.readyState === 0) {
        mediaElement.setAttribute("crossorigin", "anonymous");
      }
    }

    // createMediaElementSource throws if already called on this element
    try {
      elementSourceNode = audioContext.createMediaElementSource(mediaElement);
    } catch (e) {
      // Element already has a source node — happens if scanAndConnect
      // fires again before connectedVideoEl is updated. Safe to ignore.
      connectedVideoEl = mediaElement;
      return;
    }

    // Build nodes only once
    if (!gainNode) {
      gainNode = audioContext.createGain();

      voiceFilterNode = audioContext.createBiquadFilter();
      voiceFilterNode.type = "peaking";
      voiceFilterNode.frequency.value = 1200; // Centre of voice range
      voiceFilterNode.Q.value = 1.5;
      voiceFilterNode.gain.value = 0; // Start off (OFF = 0dB boost)

      compressorNode = audioContext.createDynamicsCompressor();
      // Start in passthrough mode (ratio 1 = no compression)
      compressorNode.threshold.value = 0;
      compressorNode.ratio.value = 1;

      // Wire up the chain
      gainNode.connect(voiceFilterNode);
      voiceFilterNode.connect(compressorNode);
      compressorNode.connect(audioContext.destination);
    }

    elementSourceNode.connect(gainNode);

    // Apply current state immediately after connecting
    applyVolumeNode(state.gainValue);
    applyVoiceBoostNode(state.voiceBoostOn);
    applyAutoAdjustNode(state.autoAdjustOn);

    // AudioContext can be suspended by the browser until user interaction
    const resumeAudio = () => {
      if (audioContext && audioContext.state === "suspended") {
        audioContext.resume().catch(() => {});
      }
    };
    mediaElement.addEventListener("play", resumeAudio);
    document.addEventListener("click", resumeAudio, { once: true });

    connectedVideoEl = mediaElement;

    // Set audioConnected = true in storage → popup green dot lights up
    chrome.storage.local.get(hostKey, (res) => {
      const existing = res[hostKey] || {};
      existing.audioConnected = true;
      chrome.storage.local.set({ [hostKey]: existing });
    });
  }

  // ── Audio node appliers ────────────────────────────────────

  function applyVolumeNode(gainValue) {
    if (!gainNode || !audioContext) return;
    gainNode.gain.setValueAtTime(gainValue, audioContext.currentTime);
  }

  function applyVoiceBoostNode(enabled) {
    if (!voiceFilterNode || !audioContext) return;
    // 6dB boost when ON, 0dB (flat) when OFF
    voiceFilterNode.gain.setValueAtTime(enabled ? 6 : 0, audioContext.currentTime);
  }

  function applyAutoAdjustNode(enabled) {
    if (!compressorNode || !audioContext) return;
    if (enabled) {
      // Aggressive compression: squashes loud peaks, lifts quiet dialogue
      compressorNode.threshold.setValueAtTime(-24, audioContext.currentTime);
      compressorNode.ratio.setValueAtTime(12,  audioContext.currentTime);
    } else {
      // Passthrough: ratio 1 = no compression effect
      compressorNode.threshold.setValueAtTime(0, audioContext.currentTime);
      compressorNode.ratio.setValueAtTime(1,  audioContext.currentTime);
    }
  }

  // ── showVolumeOverlay ──────────────────────────────────────
  // Renders a floating pill on screen showing current volume.
  // Appends to fullscreen container when in fullscreen so it's visible.
  function showVolumeOverlay(text) {
    // Remove any existing overlay first
    const existing = document.getElementById("clearsound-overlay");
    if (existing) existing.remove();

    const overlay = document.createElement("div");
    overlay.id = "clearsound-overlay";
    overlay.textContent = text;

    Object.assign(overlay.style, {
      position:        "fixed",
      top:             "20px",
      left:            "50%",
      transform:       "translateX(-50%)",
      backgroundColor: "rgba(233, 69, 96, 0.95)",
      color:           "#ffffff",
      padding:         "12px 28px",
      borderRadius:    "30px",
      fontSize:        "16px",
      fontWeight:      "700",
      fontFamily:      "sans-serif",
      zIndex:          "2147483647",
      pointerEvents:   "none",
      boxShadow:       "0 6px 24px rgba(0,0,0,0.5)",
      transition:      "opacity 0.3s ease",
      opacity:         "1"
    });

    // In fullscreen, append to the fullscreen element so it renders on top
    const container = document.fullscreenElement
      || document.webkitFullscreenElement
      || document.body;
    container.appendChild(overlay);

    // Fade out after 1.2s, remove from DOM after 1.5s
    setTimeout(() => { overlay.style.opacity = "0"; }, 1200);
    setTimeout(() => { if (overlay.parentNode) overlay.remove(); }, 1500);
  }

} // end initClearSound