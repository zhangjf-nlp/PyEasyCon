"use strict";

const element = (id) => document.getElementById(id);
const gameButtons = [...document.querySelectorAll("[data-button]")];
const frame = element("frame");
const logs = element("logs");
const browserCodes = {
  up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight",
  space: "Space", return: "Enter", tab: "Tab",
  lshift: "ShiftLeft", rshift: "ShiftRight", lctrl: "ControlLeft", rctrl: "ControlRight",
  lalt: "AltLeft", ralt: "AltRight",
};
const viewport = document.querySelector(".viewport");
const originalButtons = new Map(gameButtons.map((button) => [button, {
  text: button.textContent, label: button.getAttribute("aria-label"),
}]));
const keyNames = Object.fromEntries(Object.entries(browserCodes).map(([name, code]) => [code, name]));
let keys = new Map();
let mappingSignature;
let mappingMode = false;
let editingButton = null;
let state = null;
let frameUrl = null;
let configuredDevice = null;
let actionPending = false;
const padFeedback = new Map();

function flashPad(padKey) {
  const button = gameButtons.find((item) => item.dataset.button === padKey);
  if (!button) return;
  clearTimeout(padFeedback.get(button));
  button.setAttribute("data-pressed", "");
  padFeedback.set(button, setTimeout(() => {
    button.removeAttribute("data-pressed");
    padFeedback.delete(button);
  }, 240));
}

function badge(id, message, active) {
  element(id).textContent = message;
  element(id).classList.toggle("active", Boolean(active));
}

function updateKeyMapping(mapping = {}) {
  const signature = JSON.stringify(mapping);
  if (signature === mappingSignature) return;
  mappingSignature = signature;
  keys = new Map();
  for (const [button, key] of Object.entries(mapping)) {
    const code = browserCodes[key] ?? (/^\d$/.test(key) ? `Digit${key}` : `Key${key.toUpperCase()}`);
    keys.set(code, button);
  }
}

function displayPad(connected, running) {
  const mapping = state?.key_mapping;
  const toggle = element("mapping");
  toggle.disabled = !mapping || actionPending;
  toggle.setAttribute("aria-pressed", String(mappingMode));
  for (const button of gameButtons) {
    const original = originalButtons.get(button);
    const padKey = button.dataset.button;
    const keyboardKey = mapping?.[padKey]?.toUpperCase() ?? "—";
    button.disabled = mappingMode ? !mapping || actionPending : !connected || running;
    button.toggleAttribute("data-editing", editingButton === padKey);
    button.classList.toggle("mapped-key", mappingMode);
    button.textContent = mappingMode ? keyboardKey : original.text;
    if (mappingMode) {
      button.setAttribute("aria-label", `编辑 ${padKey} 映射，当前为 ${keyboardKey}`);
      button.title = `${padKey} · ${keyboardKey}`;
    } else {
      if (original.label) button.setAttribute("aria-label", original.label);
      else button.removeAttribute("aria-label");
      button.title = "";
    }
  }
  element("key-hint").textContent = editingButton ? `给 ${editingButton} 按一个新键，Esc 取消。`
    : mappingMode ? "点击对应位置编辑电脑按键。"
    : "点击游戏画面后使用键盘。";
}

function displayStatus() {
  const connected = Boolean(state?.connected);
  const running = Boolean(state?.running);
  updateKeyMapping(state?.key_mapping);
  badge("connection", connected ? `手柄已连接 · ${state.port}`
    : state?.connecting ? "正在连接手柄…" : state ? "手柄未连接" : "控制台离线", connected);
  badge("video-status", state?.video ? "采集中" : "等待画面", state?.video);
  badge("script-status", running ? "运行中" : "空闲", running);
  element("script-name").textContent = state?.script || "启动时用 --script 指定本地脚本";
  element("connect").disabled = !state || connected || state.connecting || running || actionPending;
  element("run").disabled = !(state?.has_script_file ?? state?.script) || running || actionPending;
  document.dispatchEvent(new CustomEvent("console-status", { detail: state }));
  element("stop").disabled = !running || actionPending;
  element("screenshot").disabled = !state?.video;
  for (const axis of ["horizontal", "vertical"]) {
    const button = element(`flip-${axis}`);
    const enabled = state?.[`flip_${axis}`];
    button.disabled = typeof enabled !== "boolean" || actionPending;
    button.setAttribute("aria-pressed", String(enabled === true));
  }
  displayPad(connected, running);
  if (state && configuredDevice !== state.device) {
    element("device").value = state.device;
    configuredDevice = state.device;
  }
  if (state) {
    const following = logs.scrollHeight - logs.scrollTop - logs.clientHeight < 24;
    const messages = state.logs.join("\n");
    if (messages !== logs.textContent) {
      logs.textContent = messages;
      if (following) logs.scrollTop = logs.scrollHeight;
    }
  }
}

