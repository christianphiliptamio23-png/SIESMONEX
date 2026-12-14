import { firebaseConfig, DB, FIELDS, SETTINGS }
  from "./firebase-config.js";

/* =========================================
   SEISMONEX - MAIN APPLICATION
   Firebase + MPU6050 + SW-420 + Piezo + USGS
========================================= */

const $ = selector => document.querySelector(selector);

const num = value => {
  if (value === null || value === undefined || value === "") {
    return NaN;
  }
  return Number(value);
};

const fmt = (value, decimals = 3) =>
  Number.isFinite(value) ? value.toFixed(decimals) : "—";

const safe = value =>
  value === undefined || value === null || value === ""
    ? "—"
    : String(value);

const escapeHtml = value =>
  String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[character]));

function getSaved(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
}

function save(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

function timeText(value) {
  let time = Number(value);

  if (Number.isFinite(time) && time > 0) {
    if (time < 1e12) time *= 1000;
    return new Date(time).toLocaleString();
  }

  const date = new Date(value);

  return Number.isNaN(date.getTime())
    ? "—"
    : date.toLocaleString();
}

/* =========================================
   APPLICATION STATE
========================================= */

let settings = getSaved("seismonex.settings", {
  location: "",
  lat: "",
  lon: "",
  warn: SETTINGS.warnG,
  crit: SETTINGS.critG,
  notify: true
});

let history = getSaved("seismonex.events", []);
let contacts = getSaved("seismonex.contacts", []);

let latest = null;
let lastUpdate = 0;
let lastSeverity = "";
let paused = false;

let motionChart = null;
let axisChart = null;
let lastUsgsFetch = 0;

const pages = {
  dashboard: [
    "Dashboard",
    "Live sensor readings and earthquake reports"
  ],
  live: [
    "Sensor data",
    "Individual sensor outputs and movement"
  ],
  bmkg: [
    "World Earthquake Update",
    "External USGS worldwide earthquake data"
  ],
  alerts: [
    "Safety guide",
    "Earthquake preparedness information"
  ],
  history: [
    "Event history",
    "Recorded sensor warning and critical events"
  ],
  contacts: [
    "Emergency contacts",
    "Emergency personnel"
  ],
  settings: [
    "Settings",
    "Configure monitoring and installation location"
  ]
};

/* =========================================
   UI HELPERS
========================================= */

function toast(message) {
  const element = $("#toast");

  if (!element) return;

  element.textContent = message;
  element.classList.add("show");

  setTimeout(() => {
    element.classList.remove("show");
  }, 2500);
}

function showBanner(message) {
  const element = $("#banner");

  if (!element) return;

  element.hidden = !message;
  element.textContent = message || "";
}

function setPill(selector, state, text) {
  const element = $(selector);

  if (!element) return;

  element.textContent = text;
  element.dataset.state = state;
}

function setDecision(name, state, text) {
  const dot = $(`#decision${name}Dot`);
  const label = $(`#decision${name}`);

  if (dot) dot.dataset.state = state;
  if (label) label.textContent = text;
}

/* =========================================
   CHARTS
========================================= */

function initCharts() {
  if (!window.Chart) {
    console.warn("Chart.js is not loaded.");
    return;
  }

  const dark =
    document.documentElement.dataset.theme === "dark";

  const tick = dark ? "#9ab2ce" : "#647a95";
  const grid = dark ? "#24435f" : "#d8e4f1";

  const baseOptions = {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,

    interaction: {
      mode: "index",
      intersect: false
    },

    scales: {
      x: {
        ticks: {
          color: tick,
          maxTicksLimit: 6
        },
        grid: {
          color: grid
        }
      },

      y: {
        ticks: {
          color: tick
        },
        grid: {
          color: grid
        }
      }
    },

    plugins: {
      legend: {
        labels: {
          color: tick
        }
      }
    }
  };

  const dataset = (label, color, axis = "y") => ({
    label,
    data: [],
    borderColor: color,
    backgroundColor: color,
    borderWidth: 2,
    tension: 0.25,
    pointRadius: 0,
    yAxisID: axis
  });

  motionChart?.destroy();
  axisChart?.destroy();

  const motionCanvas = $("#chartMotion");
  const axisCanvas = $("#chartAxes");

  if (motionCanvas) {
    motionChart = new Chart(motionCanvas, {
      type: "line",

      data: {
        labels: [],

        datasets: [
          dataset("Piezo raw value", "#17c7f1"),
          dataset(
            "Dynamic acceleration (g)",
            "#a57bff",
            "y1"
          )
        ]
      },

      options: {
        ...baseOptions,

        scales: {
          ...baseOptions.scales,

          y1: {
            position: "right",

            grid: {
              drawOnChartArea: false
            },

            ticks: {
              color: tick
            }
          }
        }
      }
    });
  }

  if (axisCanvas) {
    axisChart = new Chart(axisCanvas, {
      type: "line",

      data: {
        labels: [],

        datasets: [
          dataset("X (g)", "#168dff"),
          dataset("Y (g)", "#20d978"),
          dataset("Z (g)", "#a57bff")
        ]
      },

      options: baseOptions
    });
  }
}

function addChartSample(reading) {
  if (paused) return;

  const label =
    new Date(reading.time).toLocaleTimeString();

  function add(chart, values) {
    if (!chart) return;

    chart.data.labels.push(label);

    chart.data.datasets.forEach((dataset, index) => {
      dataset.data.push(values[index]);
    });

    if (chart.data.labels.length > 60) {
      chart.data.labels.shift();

      chart.data.datasets.forEach(dataset => {
        dataset.data.shift();
      });
    }

    chart.update("none");
  }

  add(motionChart, [
    Number.isFinite(reading.piezoValue)
      ? reading.piezoValue
      : null,

    reading.dynamic
  ]);

  if (reading.axes) {
    add(axisChart, [
      reading.x,
      reading.y,
      reading.z
    ]);
  }
}

/* =========================================
   SENSOR PROCESSING
========================================= */

function getSeverity(reading) {
  if (reading.dynamic >= settings.crit) {
    return "critical";
  }

  if (
    reading.dynamic >= settings.warn ||
    reading.sw === true ||
    reading.piezoTriggered === true
  ) {
    return "warning";
  }

  return "normal";
}

function logEvent(reading) {
  if (!["warning", "critical"].includes(reading.severity)) {
    return;
  }

  if (reading.severity === lastSeverity) {
    return;
  }

  const event = {
    id: "SX-" + Date.now().toString().slice(-7),
    time: reading.time,
    level: reading.severity,
    location: settings.location || "Not configured",
    movement:
      fmt(reading.dynamic) + " g dynamic acceleration",
    status: "Pending"
  };

  history.unshift(event);
  history = history.slice(0, 200);

  save("seismonex.events", history);

  renderHistory();

  toast(
    reading.severity.toUpperCase() +
    " sensor event recorded"
  );
}

function processSensorData(data) {
  const xRaw = num(data.x);
  const yRaw = num(data.y);
  const zRaw = num(data.z);

  const axes = [
    xRaw,
    yRaw,
    zRaw
  ].every(Number.isFinite);

  // Convert acceleration from m/s² to g.
  const unit =
    SETTINGS.accelUnit === "g"
      ? 1
      : 1 / 9.80665;

  const x = xRaw * unit;
  const y = yRaw * unit;
  const z = zRaw * unit;

  const total = axes
    ? Math.hypot(x, y, z)
    : NaN;

  const acceleration =
    num(data[FIELDS.acceleration]);

  // Approximate dynamic acceleration:
  // total acceleration magnitude minus gravity.
  const dynamic = Number.isFinite(total)
    ? Math.abs(total - 1)
    : Number.isFinite(acceleration)
      ? Math.abs(acceleration * unit - 1)
      : NaN;

  if (!Number.isFinite(dynamic)) {
    showBanner(
      "No usable acceleration value found in Firebase."
    );
    return;
  }

  const swRaw = num(data.sw420);

  const sw = Number.isFinite(swRaw)
    ? swRaw === SETTINGS.sw420Active
    : null;

  const piezoValue = num(data.piezoValue);
  const piezoPeak = num(data.piezoPeak);
  const piezoStatus = num(data.piezoStatus);

  const piezoTriggered =
    Number.isFinite(piezoStatus)
      ? piezoStatus !== 0
      : null;

  let time = num(data[FIELDS.time]);

  if (!Number.isFinite(time)) {
    time = Date.now();
  } else if (time < 1e12) {
    time *= 1000;
  }

  const reading = {
    time,

    x,
    y,
    z,

    axes,
    total,
    dynamic,

    sw,

    piezoValue,
    piezoPeak,
    piezoStatus,
    piezoTriggered,

    vibration:
      data[FIELDS.vibration] ?? "—",

    status:
      data[FIELDS.status] ?? "—"
  };

  reading.severity = getSeverity(reading);

  logEvent(reading);

  lastSeverity = reading.severity;
  latest = reading;
  lastUpdate = Date.now();

  showBanner("");

  addChartSample(reading);

  renderSensors();
}

/* =========================================
   SENSOR DISPLAY
========================================= */

function renderSensors() {
  const online =
    latest &&
    Date.now() - lastUpdate <
      SETTINGS.offlineAfterSec * 1000;

  const severity = latest
    ? online
      ? latest.severity
      : "wait"
    : "wait";

  const hero = $("#band");

  if (hero) {
    hero.dataset.sev = severity;
  }

  const word =
    severity === "normal"
      ? "SAFE"
      : severity === "warning"
        ? "ALERT"
        : severity === "critical"
          ? "DANGER"
          : latest
            ? "DEVICE OFFLINE"
            : "WAITING FOR DATA";

  if ($("#bandWord")) {
    $("#bandWord").textContent = word;
  }

  if ($("#bandText")) {
    $("#bandText").textContent =
      severity === "normal"
        ? "No sensor trigger or significant movement detected."
        : severity === "warning"
          ? "One or more sensors detected vibration or movement."
          : severity === "critical"
            ? "High dynamic acceleration detected. Follow official safety guidance."
            : "Waiting for current sensor data from Firebase.";
  }

  if ($("#cEsp")) {
    $("#cEsp").textContent =
      latest
        ? online
          ? "Online"
          : "Offline"
        : "Waiting";

    $("#cEsp").dataset.s =
      online
        ? "ok"
        : latest
          ? "bad"
          : "wait";
  }

  if ($("#connectionDot")) {
    $("#connectionDot").dataset.state =
      online
        ? "ok"
        : latest
          ? "bad"
          : "wait";
  }

  if ($("#cMpu")) {
    $("#cMpu").textContent =
      latest
        ? latest.axes
          ? "Active"
          : "Data partial"
        : "Waiting";
  }

  if ($("#cLocation")) {
    $("#cLocation").textContent =
      settings.location || "Not configured";
  }

  if ($("#cTime")) {
    $("#cTime").textContent =
      latest
        ? timeText(latest.time)
        : "—";
  }

  if (!latest) return;

  const r = latest;

  const piezoSeen =
    Number.isFinite(r.piezoValue) ||
    Number.isFinite(r.piezoPeak) ||
    Number.isFinite(r.piezoStatus);

  // PIEZO
  $("#piezoValue").textContent =
    fmt(r.piezoValue, 0);

  $("#piezoPeak").textContent =
    fmt(r.piezoPeak, 0);

  $("#piezoStatus").textContent =
    r.piezoTriggered === null
      ? "No status"
      : r.piezoTriggered
        ? "Triggered (1)"
        : "Idle (0)";

  setPill(
    "#piezoBadge",
    !piezoSeen
      ? ""
      : r.piezoTriggered
        ? "warn"
        : "ok",

    !piezoSeen
      ? "NO DATA"
      : r.piezoTriggered
        ? "TRIGGERED"
        : "NORMAL"
  );

  // MPU6050
  $("#mpuDynamic").textContent =
    fmt(r.dynamic) + " g";

  $("#mpuTotal").textContent =
    fmt(r.total) + " g";

  $("#axisX").textContent =
    r.axes ? fmt(r.x) + " g" : "—";

  $("#axisY").textContent =
    r.axes ? fmt(r.y) + " g" : "—";

  $("#axisZ").textContent =
    r.axes ? fmt(r.z) + " g" : "—";

  setPill(
    "#mpuBadge",

    r.dynamic >= settings.crit
      ? "bad"
      : r.dynamic >= settings.warn
        ? "warn"
        : "ok",

    r.dynamic >= settings.crit
      ? "HIGH"
      : r.dynamic >= settings.warn
        ? "MOVEMENT"
        : "NORMAL"
  );

  // SW-420
  $("#swValue").textContent =
    r.sw === null
      ? "—"
      : r.sw
        ? "HIGH (1)"
        : "LOW (0)";

  $("#swStatus").textContent =
    r.sw === null
      ? "No sw420 field"
      : r.sw
        ? "Vibration detected"
        : "No vibration detected";

  $("#swLogic").textContent =
    SETTINGS.sw420Active === 1
      ? "Active HIGH"
      : "Active LOW";

  setPill(
    "#swBadge",

    r.sw === null
      ? ""
      : r.sw
        ? "warn"
        : "ok",

    r.sw === null
      ? "NO DATA"
      : r.sw
        ? "TRIGGERED"
        : "NORMAL"
  );

  // LIVE DATA
  if ($("#rAcc")) {
    $("#rAcc").textContent =
      fmt(r.dynamic) + " g";
  }

  if ($("#rLvl")) {
    $("#rLvl").textContent =
      safe(r.vibration);
  }

  if ($("#rTotal")) {
    $("#rTotal").textContent =
      fmt(r.total) + " g";
  }

  if ($("#mpuStatus")) {
    $("#mpuStatus").textContent =
      r.axes
        ? "X/Y/Z acceleration received"
        : "Acceleration received";
  }

  if ($("#swLive")) {
    $("#swLive").textContent =
      r.sw === null
        ? "No SW-420 data"
        : r.sw
          ? "Triggered (1)"
          : "Not triggered (0)";
  }

  if ($("#piezoLive")) {
    $("#piezoLive").textContent =
      `Value ${safe(r.piezoValue)} · ` +
      `Peak ${safe(r.piezoPeak)} · ` +
      `Status ${safe(r.piezoStatus)}`;
  }

  // SENSOR DECISION
  setDecision(
    "Piezo",

    r.piezoTriggered
      ? "warn"
      : piezoSeen
        ? "ok"
        : "",

    r.piezoTriggered
      ? "Trigger"
      : piezoSeen
        ? "Normal"
        : "No data"
  );

  setDecision(
    "Mpu",

    r.dynamic >= settings.crit
      ? "bad"
      : r.dynamic >= settings.warn
        ? "warn"
        : "ok",

    r.dynamic >= settings.crit
      ? "High movement"
      : r.dynamic >= settings.warn
        ? "Movement"
        : "Normal"
  );

  setDecision(
    "Sw",

    r.sw
      ? "warn"
      : r.sw === false
        ? "ok"
        : "",

    r.sw
      ? "Vibration"
      : r.sw === false
        ? "No trigger"
        : "No data"
  );

  const overall = $("#overallDecision");

  if (overall) {
    overall.dataset.sev = severity;
    overall.textContent =
      "OVERALL: " + word;
  }

  if ($("#recent")) {
    $("#recent").textContent =
      severity === "normal"
        ? "No sensor trigger or significant movement detected."
        : "Sensor activity detected. Review individual sensor outputs.";
  }
}

/* =========================================
   EVENT HISTORY
========================================= */

function renderHistory() {
  const query =
    ($("#eventSearch")?.value || "").toLowerCase();

  const filter =
    $("#eventFilter")?.value || "";

  const rows = history.filter(event =>
    (!filter || event.level === filter) &&
    JSON.stringify(event).toLowerCase().includes(query)
  );

  if ($("#allEvents")) {
    $("#allEvents").innerHTML = rows.length
      ? rows.map(event => `
        <tr>
          <td>${escapeHtml(event.id)}</td>
          <td>${timeText(event.time)}</td>
          <td>${escapeHtml(event.location)}</td>
          <td>
            <span class="pill ${event.level}">
              ${escapeHtml(event.level)}
            </span>
          </td>
          <td>${escapeHtml(event.status)}</td>
        </tr>
      `).join("")
      : `
        <tr>
          <td colspan="5">No recorded events yet.</td>
        </tr>
      `;
  }

  const pending =
    history.filter(event => event.status === "Pending");

  if ($("#activeAlerts")) {
    $("#activeAlerts").innerHTML = pending.length
      ? pending.map(event => `
        <p>
          <b>
            ${escapeHtml(event.id)} ·
            ${escapeHtml(event.level.toUpperCase())}
          </b>
          <br>
          <small>
            ${timeText(event.time)} ·
            ${escapeHtml(event.location)}
          </small>
        </p>
      `).join("<hr>")
      : "No active alerts. Monitoring is standing by.";
  }

  if ($("#alertBadge")) {
    $("#alertBadge").hidden = !pending.length;
    $("#alertBadge").textContent = pending.length;
  }
}

/* =========================================
   EMERGENCY CONTACTS
========================================= */

function renderContacts() {
  if (!$("#contactList")) return;

  $("#contactList").innerHTML = contacts.length
    ? contacts.map((contact, index) => `
      <div class="contact">
        <div class="avatar">
          ${escapeHtml((contact.name || "?")[0])}
        </div>

        <p>
          <b>${escapeHtml(contact.name)}</b>
          <small>
            ${escapeHtml(contact.role)} ·
            ${escapeHtml(contact.org)}
          </small>
          <small>
            ${escapeHtml(contact.phone)} ·
            ${escapeHtml(contact.email)}
          </small>
        </p>

        <button class="btn" data-delete="${index}">
          Remove
        </button>
      </div>
    `).join("")
    : `
      <div class="empty">
        No emergency contacts registered.
      </div>
    `;

  document.querySelectorAll("[data-delete]").forEach(button => {
    button.onclick = () => {
      const index = Number(button.dataset.delete);

      if (confirm("Remove this emergency contact?")) {
        contacts.splice(index, 1);

        save("seismonex.contacts", contacts);

        renderContacts();
        toast("Contact removed");
      }
    };
  });
}

/* =========================================
   NAVIGATION
========================================= */

function navigate() {
  const requested = location.hash.slice(1);

  const page = pages[requested]
    ? requested
    : "dashboard";

  document.querySelectorAll(".page").forEach(element => {
    element.hidden = element.id !== page;
  });

  document.querySelectorAll("nav a").forEach(element => {
    element.classList.toggle(
      "on",
      element.hash === "#" + page
    );
  });

  if ($("#title")) {
    $("#title").textContent = pages[page][0];
  }

  if ($("#sub")) {
    $("#sub").textContent = pages[page][1];
  }

  if (page === "bmkg") {
    fetchUsgs(true);
  }
}

/* =========================================
   WORLD EARTHQUAKE UPDATE
========================================= */

function distanceKm(a, b) {
  const rad = value => value * Math.PI / 180;
  const earthRadius = 6371;

  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);

  const value =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) *
    Math.cos(rad(b.lat)) *
    Math.sin(dLon / 2) ** 2;

  return earthRadius *
    2 *
    Math.atan2(
      Math.sqrt(value),
      Math.sqrt(1 - value)
    );
}

