"use strict";

const element = (id) => document.getElementById(id);
const gameButtons = [...document.querySelectorAll("[data-button]")];
const frame = element("frame");
const logs = element("logs");
const trajectory = element("trajectory");
const plot = element("trajectory-plot");
const plotContext = plot.getContext("2d");
const trajectoryDetail = element("trajectory-detail");
const trajectoryCoordinates = element("trajectory-coordinates");
const trajectoryScale = element("trajectory-scale");
const trajectoryProgress = element("trajectory-progress");
const trajectoryAxes = [
  ["ds", "#55ddbf"],
  ["dt", "#ffc773"],
  ["dn", "#9bacfb"],
];
const detailTabs = [element("log-tab"), element("trajectory-tab")];
let calibrationPoints = [];
let replayStart = 0;
let replayFrame = 0;
let activePoint = null;
let trajectorySession = "";
const loggedAttempts = new Map();

function readCalibrationHistory(lines, exactPoints, script) {
  const session = lines.findLast((line) => line.includes("新建日志目录:"));
  if (session && session !== trajectorySession) {
    trajectorySession = session;
    loggedAttempts.clear();
  }
  // Older consoles only expose a rolling log, so retain observations per
  // script in the current browser tab even if the log has since moved on.
  const historyKey = exactPoints === undefined && script ? `pyeasycon.trajectory.offsets:${script}` : null;
  if (historyKey && !loggedAttempts.size) {
    try {
      const saved = JSON.parse(sessionStorage.getItem(historyKey));
      if (saved && (!session || session === saved.session)) {
        trajectorySession = saved.session;
        for (const [id, points] of saved.rounds) loggedAttempts.set(id, points);
      }
    } catch {}
  }
  const start = session ? lines.lastIndexOf(session) + 1 : 0;
  const row = /#\s*(\d*)\s*-\s*RNGDisplacement\(ds=([+-]?\d+),\s*dt=([+-]?\d+),\s*dn=([+-]?\d+)\)/;
  const batch = new Map();
  let round;
  let currentAttempt;
  for (let i = start; i < lines.length; i++) {
    const line = lines[i];
    const attempt = /刷闪尝试第\s+(\d+)\s+次/.exec(line);
    if (attempt) currentAttempt = Number(attempt[1]);
    if (line.includes("[calibrate]")) {
      // Only the new observation has zero accumulated calibration.
      // Earlier rows in the same block are residuals, not target offsets.
      if (line.includes("[calibrate] MLE") && batch.has(currentAttempt) && !loggedAttempts.has(currentAttempt)) {
        loggedAttempts.set(currentAttempt, batch.get(currentAttempt));
      }
      batch.clear();
      round = undefined;
    }
    const match = row.exec(line);
    if (!match) continue;
    if (match[1]) {
      round = Number(match[1]);
      batch.set(round, []);
    }
    if (round === undefined) continue;
    const points = batch.get(round);
    const offset = match.slice(2).map(Number);
    if (!points.some((point) => point.every((value, axis) => value === offset[axis]))) points.push(offset);
  }
  if (historyKey && loggedAttempts.size) {
    try {
      const saved = JSON.stringify({ session: trajectorySession, rounds: [...loggedAttempts] });
      if (sessionStorage.getItem(historyKey) !== saved) sessionStorage.setItem(historyKey, saved);
    } catch {}
  }
  const rounds = new Map(loggedAttempts);
  const distanceSquared = ([ds, dt, dn]) => ds ** 2 + dt ** 2 + dn ** 2;
  const selected = new Map([...rounds].map(([id, points]) => {
    const closest = points.reduce((best, point) =>
      distanceSquared(point) < distanceSquared(best) ? point : best);
    return [id, [id, closest, points.length > 1]];
  }));
  for (const [id, ds, dt, dn, candidate = false] of exactPoints ?? []) {
    selected.set(id, [id, [ds, dt, dn], candidate]);
  }
  return [...selected.values()].sort(([a], [b]) => a - b);
}

function trajectoryCoordinate(value) {
  const magnitude = Math.abs(value);
  return magnitude < 3 ? value : Math.sign(value) * (Math.log(magnitude - 2) + 3);
}

const pointDistance = (a, b) => Math.hypot(...a.map((value, axis) => value - b[axis]));
const interpolatePoint = (a, b, fraction) => a.map((value, axis) => value + fraction * (b[axis] - value));