let statusRequest;
function refreshStatus() {
  if (statusRequest) return statusRequest;
  statusRequest = (async () => {
    try {
      const response = await fetch("/api/status", { signal: AbortSignal.timeout(3000) });
      if (!response.ok) throw new Error();
      state = await response.json();
    } catch {
      state = null;
    } finally {
      statusRequest = null;
      displayStatus();
    }
  })();
  return statusRequest;
}

async function refreshFrame() {
  try {
    if (!state?.video || document.hidden) return;
    const response = await fetch("/api/frame", { signal: AbortSignal.timeout(2500) });
    if (!response.ok) throw new Error();
    const nextUrl = URL.createObjectURL(await response.blob());
    frame.src = nextUrl;
    if (frameUrl) URL.revokeObjectURL(frameUrl);
    frameUrl = nextUrl;
    frame.hidden = false;
    element("empty").hidden = true;
  } catch {
    frame.hidden = true;
    element("empty").hidden = false;
  } finally {
    if (!state?.video) {
      frame.hidden = true;
      element("empty").hidden = false;
      if (frameUrl) URL.revokeObjectURL(frameUrl);
      frameUrl = null;
      frame.removeAttribute("src");
    }
    setTimeout(refreshFrame, state?.video && !document.hidden ? 75 : 350);
  }
}

async function action(command, data = {}) {
  if (actionPending) return;
  actionPending = true;
  element("feedback").textContent = "";
  displayStatus();
  try {
    const response = await fetch(`/api/${command}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    if (!response.ok) throw new Error((await response.json()).error);
    return true;
  } catch (error) {
    element("feedback").textContent = error.message;
    return false;
  } finally {
    await refreshStatus();
    actionPending = false;
    displayStatus();
  }
}

for (const command of ["connect", "run", "stop"]) {
  element(command).addEventListener("click", () => action(command));
}
for (const button of gameButtons) {
  button.addEventListener("click", () => {
    if (!mappingMode) {
      viewport.focus({ preventScroll: true });
      flashPad(button.dataset.button);
      action("tap", { button: button.dataset.button });
      return;
    }
    editingButton = button.dataset.button;
    element("feedback").textContent = "";
    displayStatus();
  });
}
element("mapping").addEventListener("click", () => {
  mappingMode = !mappingMode;
  editingButton = null;
  displayStatus();
  viewport.focus({ preventScroll: true });
});
element("video-form").addEventListener("submit", (event) => {
  event.preventDefault();
  action("video", { device: element("device").valueAsNumber });
});
for (const axis of ["horizontal", "vertical"]) {
  element(`flip-${axis}`).addEventListener("click", () => action("video-flip", { axis }));
}
element("screenshot").addEventListener("click", () => window.location.assign("/api/screenshot"));
viewport.addEventListener("click", () => viewport.focus());
document.addEventListener("keydown", (event) => {
  if (editingButton && !event.isComposing) {
    event.preventDefault();
    if (actionPending || event.repeat) return;
    if (event.code === "Escape") {
      editingButton = null;
      displayStatus();
      return;
    }
    const simple = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(event.code);
    const key = keyNames[event.code] ?? (simple?.[1] ?? simple?.[2])?.toLowerCase();
    if (key) {
      const padKey = editingButton;
      flashPad(padKey);
      action("mapping", { button: padKey, key }).then((saved) => {
        if (saved) {
          flashPad(padKey);
          editingButton = null;
          viewport.focus({ preventScroll: true });
        }
        displayStatus();
      });
    }
    else element("feedback").textContent = "该电脑按键不支持映射";
    return;
  }
  if (event.target.closest("input, textarea, select, button, a, summary, pre, [contenteditable]")
      || event.metaKey || event.isComposing) return;
  const button = keys.get(event.code);
  if (!button || (!mappingMode && (!state?.connected || state.running))) return;
  if ((event.ctrlKey || event.altKey) && !/^(Control|Alt)(Left|Right)$/.test(event.code)) return;
  if (event.code === "Tab" && (event.shiftKey || document.activeElement !== viewport)) return;
  event.preventDefault();
  if (!event.repeat) {
    flashPad(button);
    if (!mappingMode) action("tap", { button });
  }
});

displayStatus();
refreshStatus();
setInterval(refreshStatus, 800);
refreshFrame();
