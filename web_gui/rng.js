"use strict";

(() => {
  const form = document.getElementById("rng-form");
  const fields = form.elements;
  const feedback = document.getElementById("rng-feedback");
  const results = document.getElementById("rng-results");
  const rows = document.getElementById("rng-rows");
  const submit = form.querySelector("button");
  const languageButton = document.getElementById("rng-language");
  const preferenceKey = "pyeasycon.rng-search";
  const catalogFields = new Set(["category", "location", "pokemon", "nature"]);
  let preferences = {};
  try {
    preferences = JSON.parse(localStorage.getItem(preferenceKey)) ?? {};
  } catch {}
  let language = preferences.language === "en" ? "en" : "zh";
  let catalog;
  let status;
  let pending = false;
  let revision = 0;
  let catalogRequest = 0;

  function labelFor(name, value) {
    if (!value) return language === "en" ? "Any" : "全部";
    if (language === "en") return value;
    return catalog?.zh?.[name]?.[value] ?? catalog?.zh?.category?.[value] ?? value;
  }

  function remember(field) {
    if (field?.name) {
      preferences[field.name] = field.type === "checkbox" ? field.checked : field.value;
    }
    preferences.language = language;
    try {
      localStorage.setItem(preferenceKey, JSON.stringify(preferences));
    } catch {}
  }

  for (const field of fields) {
    if (catalogFields.has(field.name)) continue;
    const saved = preferences[field.name];
    if (field.type === "checkbox" && typeof saved === "boolean") field.checked = saved;
    if (typeof saved === "string" && (field.type !== "select-one" ||
        [...field.options].some((option) => option.value === saved))) field.value = saved;
  }
  languageButton.setAttribute("aria-pressed", String(language === "en"));

  function options(select, values, preferred = select.value) {
    select.replaceChildren(...values.map((value) => new Option(labelFor(select.name, value), value)));
    if (values.includes(preferred)) select.value = preferred;
  }

  function updateLocations(location, pokemon) {
    const category = fields.category.value;
    const wild = catalog.wild[category];
    options(fields.location, wild ? Object.keys(wild) : [category], location);
    updateSpecies(pokemon);
  }

  function updateSpecies(pokemon) {
    const category = fields.category.value;
    const species = catalog.wild[category]?.[fields.location.value] ?? catalog.static[category] ?? [];
    options(fields.pokemon, species, pokemon);
  }

  function clearResults() {
    revision++;
    rows.replaceChildren();
    results.hidden = true;
  }

  async function request(path, body, signal) {
    const response = await fetch(path, body === undefined ? undefined : {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      signal,
    });
    const payload = await response.json();
    if (!response.ok) throw Object.assign(new Error(payload.error || "请求失败"), { code: payload.code });
    return payload;
  }

  async function loadCatalog() {
    submit.disabled = true;
    catalog = null;
    const game = fields.game.value;
    const requestId = ++catalogRequest;
    try {
      const nextCatalog = await request(`/api/rng-catalog?game=${encodeURIComponent(game)}`);
      if (requestId !== catalogRequest) return;
      catalog = nextCatalog;
      options(fields.category, [...Object.keys(catalog.wild), ...Object.keys(catalog.static)], preferences.category);
      options(fields.nature, ["", ...catalog.natures], preferences.nature);
      updateLocations(preferences.location, preferences.pokemon);
      feedback.textContent = "";
      submit.disabled = pending;
    } catch (error) {
      if (requestId === catalogRequest) feedback.textContent = error.message;
    }
  }

  function updateButtons() {
    for (const button of rows.querySelectorAll("button")) {
      button.disabled = pending || !status?.connected || !status.video || status.running;
      button.title = status?.running ? "请等待当前脚本结束" : "";
    }
    submit.disabled = pending || !catalog;
  }

  function render(targets) {
    results.hidden = targets.length === 0;
    rows.replaceChildren(...targets.map((target) => {
      const tr = document.createElement("tr");
      const iv = target.ivs;
      const values = [target.seed, target.advances, target.shiny, labelFor("nature", target.nature),
        target.level || "—", [iv.hp, iv.attack, iv.defense, iv.sp_attack, iv.sp_defense, iv.speed].join("/"),
        target.method,
        target.blackout ? `${target.settings}（待验证）` : target.settings,
        `${Math.floor(target.wait / 60)} 分 ${Math.floor(target.wait % 60)} 秒`];
      for (const value of values) tr.insertCell().textContent = value;
      tr.cells[3].dataset.nature = target.nature;
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "启动刷闪";
      button.addEventListener("click", () => start(target.id));
      tr.insertCell().append(button);
      return tr;
    }));
    feedback.textContent = targets.length ? `显示 ${targets.length} 个闪光目标` : "范围内没有找到闪光目标";
  }

  async function start(id) {
    pending = true;
    updateButtons();
    feedback.textContent = "正在检查 Switch 用户选择画面…";
    try {
      await request("/api/rng-start", { target: id });
      if (status) status = { ...status, running: true };
      feedback.textContent = "脚本已启动";
      document.getElementById("video-title").scrollIntoView();
    } catch (error) {
      feedback.textContent = error.message;
      if (error.code === "rng_preflight") {
        window.alert(`${error.message}\n请复位到启动软件的用户选择界面，并选中最左侧的用户后再试。`);
      }
    } finally {
      pending = false;
      updateButtons();
    }
  }

  languageButton.addEventListener("click", () => {
    language = language === "zh" ? "en" : "zh";
    languageButton.setAttribute("aria-pressed", String(language === "en"));
    remember();
    for (const name of catalogFields) {
      for (const option of fields[name].options) option.textContent = labelFor(name, option.value);
    }
    for (const cell of rows.querySelectorAll("[data-nature]")) {
      cell.textContent = labelFor("nature", cell.dataset.nature);
    }
  });
  form.addEventListener("input", (event) => {
    clearResults();
    remember(event.target);
  });
  form.addEventListener("change", (event) => {
    remember(event.target);
    if (event.target === fields.game) loadCatalog();
    if (!catalog) return;
    if (event.target === fields.category) updateLocations();
    if (event.target === fields.location) updateSpecies();
    if (event.target === fields.category || event.target === fields.location) {
      remember(fields.location);
      remember(fields.pokemon);
    }
  });
  document.addEventListener("console-status", (event) => {
    status = event.detail;
    updateButtons();
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (pending || !catalog) return;
    clearResults();
    const requestedRevision = revision;
    pending = true;
    updateButtons();
    feedback.textContent = "正在查询…";
    const started = performance.now();
    const timer = setInterval(() => {
      if (requestedRevision !== revision) return;
      const seconds = Math.floor((performance.now() - started) / 1000);
      feedback.textContent = `正在计算乱数目标，已用 ${seconds} 秒。最多显示最快的 50 个结果。`;
    }, 1000);
    const data = Object.fromEntries(new FormData(form));
    try {
      const response = await request("/api/rng-search", {
        game: data.game, category: data.category, location: data.location, pokemon: data.pokemon,
        TID: Number(data.TID), SID: Number(data.SID), minutes: Number(data.minutes),
        sound: data.sound, mode: data.mode, nature: data.nature || null, blackout: data.blackout === "on",
        min_perfect: data.min_perfect === "zero" ? 0 : Number(data.min_perfect),
        no_perfect: data.min_perfect === "zero",
        minimum_ivs: data.minimum_ivs.trim() ? data.minimum_ivs.trim().split(/[\s/,]+/).map(Number) : [0, 0, 0, 0, 0, 0],
      }, AbortSignal.timeout(100000));
      if (requestedRevision === revision) render(response.targets);
      else feedback.textContent = "参数已修改，请重新查询";
    } catch (error) {
      feedback.textContent = requestedRevision !== revision ? "参数已修改，请重新查询"
        : error.name === "TimeoutError" ? "查询超过 100 秒，未收到控制台响应。请查看运行日志。"
        : error.message;
    } finally {
      clearInterval(timer);
      pending = false;
      updateButtons();
    }
  });
  loadCatalog();
})();
