import { deleteEntry, getAllEntries, newId, putEntry, replaceAll } from "./db.js";
import { icon, TYPE_META } from "./icons.js";

const THEME_KEY = "idea-dump-theme";
const HIDE_USED_KEY = "idea-dump-hide-used";

const state = {
  tab: "home",
  entries: [],
  query: "",
  searchType: "all",
  searchTag: "",
  prepType: "all",
  prepTag: "",
  hideUsed: localStorage.getItem(HIDE_USED_KEY) === "1",
  selected: new Set(),
  editingId: null,
  captureType: "idea",
  pendingDeleteId: null,
  confirmMode: "delete",
  helpFrom: "settings",
};

const $ = (id) => document.getElementById(id);

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function haptic() {
  try {
    navigator.vibrate?.(8);
  } catch {
    /* iOS ignores this */
  }
}

function toast(message) {
  const el = $("toast");
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove("show"), 1800);
}

function currentTheme() {
  return document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
}

function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  localStorage.setItem(THEME_KEY, theme);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", theme === "light" ? "#ffffff" : "#000000");
  $("themeBtn").innerHTML = icon(theme === "light" ? "moon" : "sun", 20);
  $("themeLabel").textContent = theme === "light" ? "Default white" : "Lights out";
  $("themeSwitch").setAttribute("aria-checked", theme === "dark" ? "true" : "false");
}

function dubaiParts(iso) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Dubai",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date(iso));
  const get = (type) => parts.find((p) => p.type === type)?.value || "";
  return {
    date: `${get("day")}-${get("month")}-${get("year")}`,
    time: `${get("hour")}:${get("minute")}`,
  };
}

function formatDubai(iso) {
  const { date, time } = dubaiParts(iso);
  return `${date} ${time}`;
}

function relativeTime(iso) {
  const then = new Date(iso).getTime();
  const delta = Math.max(0, Date.now() - then);
  const sec = Math.floor(delta / 1000);
  if (sec < 45) return "now";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  const day = Math.floor(hr / 24);
  if (day < 7) return `${day}d`;
  return dubaiParts(iso).date;
}

const TRACKING_PARAMS = new Set([
  "s",
  "t",
  "ref",
  "ref_src",
  "ref_url",
  "igsh",
  "igshid",
  "fbclid",
  "gclid",
  "si",
  "feature",
  "twclid",
  "mc_cid",
  "mc_eid",
  "mibextid",
]);

function stripTracking(url) {
  for (const key of [...url.searchParams.keys()]) {
    const lower = key.toLowerCase();
    if (TRACKING_PARAMS.has(lower) || lower.startsWith("utm_")) url.searchParams.delete(key);
  }
  if (![...url.searchParams.keys()].length) url.search = "";
  return url;
}

function normalizeLink(raw) {
  const value = String(raw || "").trim();
  if (!value) return "";
  const withProto = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  try {
    const url = new URL(withProto);
    if (url.protocol === "http:" || url.protocol === "https:") return stripTracking(url).href;
  } catch {
    return "";
  }
  return "";
}

function linksMatch(a, b) {
  const left = normalizeLink(a);
  const right = normalizeLink(b);
  if (left && right) return left === right;
  return String(a || "").trim() === String(b || "").trim() && Boolean(String(a || "").trim());
}

function noteFromEntry(text, link) {
  const note = String(text || "").trim();
  if (!note) return "";
  if (link && (linksMatch(note, link) || looksLikeUrl(note) && linksMatch(note, link))) return "";
  if (!link && looksLikeUrl(note) && extractHttpUrl(note) === note) return "";
  const extracted = extractHttpUrl(note);
  if (link && extracted && note === extracted && linksMatch(extracted, link)) return "";
  return note;
}

function tidyEntry(entry) {
  const link = normalizeLink(entry.link || "");
  const text = noteFromEntry(entry.text, link || entry.link);
  return { ...entry, link, text };
}

function decodeParam(value) {
  let current = String(value ?? "");
  for (let i = 0; i < 10; i += 1) {
    const encoded = /%[0-9A-Fa-f]{2}/.test(current);
    if (!encoded) break;
    try {
      const next = decodeURIComponent(current.replace(/\+/g, "%20"));
      if (next === current) break;
      current = next;
    } catch {
      break;
    }
  }
  return current;
}

function firstHttpUrl(...values) {
  for (const value of values) {
    const decoded = decodeParam(value).trim();
    if (!decoded) continue;
    const extracted = extractHttpUrl(decoded);
    if (extracted) return extracted;
    if (looksLikeUrl(decoded)) return decoded;
  }
  return "";
}

