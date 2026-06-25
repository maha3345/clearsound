"use strict";

// ─── INSTALL / UPDATE ─────────────────────────────────────────
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === "install" || details.reason === "update") {
    console.log("ClearSound: Extension initialized! 🎵");
    chrome.tabs.query({ url: ["http://*/*", "https://*/*"] }, (tabs) => {
      for (const tab of tabs) {
        chrome.scripting.executeScript({
          target: { tabId: tab.id, allFrames: true },
          files: ["content.js"]
        }, () => void chrome.runtime.lastError);
      }
    });
  }
});

// ─── MESSAGE LISTENER ─────────────────────────────────────────
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  
  // NEW: Let iframes ask for the top-level tab hostname
  if (message.action === "getTopHost") {
    if (sender.tab && sender.tab.url) {
      try {
        const hostKey = new URL(sender.tab.url).hostname.replace(/^www\./, "");
        sendResponse({ hostKey: hostKey });
      } catch(e) {
        sendResponse({ hostKey: null });
      }
    } else {
      sendResponse({ hostKey: null });
    }
  }

  // Handle hotkeys
  if (message.action === "webpageHotkey") {
    if (sender.tab) modifyVolume(sender.tab, message.direction);
    sendResponse({ success: true });
  }

  return true;
});

// ─── COMMANDS LISTENER ────────────────────────────────────────
chrome.commands.onCommand.addListener((command) => {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (!tabs || tabs.length === 0) return;
    const direction = command === "volume-up" ? "up" : "down";
    modifyVolume(tabs[0], direction);
  });
});

// ─── modifyVolume ─────────────────────────────────────────────
function modifyVolume(tab, direction) {
  if (!tab.url || !tab.url.startsWith("http")) return;
  try {
    const hostKey = new URL(tab.url).hostname.replace(/^www\./, "");
    chrome.storage.local.get(hostKey, (res) => {
      const settings = res[hostKey] || { volume: 100, voiceBoost: false, autoAdjust: false };
      if (direction === "up")   settings.volume = Math.min(500, (settings.volume || 100) + 10);
      if (direction === "down") settings.volume = Math.max(0,   (settings.volume || 100) - 10);
      chrome.storage.local.set({ [hostKey]: settings });
    });
  } catch (e) {
    console.error("ClearSound: modifyVolume error —", e);
  }
}

// ─── NIGHT MODE ALARM ─────────────────────────────────────────
chrome.alarms.create("nightModeCheck", { delayInMinutes: 1, periodInMinutes: 1 });

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== "nightModeCheck") return;
  chrome.storage.local.get(["nightModeEnabled", "nightModeTime"], (data) => {
    if (!data.nightModeEnabled) return;
    const nightTime = data.nightModeTime || "22:00";
    const now = new Date();
    const currentTime = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    
    if (currentTime !== nightTime) return;

    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (!tabs || tabs.length === 0) return;
      const tab = tabs[0];
      if (!tab.url || !tab.url.startsWith("http")) return;
      try {
        const hostKey = new URL(tab.url).hostname.replace(/^www\./, "");
        chrome.storage.local.get(hostKey, (res) => {
          const settings = res[hostKey] || {};
          settings.volume = 50;
          settings.showNightOverlay = true;
          chrome.storage.local.set({ [hostKey]: settings });
        });
      } catch (e) {}
    });
  });
});