function getInstallationCoords() {
  const lat = Number(settings.lat);
  const lon = Number(settings.lon);

  if (
    settings.lat === "" ||
    settings.lon === "" ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lon)
  ) {
    return null;
  }

  return { lat, lon };
}

function parseCoord(value) {
  if (value === undefined || value === null) {
    return NaN;
  }

  const text = String(value).trim().replace(",", ".");
  const match = text.match(/-?\d+(?:\.\d+)?/);

  if (!match) return NaN;

  let result = Number(match[0]);

  if (/\b(S|LS|South)\b/i.test(text)) {
    result = -Math.abs(result);
  }

  if (/\b(W|BB|Barat)\b/i.test(text)) {
    result = -Math.abs(result);
  }

  return result;
}

const USGS_ALL_DAY_URL = "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson";

/* =========================================
   USGS GLOBAL EARTHQUAKE FEED (EXTERNAL)
========================================= */

function normalizeUsgsFeature(feature) {
  const [lon, lat, depth] = feature?.geometry?.coordinates || [];

  return {
    magnitude: Number(feature?.properties?.mag),
    region: feature?.properties?.place || "Location not provided",
    time: Number(feature?.properties?.time),
    depth: Number.isFinite(Number(depth)) ? `${Number(depth).toFixed(1)} km` : "—",
    coords: Number.isFinite(Number(lat)) && Number.isFinite(Number(lon))
      ? { lat: Number(lat), lon: Number(lon) }
      : null,
    url: feature?.properties?.url || ""
  };
}