function queryValue(search, name) {
  const decoded = decodeParam(String(search || "").replace(/^\?/, ""));
  const match = decoded.match(new RegExp(`(?:^|&)${name}=([^&]*)`, "i"));
  return match ? decodeParam(match[1]) : "";
}

function readCaptureQuery() {
  const rawSearch = location.search || "";
  const decodedSearch = decodeParam(rawSearch.replace(/^\?/, ""));
  const params = new URLSearchParams(decodedSearch);
  const type = decodeParam(params.get("type") || queryValue(rawSearch, "type")).toLowerCase();
  const text = decodeParam(params.get("text") || params.get("title") || queryValue(rawSearch, "text") || queryValue(rawSearch, "title"));
  const tags = decodeParam(params.get("tags") || queryValue(rawSearch, "tags"));
  const named = [
    params.get("url"),
    params.get("link"),
    params.get("u"),
    queryValue(rawSearch, "url"),
    queryValue(rawSearch, "link"),
    queryValue(rawSearch, "u"),
    text,
    decodedSearch,
  ];
  let link = firstHttpUrl(...named);
  if (!link) link = decodeParam(params.get("url") || params.get("link") || params.get("u") || "");
  return {
    type,
    text,
    link,
    tags,
    autosave: params.get("save") === "1" || queryValue(rawSearch, "save") === "1",
  };
}

function extractHttpUrl(text) {
  const match = String(text || "").match(/https?:\/\/[^\s<>"']+/i);
  if (!match) return "";
  return match[0].replace(/[),.;!?]+$/g, "");
}

function looksLikeUrl(value) {
  const trimmed = String(value || "").trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const url = new URL(candidate);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    return url.hostname.includes(".") || url.hostname === "localhost";
  } catch {
    return false;
  }
}

function clipboardPlainText(raw) {
  return String(raw || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .join("\n");
}

function linkFromClipboard(raw) {
  const text = clipboardPlainText(raw);
  const extracted = extractHttpUrl(text);
  if (extracted) return extracted;
  const trimmed = text.trim();
  return looksLikeUrl(trimmed) ? trimmed : "";
}

async function readClipboardText() {
  const chunks = [];
  if (navigator.clipboard?.read) {
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        for (const type of ["text/uri-list", "text/plain"]) {
          if (!item.types?.includes(type)) continue;
          try {
            const blob = await item.getType(type);
            const text = clipboardPlainText(await blob.text());
            if (text) chunks.push(text);
          } catch {
            /* iOS may deny one clipboard type */
          }
        }
      }
    } catch {
      /* Fall through to readText */
    }
  }
  if (!chunks.length) {
    try {
      const text = clipboardPlainText(await navigator.clipboard.readText());
      if (text) chunks.push(text);
    } catch {
      /* Permission or empty iOS clipboard */
    }
  }
  return chunks.join("\n");
}

function promptLongPressPaste() {
  $("captureLink").focus();
  toast("Long-press to paste");
}