function buildTrajectoryPath(points) {
  const distinct = [];
  const indices = points.map((point) => {
    if (!distinct.length || pointDistance(point, distinct.at(-1)) > 1e-9) distinct.push(point);
    return distinct.length - 1;
  });
  const samples = distinct.length ? [distinct[0]] : [];
  const distances = distinct.length ? [0] : [];
  const knots = [0];
  for (let i = 0; i + 1 < distinct.length; i++) {
    const p1 = distinct[i];
    const p2 = distinct[i + 1];
    const p0 = distinct[i - 1] ?? interpolatePoint(p1, p2, -1);
    const p3 = distinct[i + 2] ?? interpolatePoint(p2, p1, -1);
    // Centripetal knots keep tightly spaced waypoints from forming loops.
    const t1 = Math.sqrt(pointDistance(p0, p1));
    const t2 = t1 + Math.sqrt(pointDistance(p1, p2));
    const t3 = t2 + Math.sqrt(pointDistance(p2, p3));
    for (let step = 1; step <= 32; step++) {
      const t = t1 + (t2 - t1) * (step / 32);
      const a = interpolatePoint(p0, p1, t / t1);
      const b = interpolatePoint(p1, p2, (t - t1) / (t2 - t1));
      const c = interpolatePoint(p2, p3, (t - t2) / (t3 - t2));
      const d = interpolatePoint(a, b, t / t2);
      const e = interpolatePoint(b, c, (t - t1) / (t3 - t1));
      const sample = step === 32 ? p2 : interpolatePoint(d, e, (t - t1) / (t2 - t1));
      distances.push(distances.at(-1) + pointDistance(samples.at(-1), sample));
      samples.push(sample);
    }
    knots.push(distances.at(-1));
  }
  const waypoints = indices.map((index) => knots[index]);
  const speeds = waypoints.map((distance, index) => {
    if (index === 0 || index === waypoints.length - 1) return 0;
    const before = distance - waypoints[index - 1];
    const after = waypoints[index + 1] - distance;
    return before && after ? 2 * before * after / (before + after) : 0;
  });
  return { samples, distances, waypoints, speeds };
}