function formatUsgsTime(value) {
  return Number.isFinite(value)
    ? new Date(value).toLocaleString()
    : "Time not provided";
}

function showUsgsFetchError(message) {
  if ($("#usgsList")) {
    $("#usgsList").innerHTML = `
      <div class="empty">
        Unable to load external USGS earthquake data right now.
        <br>
        <a href="${USGS_ALL_DAY_URL}" target="_blank" rel="noopener">Open the official USGS GeoJSON feed</a>.
        <br>
        <small>${escapeHtml(message)}</small>
      </div>`;
  }

  if ($("#usgsSummary")) {
    $("#usgsSummary").textContent = "External USGS data temporarily unavailable.";
  }

  if ($("#bmkgPreview")) {
    $("#bmkgPreview").textContent = "External USGS data temporarily unavailable.";
  }
}

async function fetchUsgs(force = false) {
  if (!force && Date.now() - lastUsgsFetch < 55000) return;

  lastUsgsFetch = Date.now();

  if ($("#usgsList")) {
    $("#usgsList").innerHTML =
      `<div class="empty">Loading external USGS earthquake data…</div>`;
  }

  try {
    const response = await fetch(USGS_ALL_DAY_URL, { cache: "no-store" });

    if (!response.ok) {
      throw new Error("USGS returned HTTP " + response.status + ".");
    }

    const payload = await response.json();
    const earthquakes = (Array.isArray(payload?.features) ? payload.features : [])
      .map(normalizeUsgsFeature)
      .sort((a, b) => b.time - a.time);

    if (!earthquakes.length) {
      throw new Error("USGS returned no earthquake events.");
    }

    const latestEvent = earthquakes[0];
    const site = getInstallationCoords();

    if ($("#bmkgMagnitude")) {
      $("#bmkgMagnitude").textContent = Number.isFinite(latestEvent.magnitude)
        ? "M " + latestEvent.magnitude.toFixed(1)
        : "No latest event";
    }
    if ($("#bmkgRegion")) $("#bmkgRegion").textContent = latestEvent.region;
    if ($("#bmkgTime")) $("#bmkgTime").textContent = formatUsgsTime(latestEvent.time);
    if ($("#bmkgDepth")) $("#bmkgDepth").textContent = latestEvent.depth;
    if ($("#bmkgCoords")) {
      $("#bmkgCoords").textContent = latestEvent.coords
        ? `${latestEvent.coords.lat.toFixed(2)}, ${latestEvent.coords.lon.toFixed(2)}`
        : "—";
    }
    if ($("#bmkgDistance")) {
      $("#bmkgDistance").textContent = site && latestEvent.coords
        ? Math.round(distanceKm(site, latestEvent.coords)) + " km"
        : "Set location";
    }
    if ($("#bmkgPreview")) {
      $("#bmkgPreview").textContent = Number.isFinite(latestEvent.magnitude)
        ? `Latest USGS: M${latestEvent.magnitude.toFixed(1)} · ${latestEvent.region}`
        : "Latest USGS event unavailable";
    }

    if ($("#usgsSummary")) {
      $("#usgsSummary").textContent =
        `${payload.metadata?.count ?? earthquakes.length} worldwide events in the past day · external data only`;
    }

    if ($("#usgsList")) {
      $("#usgsList").innerHTML = earthquakes.slice(0, 15).map(quake => {
        const title = escapeHtml(quake.region);
        const location = quake.url
          ? `<a href="${escapeHtml(quake.url)}" target="_blank" rel="noopener">${title}</a>`
          : title;
        const coords = quake.coords
          ? ` · ${quake.coords.lat.toFixed(2)}, ${quake.coords.lon.toFixed(2)}`
          : "";

        return `
          <div class="quake-row">
            <div class="quake-mag">M ${Number.isFinite(quake.magnitude) ? quake.magnitude.toFixed(1) : "—"}</div>
            <div><b>${location}</b><small>${escapeHtml(formatUsgsTime(quake.time))}${coords}</small></div>
            <div class="quake-depth">Depth<br><b>${escapeHtml(quake.depth)}</b></div>
          </div>`;
      }).join("");
    }
  } catch (error) {
    console.error("USGS fetch error:", error);
    showUsgsFetchError(error.message);
  }
}