function parseTags(raw) {
  return String(raw || "")
    .split(",")
    .map((t) => t.trim().replace(/^#/, ""))
    .filter(Boolean)
    .filter((tag, i, arr) => arr.findIndex((x) => x.toLowerCase() === tag.toLowerCase()) === i);
}

function allTags() {
  const counts = new Map();
  for (const entry of state.entries) {
    for (const tag of entry.tags || []) {
      const key = tag.toLowerCase();
      const prev = counts.get(key) || { tag, n: 0 };
      prev.n += 1;
      counts.set(key, prev);
    }
  }
  return [...counts.values()].sort((a, b) => b.n - a.n || a.tag.localeCompare(b.tag));
}

function matchesFilters(entry, { type, tag, useSearch }) {
  if (type !== "all" && entry.type !== type) return false;
  if (tag && !(entry.tags || []).some((t) => t.toLowerCase() === tag.toLowerCase())) {
    return false;
  }
  if (state.hideUsed && entry.used) return false;
  if (useSearch && state.query) {
    const hay = `${entry.text} ${entry.link} ${(entry.tags || []).join(" ")} ${entry.type}`.toLowerCase();
    if (!hay.includes(state.query.toLowerCase())) return false;
  }
  return true;
}

function visibleEntries(kind) {
  if (kind === "home") return state.entries.filter((e) => !(state.hideUsed && e.used));
  if (kind === "search") {
    return state.entries.filter((e) =>
      matchesFilters(e, { type: state.searchType, tag: state.searchTag, useSearch: true })
    );
  }
  return state.entries.filter((e) =>
    matchesFilters(e, { type: state.prepType, tag: state.prepTag, useSearch: false })
  );
}

function hostOf(link) {
  try {
    return new URL(link).hostname.replace(/^www\./, "");
  } catch {
    return link;
  }
}

function xPostInfo(link) {
  try {
    const url = new URL(link);
    const host = url.hostname.replace(/^www\./, "").replace(/^mobile\./, "");
    if (host !== "x.com" && host !== "twitter.com") return null;
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts.length >= 3 && parts[1] === "status" && /^\d+$/.test(parts[2]) && parts[0] !== "i") {
      return { handle: parts[0], id: parts[2], host: "x.com" };
    }
    if (parts[0] === "i" && parts[1] === "status" && parts[2]) {
      return { handle: "", id: parts[2], host: "x.com" };
    }
    return { handle: parts[0] && parts[0] !== "i" ? parts[0] : "", id: "", host: "x.com" };
  } catch {
    return null;
  }
}

function shortLinkDisplay(link) {
  const x = xPostInfo(link);
  if (x?.handle && x.id) return `x.com/${x.handle}/status/…`;
  if (x?.handle) return `x.com/${x.handle}`;
  try {
    const url = new URL(normalizeLink(link) || link);
    const host = url.hostname.replace(/^www\./, "");
    const path = url.pathname.replace(/\/$/, "");
    if (!path) return host;
    const short = path.length > 28 ? `${path.slice(0, 26)}…` : path;
    return `${host}${short}`;
  } catch {
    return link;
  }
}

function linkCardTitle(link) {
  const x = xPostInfo(link);
  if (x?.handle) return `@${x.handle}`;
  return hostOf(normalizeLink(link) || link);
}

function xLogo(size = 18) {
  return `<svg class="x-logo" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>`;
}

function linkGlyph(link) {
  if (xPostInfo(link)) {
    return `<span class="link-glyph x">${xLogo(16)}</span>`;
  }
  const host = hostOf(normalizeLink(link) || link);
  return `<span class="link-glyph">
    <img class="link-favicon" src="https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&amp;sz=64" alt="" width="18" height="18" />
    ${icon("link", 16)}
  </span>`;
}

function renderLinkCard(link) {
  const href = normalizeLink(link) || link;
  return `<a class="link-card" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">
    ${linkGlyph(href)}
    <span class="link-copy">
      <span class="link-title">${escapeHtml(linkCardTitle(href))}</span>
      <span class="link-sub">${escapeHtml(shortLinkDisplay(href))}</span>
    </span>
  </a>`;
}

function renderPost(entry, { selectable = false } = {}) {
  const meta = TYPE_META[entry.type] || TYPE_META.idea;
  const selected = state.selected.has(entry.id);
  const note = noteFromEntry(entry.text, entry.link);
  const body = note
    ? `<p class="post-text">${escapeHtml(note)}</p>`
    : `<p class="post-text muted">No note yet</p>`;
  const link = entry.link ? renderLinkCard(entry.link) : "";
  const tags = (entry.tags || []).length
    ? `<div class="tags">${entry.tags.map((t) => `<span class="tag">#${escapeHtml(t)}</span>`).join("")}</div>`
    : "";
  const select = selectable
    ? `<span class="select-box">${icon("check", 14)}</span>`
    : "";
  return `<article class="post ${entry.used ? "used" : ""} ${selected ? "selected" : ""}" data-id="${escapeHtml(entry.id)}">
    ${select}
    <div class="avatar ${escapeHtml(entry.type)}">${icon(meta.icon, 18)}</div>
    <div class="post-main">
      <div class="post-meta">
        <strong>${escapeHtml(meta.label)}</strong>
        <span class="dot">·</span>
        <span>${escapeHtml(relativeTime(entry.createdAt))}</span>
        ${entry.used ? `<span class="used-badge">Used</span>` : ""}
        <span class="grow"></span>
        <button class="more-btn" data-more="1" aria-label="More">${icon("ellipsis", 18)}</button>
      </div>
      ${body}
      ${link}
      ${tags}
      <span class="post-date">${escapeHtml(formatDubai(entry.createdAt))} GST</span>
    </div>
  </article>`;
}

function emptyState(title, body) {
  return `<div class="empty"><h2>${escapeHtml(title)}</h2><p>${escapeHtml(body)}</p></div>`;
}

function renderFilters(targetId, kind) {
  const tags = allTags();
  const typeFilter = kind === "prep" ? state.prepType : state.searchType;
  const tagFilter = kind === "prep" ? state.prepTag : state.searchTag;
  const types = [
    ["all", "All"],
    ["idea", "Idea"],
    ["like", "Like"],
    ["dislike", "Dislike"],
  ];
  const typeChips = types
    .map(
      ([id, label]) =>
        `<button class="chip ${typeFilter === id ? "active" : ""}" data-type="${id}">${label}</button>`
    )
    .join("");
  const tagChips = tags
    .slice(0, 12)
    .map(
      ({ tag }) =>
        `<button class="chip ${tagFilter.toLowerCase() === tag.toLowerCase() ? "active" : ""}" data-tag="${escapeHtml(tag)}">#${escapeHtml(tag)}</button>`
    )
    .join("");
  const usedChip = `<button class="chip ${state.hideUsed ? "active" : ""}" data-hide-used="1">${state.hideUsed ? "Hiding used" : "Hide used"}</button>`;
  $(targetId).innerHTML = `${typeChips}${usedChip}${tagChips}`;
}

function renderTimelines() {
  const home = visibleEntries("home");
  $("homeTimeline").innerHTML = home.length
    ? home.map((e) => renderPost(e)).join("")
    : emptyState("Dump the first one", "Tap Idea, Like, or Dislike. It stays on this phone.");

  const search = visibleEntries("search");
  $("searchTimeline").innerHTML = search.length
    ? search.map((e) => renderPost(e)).join("")
    : emptyState("No matches", "Try another word, type, or tag.");

  const prep = visibleEntries("prep");
  $("prepTimeline").innerHTML = prep.length
    ? prep.map((e) => renderPost(e, { selectable: true })).join("")
    : emptyState("Nothing to prep", "Capture a few dumps, then come back to write posts.");

  $("selectedCount").textContent = `${state.selected.size} selected`;
  renderFilters("searchFilters", "search");
  renderFilters("prepFilters", "prep");
}

function setTab(tab) {
  state.tab = tab;
  const titles = { home: "Home", search: "Search", prep: "Post prep", settings: "Settings", help: "Help" };
  $("pageTitle").textContent = titles[tab] || "Idea Dump";
  document.querySelectorAll(".view").forEach((view) => {
    view.classList.toggle("hidden", view.dataset.view !== tab);
  });
  document.querySelectorAll(".tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tab);
  });
  $("backBtn").classList.toggle("hidden", tab !== "help");
  $("fab").classList.toggle("hidden", tab === "help" || tab === "prep");
  if (tab !== "help") window.scrollTo(0, 0);
}

