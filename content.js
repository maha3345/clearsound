"use strict";

// ─── INJECTION GUARD ──────────────────────────────────────────
if (window.__clearSoundInjected) {
  // Already running
} else {
  window.__clearSoundInjected = true;
  
  // NEW: Ask background.js for the top-level tab URL to fix iframes!
  chrome.runtime.sendMessage({ action: "getTopHost" }, (response) => {
    const hostKey = (response && response.hostKey) ? response.hostKey : location.hostname.replace(/^www\./, "");
    if (hostKey) {
      initClearSound(hostKey);
    }
  });
}

function initClearSound(hostKey) {
  let audioContext      = null;
  let gainNode          = null;
  let voiceFilterNode   = null;
  let compressorNode    = null;
  let limiterNode       = null;

  const state = {
    gainValue:    1.0,
    voiceBoostOn: false,
    autoAdjustOn: false
  };

  chrome.storage.local.get(hostKey, (res) => {
    const existing = res[hostKey] || {};
    if (existing) applySettingsObject(existing);
    existing.audioConnected = false;
    chrome.storage.local.set({ [hostKey]: existing });
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[hostKey]) return;
    const oldSettings = changes[hostKey].oldValue || {};
    const newSettings = changes[hostKey].newValue || {};

    applySettingsObject(newSettings);

    if (newSettings.volume !== undefined && newSettings.volume !== oldSettings.volume) {
      if (window === window.top || document.fullscreenElement || document.webkitFullscreenElement) {
        showVolumeOverlay(`🔊 Volume: ${newSettings.volume}%`);
      }
    }
  });

  function handleGlobalHotkey(e) {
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
      } catch (err) {}
    }
  }

  window.addEventListener("keydown", handleGlobalHotkey, true);
  setInterval(scanAndConnect, 1500);
  scanAndConnect();

  function applySettingsObject(settings) {
    if (!settings) return;
    if (settings.volume !== undefined) state.gainValue = settings.volume / 100;
    if (settings.voiceBoost !== undefined) state.voiceBoostOn = settings.voiceBoost;
    if (settings.autoAdjust !== undefined) state.autoAdjustOn = settings.autoAdjust;

    applyVolumeNode(state.gainValue);
    applyVoiceBoostNode(state.voiceBoostOn);
    applyAutoAdjustNode(state.autoAdjustOn);

    if (settings.showNightOverlay) {
      if (window === window.top || document.fullscreenElement) {
        showVolumeOverlay("🌙 Night Mode: Volume set to 50%");
      }
      chrome.storage.local.get(hostKey, (res) => {
        const existing = res[hostKey] || {};
        delete existing.showNightOverlay;
        chrome.storage.local.set({ [hostKey]: existing });
      });
    }
  }

  function setStatus(isActive) {
    try {
      // 1. Double check the extension still exists
      if (typeof chrome === "undefined" || !chrome.runtime || !chrome.runtime.id) return;

      // 2. Safely get and set the storage
      chrome.storage.local.get(hostKey, (res) => {
        // 3. Catch errors that happen inside the async callback
        if (chrome.runtime.lastError) return; 
        
        const existing = res[hostKey] || {};
        existing.audioConnected = isActive;
        chrome.storage.local.set({ [hostKey]: existing });
      });
    } catch (e) {
      // 4. If Chrome still throws a fit, fail completely silently
    }
  }
  function scanAndConnect() {
    const mediaElements = document.querySelectorAll("video, audio");
    mediaElements.forEach(mediaElement => {
      
      // If we are already connected, double check if it started playing to force green light
      if (mediaElement.__clearSoundAttached) {
          if (!mediaElement.paused && !mediaElement.muted) {
              setStatus(true);
          }
          return;
      }

      const isReady = mediaElement.readyState >= 1 || mediaElement.duration > 0 || mediaElement.src;
      if (!isReady) return;

      connectAudioChain(mediaElement);
    });
  }

  function connectAudioChain(mediaElement) {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;

    if (!audioContext) audioContext = new AudioContextClass();

    if (mediaElement.src && !mediaElement.src.startsWith(location.origin)) {
      if (!mediaElement.hasAttribute("crossorigin") && mediaElement.readyState === 0) {
        mediaElement.setAttribute("crossorigin", "anonymous");
      }
    }

    let elementSourceNode;
    try {
      elementSourceNode = audioContext.createMediaElementSource(mediaElement);
    } catch (e) {
      mediaElement.__clearSoundAttached = true;
      return;
    }

    if (!gainNode) {
      voiceFilterNode = audioContext.createBiquadFilter();
      voiceFilterNode.type = "peaking";
      voiceFilterNode.frequency.value = 1200; 
      voiceFilterNode.Q.value = 1.5;
      voiceFilterNode.gain.value = 0; 

      compressorNode = audioContext.createDynamicsCompressor();
      compressorNode.threshold.value = 0;
      compressorNode.ratio.value = 1;
      
      gainNode = audioContext.createGain();

      limiterNode = audioContext.createDynamicsCompressor();
      limiterNode.threshold.value = -1.0; 
      limiterNode.knee.value = 0.0;
      limiterNode.ratio.value = 20.0; 
      limiterNode.attack.value = 0.005;
      limiterNode.release.value = 0.05;

      voiceFilterNode.connect(compressorNode);
      compressorNode.connect(gainNode);
      gainNode.connect(limiterNode);
      limiterNode.connect(audioContext.destination);
    }

    elementSourceNode.connect(voiceFilterNode);
    mediaElement.__clearSoundAttached = true;

    applyVolumeNode(state.gainValue);
    applyVoiceBoostNode(state.voiceBoostOn);
    applyAutoAdjustNode(state.autoAdjustOn);

    const resumeAudio = () => {
      if (audioContext && audioContext.state === "suspended") {
        audioContext.resume().catch(() => {});
      }
    };
    
    mediaElement.addEventListener("play", () => { resumeAudio(); setStatus(true); });
    mediaElement.addEventListener("playing", () => setStatus(true));
    mediaElement.addEventListener("pause", () => setStatus(false));
    mediaElement.addEventListener("ended", () => setStatus(false));
    document.addEventListener("click", resumeAudio, { once: true });

    if (!mediaElement.paused) setStatus(true);
  }

  function applyVolumeNode(gainValue) {
    if (!gainNode || !audioContext) return;
    gainNode.gain.setValueAtTime(gainValue, audioContext.currentTime);
  }

  function applyVoiceBoostNode(enabled) {
    if (!voiceFilterNode || !audioContext) return;
    voiceFilterNode.gain.setValueAtTime(enabled ? 6 : 0, audioContext.currentTime);
  }

  function applyAutoAdjustNode(enabled) {
    if (!compressorNode || !audioContext) return;
    if (enabled) {
      compressorNode.threshold.setValueAtTime(-24, audioContext.currentTime);
      compressorNode.ratio.setValueAtTime(12,  audioContext.currentTime);
    } else {
      compressorNode.threshold.setValueAtTime(0, audioContext.currentTime);
      compressorNode.ratio.setValueAtTime(1,  audioContext.currentTime);
    }
  }

  function showVolumeOverlay(text) {
    const existing = document.getElementById("clearsound-overlay");
    if (existing) existing.remove();

    const overlay = document.createElement("div");
    overlay.id = "clearsound-overlay";
    overlay.textContent = text;

    Object.assign(overlay.style, {
      position: "fixed", top: "20px", left: "50%", transform: "translateX(-50%)",
      backgroundColor: "rgba(233, 69, 96, 0.95)", color: "#ffffff", padding: "12px 28px",
      borderRadius: "30px", fontSize: "16px", fontWeight: "700", fontFamily: "sans-serif",
      zIndex: "2147483647", pointerEvents: "none", boxShadow: "0 6px 24px rgba(0,0,0,0.5)",
      transition: "opacity 0.3s ease", opacity: "1"
    });

    const container = document.fullscreenElement || document.webkitFullscreenElement || document.body;
    container.appendChild(overlay);

    setTimeout(() => { overlay.style.opacity = "0"; }, 1200);
    setTimeout(() => { if (overlay.parentNode) overlay.remove(); }, 1500);
  }
}