/* =========================================
   FIREBASE CONNECTION
========================================= */

async function connectFirebase() {
  const version = "10.14.1";

  const [
    appModule,
    authModule,
    databaseModule
  ] = await Promise.all([
    import(
      `https://www.gstatic.com/firebasejs/${version}/firebase-app.js`
    ),

    import(
      `https://www.gstatic.com/firebasejs/${version}/firebase-auth.js`
    ),

    import(
      `https://www.gstatic.com/firebasejs/${version}/firebase-database.js`
    )
  ]);

  const app =
    appModule.initializeApp(firebaseConfig);

  const auth =
    authModule.getAuth(app);

  const database =
    databaseModule.getDatabase(app);

  // Login
  $("#loginForm").onsubmit = async event => {
    event.preventDefault();

    const button = event.submitter;

    button.disabled = true;
    button.textContent = "Signing in…";

    try {
      await authModule.signInWithEmailAndPassword(
        auth,
        $("#email").value.trim(),
        $("#password").value
      );
    } catch (error) {
      $("#loginErr").textContent =
        "Sign-in failed: " +
        (error.code || error.message);
    } finally {
      button.disabled = false;
      button.textContent = "Sign in →";
    }
  };

  // Logout
  $("#logout").onclick = () => {
    authModule.signOut(auth);
  };

  // Firebase authentication state
  authModule.onAuthStateChanged(auth, user => {
    $("#login").hidden = !!user;
    $("#app").hidden = !user;

    if (!user) return;

    const sensorRef =
      databaseModule.ref(database, DB.live);

    databaseModule.onValue(
      sensorRef,

      snapshot => {
        const data = snapshot.val();

        if (!data || typeof data !== "object") {
          showBanner(
            "Waiting for sensor data at /" + DB.live
          );
          return;
        }

        processSensorData(data);
      },

      error => {
        showBanner(
          "Firebase error: " + error.message
        );
      }
    );
  });
}