function lastAtOrBefore(values, wanted) {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (values[middle] <= wanted) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

function pointAlongPath(path, distance) {
  const i = lastAtOrBefore(path.distances, distance);
  const next = path.samples[i + 1];
  if (!next) return path.samples[i];
  const previous = path.distances[i];
  return interpolatePoint(path.samples[i], next, (distance - previous) / (path.distances[i + 1] - previous));
}

function replayDistance(elapsed, path) {
  const duration = 3000;
  const segments = path.waypoints.length - 1;
  if (segments <= 0 || elapsed <= 0) return 0;
  if (elapsed >= duration) return path.waypoints.at(-1);
  const position = elapsed * segments / duration;
  const index = Math.min(segments - 1, Math.floor(position));
  const t = position - index;
  const a = path.waypoints[index];
  const b = path.waypoints[index + 1];
  // Monotone Hermite interpolation matches the velocity at shared waypoints.
  return a + (b - a) * t * t * (3 - 2 * t)
    + path.speeds[index] * t * (1 - t) ** 2
    - path.speeds[index + 1] * t * t * (1 - t);
}

let pathPoints;
let trajectoryPath;

function drawTrajectory(now) {
  const { width, height } = plot.getBoundingClientRect();
  const ratio = window.devicePixelRatio;
  const pixelWidth = Math.round(width * ratio);
  const pixelHeight = Math.round(height * ratio);
  if (plot.width !== pixelWidth || plot.height !== pixelHeight) {
    plot.width = pixelWidth;
    plot.height = pixelHeight;
  }
  const brush = plotContext;
  brush.setTransform(ratio, 0, 0, ratio, 0, 0);
  brush.clearRect(0, 0, width, height);
  const extent = [2, 2, 2];
  for (const [, point] of calibrationPoints) {
    point.forEach((value, axis) => { extent[axis] = Math.max(extent[axis], Math.abs(value)); });
  }
  const limits = extent.map((value) => {
    const magnitude = 10 ** Math.floor(Math.log10(value));
    return [2, 5, 10].find((step) => step * magnitude >= value) * magnitude;
  });
  const normalized = (value, axis) => trajectoryCoordinate(value) / trajectoryCoordinate(limits[axis]);
  if (pathPoints !== calibrationPoints) {
    pathPoints = calibrationPoints;
    trajectoryPath = buildTrajectoryPath(calibrationPoints.map(([, point]) => point.map(normalized)));
  }
  let verticalReach = 1.14;
  for (const [, [ds, dt, dn]] of calibrationPoints) {
    verticalReach = Math.max(verticalReach, Math.abs(normalized(dt, 1)) +
      0.61 * Math.hypot(normalized(ds, 0), normalized(dn, 2)));
  }
  const radius = Math.max(1, Math.min((width - 58) / 2.85, (height - 56) / 3.05,
    (height / 2 - 22) / verticalReach));
  const horizontalRadius = Math.max(1, Math.min((width - 60) / 2.85, radius * 1.8));
  const angle = (now % 20000) * 2 * Math.PI / 20000;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const project = (ds, dt, dn) => [
    width / 2 + (ds * cos - dn * sin) * horizontalRadius,
    height / 2 + ((ds * sin + dn * cos) * 0.61 - dt) * radius,
  ];
  const line = (from, to) => {
    brush.beginPath();
    brush.moveTo(...project(...from));
    brush.lineTo(...project(...to));
    brush.stroke();
  };
  const plane = [[-1, 0, -1], [1, 0, -1], [1, 0, 1], [-1, 0, 1]];
  brush.beginPath();
  brush.moveTo(...project(...plane[0]));
  for (const vertex of plane.slice(1)) brush.lineTo(...project(...vertex));
  brush.closePath();
  brush.fillStyle = "rgba(65, 107, 127, .14)";
  brush.fill();
  brush.strokeStyle = "#314654";
  brush.stroke();
  brush.strokeStyle = "#293943";
  for (const tick of [-0.75, -0.5, -0.25, 0.25, 0.5, 0.75]) {
    line([-1, 0, tick], [1, 0, tick]);
    line([tick, 0, -1], [tick, 0, 1]);
  }
  if (trajectoryPath.samples.length > 1) {
    brush.strokeStyle = "rgba(170, 204, 217, .34)";
    brush.lineWidth = 1;
    brush.beginPath();
    brush.moveTo(...project(...trajectoryPath.samples[0]));
    for (let index = 1; index < trajectoryPath.samples.length; index++) {
      brush.lineTo(...project(...trajectoryPath.samples[index]));
    }
    brush.stroke();
  }
  brush.font = "600 13px system-ui";
  brush.textAlign = "center";
  brush.textBaseline = "middle";
  const axisLabels = [];
  for (const [axis, [label, color]] of trajectoryAxes.entries()) {
    const tip = [0, 0, 0];
    tip[axis] = 1.14;
    const end = project(...tip);
    const origin = project(0, 0, 0);
    brush.strokeStyle = color;
    brush.globalAlpha = .38;
    brush.setLineDash(axis === 1 ? [] : [3, 4]);
    line(tip.map((value) => -value), [0, 0, 0]);
    brush.setLineDash([]);
    brush.globalAlpha = .85;
    brush.lineWidth = 1.4;
    line([0, 0, 0], tip);
    const direction = Math.atan2(end[1] - origin[1], end[0] - origin[0]);
    brush.beginPath();
    for (const offset of [-0.52, 0.52]) {
      brush.moveTo(...end);
      brush.lineTo(end[0] - 7 * Math.cos(direction + offset), end[1] - 7 * Math.sin(direction + offset));
    }
    brush.stroke();
    for (const level of [-0.75, -0.5, -0.25, 0.25, 0.5, 0.75]) {
      const tick = [0, 0, 0];
      tick[axis] = level;
      const [x, y] = project(...tick);
      brush.beginPath();
      brush.moveTo(x - 2.5 * Math.sin(direction), y + 2.5 * Math.cos(direction));
      brush.lineTo(x + 2.5 * Math.sin(direction), y - 2.5 * Math.cos(direction));
      brush.stroke();
    }
    brush.lineWidth = 1;
    brush.globalAlpha = 1;
    axisLabels.push([label, color, end[0] + 15 * Math.cos(direction), end[1] + 15 * Math.sin(direction)]);
  }
  const [originX, originY] = project(0, 0, 0);
  const starProject = (x, y, depth) => {
    const away = x * sin + depth * cos;
    return [originX + x * cos - depth * sin, originY + y + away * 0.61, away];
  };
  const outline = Array.from({ length: 10 }, (_, index) => {
    const tipAngle = index * Math.PI / 5 - Math.PI / 2;
    const length = index % 2 === 0 ? 14 : 7;
    return [Math.cos(tipAngle) * length, Math.sin(tipAngle) * length];
  });
  const rim = outline.map(([x, y]) => starProject(x, y, 0));
  const starPolygons = [];
  for (const side of [-1, 1]) {
    const shoulder = outline.map(([x, y]) => starProject(x * .73, y * .73, side * 4));
    const center = starProject(0, 0, side * 6.5);
    for (let index = 0; index < outline.length; index++) {
      const next = (index + 1) % outline.length;
      starPolygons.push(
        [center, shoulder[index], shoulder[next]],
        [shoulder[index], rim[index], rim[next], shoulder[next]],
      );
    }
  }
  const depthOf = (vertices) => vertices.reduce((sum, point) => sum + point[2], 0) / vertices.length;
  for (const vertices of starPolygons.sort((a, b) => depthOf(a) - depthOf(b))) {
    const [a, b, c] = vertices;
    const surface = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    const height = vertices.reduce((sum, point) => sum + point[1] - originY, 0) / vertices.length;
    const light = Math.max(40, Math.min(83, 68 - height + Math.abs(surface) * .07));
    brush.fillStyle = `hsl(43 96% ${light}%)`;
    brush.beginPath();
    brush.moveTo(vertices[0][0], vertices[0][1]);
    for (const [x, y] of vertices.slice(1)) brush.lineTo(x, y);
    brush.closePath();
    brush.fill();
  }
  const phase = Math.max(0, now - replayStart) % 5000;
  const count = calibrationPoints.length;
  trajectoryProgress.value = count ? phase : 0;
  const traveled = replayDistance(phase, trajectoryPath);
  const highlighted = lastAtOrBefore(trajectoryPath.waypoints, traveled);
  function drawPoint(index) {
    const [, point, candidate] = calibrationPoints[index];
    const size = 4.5 * 0.9 ** (count - 1 - index);
    const pixel = project(...point.map(normalized));
    brush.globalAlpha = index === count - 1 ? .83 : .52;
    brush.beginPath();
    brush.arc(...pixel, size, 0, 2 * Math.PI);
    brush.fillStyle = candidate ? "#a8bded" : "#8ff1d2";
    brush.fill();
    brush.globalAlpha = 1;
  }
  for (let index = 0; index < count; index++) drawPoint(index);
  if (count) {
    const tailSteps = 22;
    let previous;
    brush.lineCap = "round";
    for (let i = 0; i <= tailSteps; i++) {
      const age = 425 * (1 - i / tailSteps);
      const distance = replayDistance(phase - age, trajectoryPath);
      const pixel = project(...pointAlongPath(trajectoryPath, distance));
      if (previous && distance > previous.distance) {
        const strength = (i / tailSteps) ** 1.7;
        brush.strokeStyle = `rgba(255, 77, 89, ${strength * .7})`;
        brush.lineWidth = 1 + strength * 3.2;
        brush.beginPath();
        brush.moveTo(...previous.pixel);
        brush.lineTo(...pixel);
        brush.stroke();
      }
      previous = { pixel, distance };
    }
    brush.lineCap = "butt";
    brush.lineWidth = 1;
    brush.fillStyle = "#ff536561";
    brush.beginPath();
    brush.arc(...previous.pixel, 7.4, 0, 2 * Math.PI);
    brush.fill();
    brush.fillStyle = "#ff6671";
    brush.beginPath();
    brush.arc(...previous.pixel, 4.2, 0, 2 * Math.PI);
    brush.fill();
  }
  for (const [label, color, x, y] of axisLabels) {
    brush.fillStyle = "#10171f";
    brush.fillRect(x - 11, y - 8, 22, 16);
    brush.fillStyle = color;
    brush.fillText(label, x, y);
  }
  const point = calibrationPoints[highlighted];
  if (point !== activePoint) {
    activePoint = point;
    if (point) {
      const [id, [ds, dt, dn], candidate] = point;
      trajectoryDetail.textContent = `第 ${id} 轮${candidate ? " · 最近候选" : ""}`;
      trajectoryCoordinates.textContent = `ds=${ds} dt=${dt} dn=${dn}`;
    } else {
      trajectoryDetail.textContent = "等待校准日志。";
      trajectoryCoordinates.textContent = "";
    }
    trajectoryScale.textContent = count
      ? `轴范围  ds ±${limits[0]}  dt ±${limits[1]}  dn ±${limits[2]}\n超出 ±3 的部分按对数显示` : "";
  }
  replayFrame = requestAnimationFrame(drawTrajectory);
}

function selectDetailTab(index) {
  for (const [i, tab] of detailTabs.entries()) {
    tab.setAttribute("aria-selected", String(i === index));
    tab.tabIndex = i === index ? 0 : -1;
    element(tab.getAttribute("aria-controls")).hidden = i !== index;
  }
  cancelAnimationFrame(replayFrame);
  if (index === 1) {
    replayStart = performance.now();
    replayFrame = requestAnimationFrame(drawTrajectory);
  }
}

for (const [index, tab] of detailTabs.entries()) {
  tab.addEventListener("click", () => selectDetailTab(index));
  tab.addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    const next = event.key === "Home" ? 0 : event.key === "End" ? 1 : 1 - index;
    event.preventDefault();
    selectDetailTab(next);
    detailTabs[next].focus();
  });
}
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
    const nextPoints = readCalibrationHistory(state.logs, state.calibration_points, state.script);
    if (JSON.stringify(nextPoints) !== JSON.stringify(calibrationPoints)) {
      calibrationPoints = nextPoints;
      replayStart = performance.now();
    }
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
