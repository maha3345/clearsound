"use strict";

// ─── INSTALL / UPDATE ─────────────────────────────────────────
// On first install or extension update, inject content.js into all
// already-open tabs so users don't have to refresh every tab.
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === "install" || details.reason === "update") {
    console.log("ClearSound: Extension initialized! 🎵");

    chrome.tabs.query({ url: ["http://*/*", "https://*/*"] }, (tabs) => {
      for (const tab of tabs) {
        chrome.scripting.executeScript({
          target: { tabId: tab.id, allFrames: true },
          files: ["content.js"]
        }, () => {
          // Silently ignore errors for restricted pages (chrome://, PDFs, etc.)
          void chrome.runtime.lastError;
        });
      }
    });
  }
});

// ─── MESSAGE LISTENER ─────────────────────────────────────────
// Handles messages from content.js.
// Only one action: "webpageHotkey" — fired when the user presses
// Alt+Arrow or Ctrl+Arrow inside a web page.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {

  if (message.action === "webpageHotkey") {
    if (sender.tab) {
      modifyVolume(sender.tab, message.direction);
    }
    sendResponse({ success: true });
  }

  // Return true to keep the message channel open for async responses
  return true;
});

// ─── COMMANDS LISTENER ────────────────────────────────────────
// Handles the official Chrome keyboard shortcut commands defined in
// manifest.json (Alt+Up / Alt+Down). This fires even when the popup
// is closed, which is the main advantage over DOM key listeners.
chrome.commands.onCommand.addListener((command) => {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (!tabs || tabs.length === 0) return;
    const direction = command === "volume-up" ? "up" : "down";
    modifyVolume(tabs[0], direction);
  });
});

// ─── modifyVolume ─────────────────────────────────────────────
// Central volume engine. Reads current volume from storage,
// applies the +10 / -10 step, then writes back.
// Writing to storage triggers the onChanged listener in content.js
// which applies it to the audio graph — and also in popup.js which
// syncs the slider UI. No direct message passing needed.
function modifyVolume(tab, direction) {
  // Only act on real web pages
  if (!tab.url || !tab.url.startsWith("http")) return;

  try {
    const hostKey = new URL(tab.url).hostname.replace(/^www\./, "");

    chrome.storage.local.get(hostKey, (res) => {
      const settings = res[hostKey] || { volume: 100, voiceBoost: false, autoAdjust: false };

      // Apply step — clamped to valid range 0–500
      if (direction === "up")   settings.volume = Math.min(500, (settings.volume || 100) + 10);
      if (direction === "down") settings.volume = Math.max(0,   (settings.volume || 100) - 10);

      // Write back — this single write triggers both content.js and popup.js listeners
      chrome.storage.local.set({ [hostKey]: settings });
    });

  } catch (e) {
    console.error("ClearSound: modifyVolume error —", e);
  }
}

// ─── NIGHT MODE ALARM ─────────────────────────────────────────
// Fires every minute. If night mode is enabled and current time
// matches the set time, drops volume to 50% on the active tab.
chrome.alarms.create("nightModeCheck", {
  delayInMinutes: 1,
  periodInMinutes: 1
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== "nightModeCheck") return;

  chrome.storage.local.get(["nightModeEnabled", "nightModeTime"], (data) => {
    if (!data.nightModeEnabled) return;

    const nightTime = data.nightModeTime || "22:00";
    const now = new Date();
    const currentTime = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;

    if (currentTime !== nightTime) return;

    // Time matches — reduce volume on the active tab's site
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (!tabs || tabs.length === 0) return;
      const tab = tabs[0];
      if (!tab.url || !tab.url.startsWith("http")) return;

      try {
        const hostKey = new URL(tab.url).hostname.replace(/^www\./, "");

        chrome.storage.local.get(hostKey, (res) => {
          const settings = res[hostKey] || {};
          settings.volume = 50;
          settings.showNightOverlay = true; // content.js will show the HUD then clear this flag
          chrome.storage.local.set({ [hostKey]: settings });
        });

      } catch (e) {
        console.error("ClearSound: Night mode alarm error —", e);
      }
    });
  });
});