/* =========================================
   THEME
========================================= */

function toggleTheme() {
  const dark =
    document.documentElement.dataset.theme === "dark";

  document.documentElement.dataset.theme =
    dark ? "light" : "dark";

  localStorage.setItem(
    "seismonex.theme",
    document.documentElement.dataset.theme
  );

  initCharts();
}

$("#themeToggle").onclick = toggleTheme;
$("#loginTheme").onclick = toggleTheme;

/* =========================================
   PASSWORD VISIBILITY
========================================= */

$("#showPassword").onclick = () => {
  const input = $("#password");

  input.type =
    input.type === "password"
      ? "text"
      : "password";

  $("#showPassword").textContent =
    input.type === "password"
      ? "Show"
      : "Hide";
};

/* =========================================
   CHART CONTROLS
========================================= */

$("#pause").onclick = () => {
  paused = !paused;

  $("#pause").textContent =
    paused
      ? "Resume chart"
      : "Pause chart";
};

/* =========================================
   HISTORY CONTROLS
========================================= */

$("#eventSearch").oninput = renderHistory;
$("#eventFilter").onchange = renderHistory;

$("#markRead").onclick = () => {
  history.forEach(event => {
    event.status = "Acknowledged";
  });

  save("seismonex.events", history);

  renderHistory();

  toast("Alerts acknowledged");
};