function openOverlay() {
  $("toast").classList.remove("show");
  $("overlay").classList.add("open");
  document.body.style.overflow = "hidden";
}

function closeSheets() {
  ["typeSheet", "captureSheet", "confirmSheet", "actionSheet"].forEach((id) => $(id).classList.remove("open"));
  $("overlay").classList.remove("open");
  document.body.style.overflow = "";
}

function openActionSheet(entry) {
  state.actionId = entry.id;
  const meta = TYPE_META[entry.type] || TYPE_META.idea;
  $("actionTitle").textContent = meta.label;
  $("actionDate").textContent = `${formatDubai(entry.createdAt)} Dubai`;
  $("actionUsed").textContent = entry.used ? "Mark as unused" : "Mark as used";
  $("actionEdit").textContent = "Edit";
  $("actionDelete").textContent = "Delete";
  closeSheets();
  openOverlay();
  $("actionSheet").classList.add("open");
}

function openTypeSheet() {
  haptic();
  closeSheets();
  openOverlay();
  $("typeSheet").classList.add("open");
}

function fillTypeSwitch() {
  $("typeSwitch").innerHTML = ["idea", "like", "dislike"]
    .map(
      (type) =>
        `<button type="button" data-type="${type}" class="${state.captureType === type ? "active" : ""}">${TYPE_META[type].label}</button>`
    )
    .join("");
}

