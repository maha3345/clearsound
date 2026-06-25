"use strict";

// ─── DEBOUNCE HELPER ──────────────────────────────────────────
// Prevents saveSettings from firing on every pixel the slider moves.
// fn fires only after the user pauses for `delay` ms.
function debounce(fn, delay) {
  let timer = null;
  return function (...args) {
    clearTimeout(timer);
    timer = setTimeout(() => fn.apply(this, args), delay);
  };
}

// ─── DOM READY ────────────────────────────────────────────────
document.addEventListener("DOMContentLoaded", () => {

  // Grab all UI elements
  const volumeSlider      = document.getElementById("volume-slider");
  const volumeValue       = document.getElementById("volume-value");
  const voiceBoostToggle  = document.getElementById("voice-boost-toggle");
  const autoAdjustToggle  = document.getElementById("auto-adjust-toggle");
  const nightModeToggle   = document.getElementById("night-mode-toggle");
  const nightTimeContainer= document.getElementById("night-time-container");
  const nightTimeInput    = document.getElementById("night-time");
  const memoryText        = document.getElementById("memory-text");
  const siteNameEl        = document.getElementById("site-name");
  const statusDot         = document.getElementById("status-dot");

  // Debounced save — waits 300ms after user stops dragging before writing to storage.
  // This prevents spamming storage.onChanged → content.js with 30+ writes/sec.
  const debouncedSave = debounce(saveSettings, 300);

  // ─── GET ACTIVE TAB ───────────────────────────────────────
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (!tabs || tabs.length === 0) return;

    const tabUrl = tabs[0].url;

    // Guard: only work on real http/https pages
    if (!tabUrl || !tabUrl.startsWith("http")) {
      siteNameEl.textContent = "Unsupported Page";
      memoryText.textContent = "Open a valid website (e.g., YouTube)";
      return;
    }

    const siteKey = new URL(tabUrl).hostname.replace(/^www\./, "");
    siteNameEl.textContent = siteKey;

    // ─── LOAD SAVED SETTINGS ────────────────────────────────
    chrome.storage.local.get(siteKey, (result) => {
      const savedSettings = result[siteKey];

      const defaults = {
        volume: 100,
        voiceBoost: false,
        autoAdjust: false,
        nightMode: false,
        nightTime: "22:00",
        audioConnected: false
      };

      const settings = { ...defaults, ...(savedSettings || {}) };

      // Apply all values to UI
      volumeSlider.value              = settings.volume;
      volumeValue.textContent         = settings.volume + "%";
      updateSliderFill(volumeSlider, settings.volume);
      voiceBoostToggle.checked        = settings.voiceBoost;
      autoAdjustToggle.checked        = settings.autoAdjust;
      nightModeToggle.checked         = settings.nightMode;
      nightTimeInput.value            = settings.nightTime;

      // Show/hide the time picker based on night mode state
      nightTimeContainer.classList.toggle("hidden", !settings.nightMode);

      // Green dot — only show if audio is actually connected right now
      if (settings.audioConnected) {
        statusDot.classList.add("connected");
        statusDot.title = "Audio engine active";
      }

      // Memory status message
      memoryText.textContent = savedSettings
        ? `Settings restored for ${siteKey}`
        : "Settings auto-saved for this site";
    });

    // ─── STORAGE CHANGE LISTENER ──────────────────────────
    // Keeps popup in sync when:
    //   (a) keyboard shortcuts change volume via background.js
    //   (b) content.js sets audioConnected = true after connecting audio
    //   (c) content.js resets audioConnected = false on new page load
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !changes[siteKey]) return;
      const updated = changes[siteKey].newValue;
      if (!updated) return;

      // Sync slider if volume changed externally (keyboard shortcut)
      if (updated.volume !== undefined) {
        const currentShown = parseInt(volumeSlider.value, 10);
        if (updated.volume !== currentShown) {
          volumeSlider.value = updated.volume;
          volumeValue.textContent = updated.volume + "%";
          updateSliderFill(volumeSlider, updated.volume);
        }
      }

      // Update green dot based on audioConnected flag
      if (updated.audioConnected === true) {
        statusDot.classList.add("connected");
        statusDot.title = "Audio engine active";
      } else if (updated.audioConnected === false) {
        // content.js reset it on new page navigation — go grey
        statusDot.classList.remove("connected");
        statusDot.title = "Audio engine status";
      }
    });

    // ─── VOLUME SLIDER ────────────────────────────────────
    // UI updates immediately on every drag tick (feels responsive).
    // Storage write is debounced — fires 300ms after user stops.
    volumeSlider.addEventListener("input", () => {
      const volumePercent = parseInt(volumeSlider.value, 10);
      volumeValue.textContent = volumePercent + "%";
      updateSliderFill(volumeSlider, volumePercent);
      debouncedSave(siteKey, { volume: volumePercent });
    });

    // ─── VOICE BOOST TOGGLE ───────────────────────────────
    voiceBoostToggle.addEventListener("change", () => {
      saveSettings(siteKey, { voiceBoost: voiceBoostToggle.checked });
    });

    // ─── AUTO ADJUST TOGGLE ───────────────────────────────
    autoAdjustToggle.addEventListener("change", () => {
      saveSettings(siteKey, { autoAdjust: autoAdjustToggle.checked });
    });

    // ─── NIGHT MODE TOGGLE ────────────────────────────────
    // Night mode is a global setting (not per-site) because it fires
    // at a clock time regardless of which site is open.
    // We store it in two top-level keys that background.js reads directly.
    // We also save nightMode:true into the site object so the popup
    // can restore the toggle state when reopened on the same site.
    nightModeToggle.addEventListener("change", () => {
      const isEnabled = nightModeToggle.checked;
      nightTimeContainer.classList.toggle("hidden", !isEnabled);

      // Top-level keys → read by background.js alarm handler
      chrome.storage.local.set({
        nightModeEnabled: isEnabled,
        nightModeTime: nightTimeInput.value
      });

      // Site object → only the toggle state (not the time, that's global)
      saveSettings(siteKey, { nightMode: isEnabled });
    });

    // ─── NIGHT TIME INPUT ─────────────────────────────────
    nightTimeInput.addEventListener("change", () => {
      // Update the global time key that background.js alarm reads
      chrome.storage.local.set({ nightModeTime: nightTimeInput.value });
      // Also save into site settings so popup restores the right time
      saveSettings(siteKey, { nightTime: nightTimeInput.value });
    });

  }); // end chrome.tabs.query
}); // end DOMContentLoaded

// ─── saveSettings ─────────────────────────────────────────────
// Merges newValues into the existing site settings object.
// Using storage.local — no write-rate quota (unlike storage.sync).
function saveSettings(siteKey, newValues) {
  chrome.storage.local.get(siteKey, (result) => {
    const existing = result[siteKey] || {};
    chrome.storage.local.set({ [siteKey]: { ...existing, ...newValues } });
  });
}

// ─── updateSliderFill ─────────────────────────────────────────
// Paints the slider track: red from 0 to current value, dark from there to max.
function updateSliderFill(sliderEl, percent) {
  const fillPercent = (percent / 500) * 100;
  sliderEl.style.background = `linear-gradient(
    to right,
    #e94560 0%,
    #e94560 ${fillPercent}%,
    #22223a ${fillPercent}%,
    #22223a 100%
  )`;
}