/* =========================================
   USGS REFRESH BUTTON
========================================= */

$("#usgsRefresh").onclick = () => {
  fetchUsgs(true);
};

/* =========================================
   CONTACT FORM
========================================= */

$("#addContact").onclick = () => {
  $("#contactDialog").showModal();
};

$("#contactForm").onsubmit = event => {
  event.preventDefault();

  contacts.push({
    name: $("#contactName").value,
    org: $("#contactOrg").value,
    role: $("#contactRole").value,
    phone: $("#contactPhone").value,
    email: $("#contactEmail").value
  });

  save("seismonex.contacts", contacts);

  $("#contactDialog").close();

  event.target.reset();

  renderContacts();

  toast("Contact saved");
};

/* =========================================
   SETTINGS FORM
========================================= */

$("#settingsForm").onsubmit = event => {
  event.preventDefault();

  settings = {
    ...settings,

    location: $("#settingLocation").value,
    lat: $("#settingLat").value,
    lon: $("#settingLon").value,

    warn: Number($("#settingWarn").value),
    crit: Number($("#settingCrit").value),

    notify: $("#notifyOn").checked
  };

  save("seismonex.settings", settings);

  renderSensors();

  fetchUsgs(true);

  toast("Settings saved");
};

/* =========================================
   LOAD SAVED SETTINGS
========================================= */