function renderTagSuggest() {
  const current = parseTags($("captureTags").value).map((t) => t.toLowerCase());
  const typed = $("captureTags").value.split(",").pop().trim().replace(/^#/, "").toLowerCase();
  const suggestions = allTags()
    .filter(({ tag }) => !current.includes(tag.toLowerCase()))
    .filter(({ tag }) => !typed || tag.toLowerCase().includes(typed))
    .slice(0, 8);
  $("tagSuggest").innerHTML = suggestions
    .map(({ tag }) => `<button type="button" data-tag="${escapeHtml(tag)}">#${escapeHtml(tag)}</button>`)
    .join("");
}

function openCapture({ type = "idea", text = "", link = "", tags = "", editingId = null } = {}) {
  haptic();
  state.captureType = TYPE_META[type] ? type : "idea";
  state.editingId = editingId;
  $("captureTitle").textContent = editingId ? `Edit ${TYPE_META[state.captureType].label}` : TYPE_META[state.captureType].label;
  $("saveCapture").textContent = editingId ? "Save" : "Save";
  const cleanedLink = normalizeLink(link) || String(link || "").trim();
  $("captureText").value = noteFromEntry(text, cleanedLink || link);
  $("captureLink").value = cleanedLink;
  $("captureTags").value = Array.isArray(tags) ? tags.join(", ") : tags;
  fillTypeSwitch();
  renderTagSuggest();
  closeSheets();
  openOverlay();
  $("captureSheet").classList.add("open");
  const fillLink = () => {
    $("captureLink").value = cleanedLink;
  };
  fillLink();
  requestAnimationFrame(fillLink);
  setTimeout(fillLink, 0);
  setTimeout(() => $("captureText").focus(), 280);
}

async function saveCapture() {
  const link = normalizeLink($("captureLink").value);
  const text = noteFromEntry($("captureText").value, link);
  const tags = parseTags($("captureTags").value);
  if (!text && !link) {
    toast("Add a note or a link");
    return;
  }
  const now = new Date().toISOString();
  if (state.editingId) {
    const existing = state.entries.find((e) => e.id === state.editingId);
    if (!existing) return;
    const updated = {
      ...existing,
      type: state.captureType,
      text,
      link,
      tags,
      updatedAt: now,
    };
    await putEntry(updated);
    toast("Updated");
  } else {
    await putEntry({
      id: newId(),
      type: state.captureType,
      text,
      link,
      tags,
      createdAt: now,
      updatedAt: now,
      used: false,
    });
    toast(`Saved to ${TYPE_META[state.captureType].label}`);
  }
  closeSheets();
  await refresh();
}

function openConfirm({ title, text, ok, mode, id = null }) {
  state.confirmMode = mode;
  state.pendingDeleteId = id;
  $("confirmTitle").textContent = title;
  $("confirmText").textContent = text;
  $("confirmOk").textContent = ok;
  $("confirmOk").classList.toggle("danger", mode === "delete");
  $("confirmOk").classList.toggle("primary", mode !== "delete");
  closeSheets();
  openOverlay();
  $("confirmSheet").classList.add("open");
}

async function refresh() {
  const rows = await getAllEntries();
  const next = [];
  for (const entry of rows) {
    const tidy = tidyEntry(entry);
    if (tidy.link !== entry.link || tidy.text !== entry.text) await putEntry(tidy);
    next.push(tidy);
  }
  state.entries = next;
  renderTimelines();
}

function downloadBlob(filename, blob) {
  const file = new File([blob], filename, { type: blob.type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    navigator.share({ files: [file], title: filename }).catch(() => fallbackDownload(filename, blob));
    return;
  }
  fallbackDownload(filename, blob);
}

function fallbackDownload(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportPayload() {
  return {
    app: "Idea Dump",
    version: 1,
    exportedAt: new Date().toISOString(),
    entries: state.entries,
  };
}

function toMarkdown() {
  const groups = { idea: [], like: [], dislike: [] };
  for (const entry of state.entries) groups[entry.type]?.push(entry);
  const lines = ["# Idea Dump", "", `Exported ${formatDubai(new Date().toISOString())} Dubai`, ""];
  for (const type of ["idea", "like", "dislike"]) {
    lines.push(`## ${TYPE_META[type].label}s`, "");
    if (!groups[type].length) {
      lines.push("_None_", "");
      continue;
    }
    for (const entry of groups[type]) {
      lines.push(`- ${entry.text || "(link only)"}`);
      if (entry.link) lines.push(`  - Link: ${entry.link}`);
      if (entry.tags?.length) lines.push(`  - Tags: ${entry.tags.join(", ")}`);
      lines.push(`  - ${formatDubai(entry.createdAt)} Dubai${entry.used ? " · used" : ""}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

function prepText(entries) {
  const groups = { idea: [], like: [], dislike: [] };
  for (const entry of entries) groups[entry.type]?.push(entry);
  const lines = ["Idea Dump — post prep", `${entries.length} ${entries.length === 1 ? "entry" : "entries"}`, ""];
  for (const type of ["idea", "like", "dislike"]) {
    if (!groups[type].length) continue;
    lines.push(TYPE_META[type].label.toUpperCase() + "S");
    for (const entry of groups[type]) {
      lines.push(`- ${entry.text || "(no text)"}`);
      if (entry.link) lines.push(`  Link: ${entry.link}`);
      if (entry.tags?.length) lines.push(`  Tags: ${entry.tags.join(", ")}`);
      lines.push(`  Captured: ${formatDubai(entry.createdAt)} Dubai`);
    }
    lines.push("");
  }
  lines.push("---");
  lines.push(
    "Turn these likes, dislikes and ideas into witty, never-hateful X post ideas in my voice. Keep them short enough to post. Do not invent facts I did not give you. Give me 8 options I can paste."
  );
  return lines.join("\n");
}

async function copyPrep() {
  const chosen = state.entries.filter((e) => state.selected.has(e.id));
  if (!chosen.length) {
    toast("Select at least one dump");
    return;
  }
  const text = prepText(chosen);
  try {
    await navigator.clipboard.writeText(text);
    toast("Copied. Paste into any AI.");
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    document.body.appendChild(area);
    area.select();
    document.execCommand("copy");
    area.remove();
    toast("Copied. Paste into any AI.");
  }
}

function normalizeImported(raw) {
  const list = Array.isArray(raw) ? raw : raw?.entries;
  if (!Array.isArray(list)) throw new Error("JSON must be an array or an Idea Dump backup.");
  return list.map((item, index) => {
    const type = TYPE_META[item.type] ? item.type : null;
    if (!type) throw new Error(`Entry ${index + 1} is missing a valid type.`);
    const createdAt = item.createdAt && !Number.isNaN(Date.parse(item.createdAt)) ? item.createdAt : new Date().toISOString();
    return {
      id: item.id || newId(),
      type,
      text: noteFromEntry(item.text || "", item.link || item.url || ""),
      link: normalizeLink(item.link || item.url || ""),
      tags: Array.isArray(item.tags) ? item.tags.map(String) : parseTags(item.tags || ""),
      createdAt,
      updatedAt: item.updatedAt || createdAt,
      used: Boolean(item.used),
    };
  });
}

const PAGES_URL = "https://ludayne.github.io/idea-dump/";

function renderHelp() {
  $("helpArticle").innerHTML = `
    <p class="note">Save a post from X with Copy Link, then paste it into Idea Dump. Use the Home Screen app, not a Safari tab: iOS keeps those two stores separate.</p>
    <h2>Save a post</h2>
    <ol>
      <li>In X, tap Share, then <strong>Copy Link</strong>.</li>
      <li>Open Idea Dump from the Home Screen.</li>
      <li>Tap <strong>+</strong>, then pick Idea, Like, or Dislike.</li>
      <li>Tap <strong>Paste</strong> beside Link. iPhone may show a Paste bubble; tap it.</li>
      <li>Add a note if you want, then tap Save.</li>
    </ol>
    <p class="note">Idea Dump lives at <code class="url-box">${escapeHtml(PAGES_URL)}</code></p>
    <h2>Add Idea Dump to the Home Screen</h2>
    <ol>
      <li>Open <strong>${escapeHtml(PAGES_URL)}</strong> in Safari.</li>
      <li>Tap Share, then <strong>Add to Home Screen</strong>.</li>
      <li>Tap Add. Open Idea Dump from the new icon so it runs full screen.</li>
    </ol>
  `;
}

function paintChrome() {
  $("backBtn").innerHTML = icon("chevron-left", 22);
  $("closeTypeSheet").innerHTML = icon("x", 18);
  $("closeActionSheet").innerHTML = icon("x", 18);
  $("fab").innerHTML = icon("plus", 26);
  document.querySelector('.tab[data-tab="home"] .tab-icon').innerHTML = icon("home", 24);
  document.querySelector('.tab[data-tab="search"] .tab-icon').innerHTML = icon("search", 24);
  document.querySelector('.tab[data-tab="prep"] .tab-icon').innerHTML = icon("sparkles", 24);
  document.querySelector('.tab[data-tab="settings"] .tab-icon').innerHTML = icon("settings", 24);
  document.querySelector(".search-icon").innerHTML = icon("search", 18);
  document.querySelectorAll(".capture-tile").forEach((btn) => {
    const type = btn.dataset.capture;
    btn.querySelector(".tile-icon").innerHTML = icon(TYPE_META[type].icon, 18);
  });
  document.querySelectorAll(".type-choice").forEach((btn) => {
    const type = btn.dataset.capture;
    btn.querySelector(".avatar").innerHTML = icon(TYPE_META[type].icon, 20);
  });
  document.querySelectorAll(".settings-icon").forEach((el) => {
    el.innerHTML = icon(el.dataset.icon, 18);
  });
  document.querySelectorAll(".chevron").forEach((el) => {
    el.innerHTML = icon("chevron-right", 18);
  });
}

async function handleCaptureUrl() {
  const captured = readCaptureQuery();
  const type = captured.type;
  let text = captured.text;
  let link = captured.link;
  const tags = captured.tags;
  if (!link.trim()) {
    const fromText = firstHttpUrl(text);
    if (fromText) link = fromText;
  }
  link = normalizeLink(link) || link;
  text = noteFromEntry(text, link);
  const autosave = captured.autosave;
  if (!type && !text && !link) return;
  history.replaceState({}, "", location.pathname);
  if (autosave && TYPE_META[type] && (text.trim() || link.trim())) {
    const now = new Date().toISOString();
    await putEntry({
      id: newId(),
      type,
      text: text.trim(),
      link: normalizeLink(link),
      tags: parseTags(tags),
      createdAt: now,
      updatedAt: now,
      used: false,
    });
    await refresh();
    toast(`Saved to ${TYPE_META[type].label}`);
    return;
  }
  const openFilled = () => {
    if (TYPE_META[type]) {
      openCapture({ type, text, link, tags });
    } else {
      openTypeSheet();
      state._pendingShare = { text, link, tags };
    }
  };
  openFilled();
  requestAnimationFrame(() => {
    if (TYPE_META[type] && $("captureSheet").classList.contains("open") && link) {
      $("captureLink").value = normalizeLink(link) || link;
    }
  });
}

function bind() {
  document.addEventListener(
    "error",
    (event) => {
      const img = event.target;
      if (img?.classList?.contains("link-favicon")) img.dataset.failed = "1";
    },
    true
  );
  $("themeBtn").addEventListener("click", () => applyTheme(currentTheme() === "dark" ? "light" : "dark"));
  $("themeSwitch").addEventListener("click", () => applyTheme(currentTheme() === "dark" ? "light" : "dark"));
  $("fab").addEventListener("click", openTypeSheet);
  $("closeTypeSheet").addEventListener("click", closeSheets);
  $("closeActionSheet").addEventListener("click", closeSheets);
  $("actionUsed").addEventListener("click", async () => {
    const entry = state.entries.find((e) => e.id === state.actionId);
    if (!entry) return;
    await putEntry({ ...entry, used: !entry.used, updatedAt: new Date().toISOString() });
    closeSheets();
    await refresh();
  });
  $("actionEdit").addEventListener("click", () => {
    const entry = state.entries.find((e) => e.id === state.actionId);
    if (!entry) return;
    openCapture({
      type: entry.type,
      text: noteFromEntry(entry.text, entry.link),
      link: normalizeLink(entry.link) || entry.link,
      tags: entry.tags,
      editingId: entry.id,
    });
  });
  $("actionDelete").addEventListener("click", () => {
    openConfirm({
      title: "Delete this dump?",
      text: "This stays gone. Export a backup first if you might want it later.",
      ok: "Delete",
      mode: "delete",
      id: state.actionId,
    });
  });
  $("overlay").addEventListener("click", closeSheets);
  $("cancelCapture").addEventListener("click", closeSheets);
  $("saveCapture").addEventListener("click", saveCapture);
  $("pasteLinkBtn").addEventListener("click", async () => {
    const raw = await readClipboardText();
    const link = linkFromClipboard(raw);
    if (!link) {
      promptLongPressPaste();
      return;
    }
    $("captureLink").value = normalizeLink(link) || link;
  });
  $("confirmCancel").addEventListener("click", closeSheets);

  document.querySelectorAll("[data-capture]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const pending = state._pendingShare || {};
      state._pendingShare = null;
      openCapture({ type: btn.dataset.capture, ...pending });
    });
  });

  $("typeSwitch").addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-type]");
    if (!btn) return;
    state.captureType = btn.dataset.type;
    $("captureTitle").textContent = state.editingId
      ? `Edit ${TYPE_META[state.captureType].label}`
      : TYPE_META[state.captureType].label;
    fillTypeSwitch();
  });

  $("captureTags").addEventListener("input", renderTagSuggest);
  $("tagSuggest").addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-tag]");
    if (!btn) return;
    const tags = parseTags($("captureTags").value);
    const typed = $("captureTags").value;
    const parts = typed.split(",");
    if (typed.trim() && !typed.trim().endsWith(",")) parts.pop();
    const next = parseTags([...parts, btn.dataset.tag].join(","));
    $("captureTags").value = next.join(", ");
    renderTagSuggest();
    $("captureTags").focus();
  });

  document.querySelectorAll(".tab").forEach((btn) => {
    btn.addEventListener("click", () => setTab(btn.dataset.tab));
  });

  $("backBtn").addEventListener("click", () => setTab(state.helpFrom || "settings"));
  $("openHelpBtn").addEventListener("click", () => {
    state.helpFrom = "settings";
    renderHelp();
    setTab("help");
  });

  $("searchInput").addEventListener("input", (event) => {
    state.query = event.target.value;
    renderTimelines();
  });

  function onFilterClick(kind, event) {
    const typeBtn = event.target.closest("[data-type]");
    const tagBtn = event.target.closest("[data-tag]");
    const usedBtn = event.target.closest("[data-hide-used]");
    const typeKey = kind === "prep" ? "prepType" : "searchType";
    const tagKey = kind === "prep" ? "prepTag" : "searchTag";
    if (typeBtn) state[typeKey] = typeBtn.dataset.type;
    if (tagBtn) {
      state[tagKey] = state[tagKey].toLowerCase() === tagBtn.dataset.tag.toLowerCase() ? "" : tagBtn.dataset.tag;
    }
    if (usedBtn) {
      state.hideUsed = !state.hideUsed;
      localStorage.setItem(HIDE_USED_KEY, state.hideUsed ? "1" : "0");
    }
    renderTimelines();
  }
  $("searchFilters").addEventListener("click", (event) => onFilterClick("search", event));
  $("prepFilters").addEventListener("click", (event) => onFilterClick("prep", event));

  document.querySelector(".views").addEventListener("click", async (event) => {
    const post = event.target.closest(".post");
    if (!post) return;
    const id = post.dataset.id;
    const entry = state.entries.find((e) => e.id === id);
    if (!entry) return;
    if (event.target.closest("[data-more]")) {
      openActionSheet(entry);
      return;
    }
    if (event.target.closest("a")) return;
    if (state.tab === "prep") {
      if (state.selected.has(id)) state.selected.delete(id);
      else state.selected.add(id);
      renderTimelines();
    }
  });

  $("selectAllBtn").addEventListener("click", () => {
    const ids = visibleEntries("prep").map((e) => e.id);
    const allSelected = ids.length && ids.every((id) => state.selected.has(id));
    if (allSelected) ids.forEach((id) => state.selected.delete(id));
    else ids.forEach((id) => state.selected.add(id));
    $("selectAllBtn").textContent = allSelected ? "Select all" : "Clear";
    renderTimelines();
  });

  $("copyPrepBtn").addEventListener("click", copyPrep);
  $("markUsedBtn").addEventListener("click", async () => {
    const ids = [...state.selected];
    if (!ids.length) {
      toast("Select at least one dump");
      return;
    }
    for (const id of ids) {
      const entry = state.entries.find((e) => e.id === id);
      if (entry) await putEntry({ ...entry, used: true, updatedAt: new Date().toISOString() });
    }
    state.selected.clear();
    await refresh();
    toast("Marked as used");
  });

  $("confirmOk").addEventListener("click", async () => {
    if (state.confirmMode === "delete" && state.pendingDeleteId) {
      await deleteEntry(state.pendingDeleteId);
      state.selected.delete(state.pendingDeleteId);
      closeSheets();
      await refresh();
      toast("Deleted");
    }
    if (state.confirmMode === "import" && state._importEntries) {
      await replaceAll(state._importEntries);
      state._importEntries = null;
      closeSheets();
      await refresh();
      toast("Backup restored");
    }
  });

  $("exportJsonBtn").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(exportPayload(), null, 2)], { type: "application/json" });
    downloadBlob("idea-dump-backup.json", blob);
  });
  $("exportMdBtn").addEventListener("click", () => {
    const blob = new Blob([toMarkdown()], { type: "text/markdown" });
    downloadBlob("idea-dump.md", blob);
  });
  $("importJsonBtn").addEventListener("click", () => $("importFile").click());
  $("importFile").addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const entries = normalizeImported(parsed);
      state._importEntries = entries;
      openConfirm({
        title: "Replace everything with this backup?",
        text: `${entries.length} dumps will replace what is on this phone.`,
        ok: "Restore",
        mode: "import",
      });
    } catch (err) {
      toast(err.message || "Could not read that JSON");
    }
  });
}

async function boot() {
  paintChrome();
  applyTheme(localStorage.getItem(THEME_KEY) || "dark");
  bind();
  renderHelp();
  await refresh();
  setTab("home");
  await handleCaptureUrl();
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker
      .register("./sw.js", { updateViaCache: "none" })
      .then((registration) => registration.update())
      .catch(() => {});
  }
}

boot();