$("#settingLocation").value =
  settings.location || "";

$("#settingLat").value =
  settings.lat ?? "";

$("#settingLon").value =
  settings.lon ?? "";

$("#settingWarn").value =
  settings.warn;

$("#settingCrit").value =
  settings.crit;

$("#notifyOn").checked =
  settings.notify !== false;

/* =========================================
   NAVIGATION EVENTS
========================================= */

window.addEventListener(
  "hashchange",
  navigate
);

/* =========================================
   INITIALIZE APPLICATION
========================================= */

initCharts();

navigate();

renderSensors();
renderHistory();
renderContacts();

/* =========================================
   CLOCK
========================================= */

function updateClock() {
  if ($("#clock")) {
    $("#clock").textContent =
      new Date().toLocaleString([], {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit"
      });
  }
}

updateClock();

setInterval(updateClock, 1000);

/* =========================================
   SENSOR DISPLAY REFRESH
========================================= */

setInterval(renderSensors, 1000);

/* =========================================
   USGS AUTO REFRESH
========================================= */

fetchUsgs(true);

setInterval(() => {
  fetchUsgs(false);
}, 60000);

/* =========================================
   START FIREBASE
========================================= */

connectFirebase().catch(error => {
  console.error(
    "Firebase initialization error:",
    error
  );

  $("#login").hidden = false;

  $("#loginErr").textContent =
    "Could not initialize Firebase. Check your connection and configuration.";
});
