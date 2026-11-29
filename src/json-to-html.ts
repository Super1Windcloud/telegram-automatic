import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { contentAssetPrefix, escapeHtml, prepareContentExport, readContentExportOptions, sortOrderLabels, writeContentExport, type ContentExportTarget } from "./content-export.js";
import { loadEnvironment } from "./env.js";
import { acquireArchiveLock } from "./scan-archive.js";

const styles = `
  :root {
    color-scheme: light dark;
    --background: #f6f7f5;
    --surface: #fff;
    --text: #1c2521;
    --muted: #55625c;
    --line: #dce3de;
    --accent: #305e4d;
    --fill: #edf3ef;
    background: var(--background);
    color: var(--text);
    font: 15px/1.55 system-ui, "PingFang SC", "Microsoft YaHei", sans-serif;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --background: #161b19;
      --surface: #1e2522;
      --text: #e2ebe5;
      --muted: #aebcb4;
      --line: #37443d;
      --accent: #a3cfb7;
      --fill: #28352e;
    }
  }
  * { box-sizing: border-box; }
  body { margin: 0; }
  .archive { max-width: 820px; min-height: 100vh; margin-inline: auto; background: var(--surface); }
  .archive.with-navigation { max-width: 1060px; --batch-offset: 12px; }
  .archive-header { padding: 28px 32px 20px; border-bottom: 1px solid var(--line); }
  h1 { margin: 0 0 6px; font-size: 24px; line-height: 1.3; overflow-wrap: anywhere; }
  .archive-meta, .batch-meta, .date, .empty { color: var(--muted); font-size: 13px; }
  .archive-meta { margin: 4px 0 0; }
  .notice { margin: 12px 0 0; padding: 8px 12px; background: var(--fill); color: var(--accent); border-radius: 4px; }
  main { padding: 0 32px 32px; }
  .with-navigation .archive-body { display: grid; grid-template-columns: 240px minmax(0, 1fr); }
  .batch-nav {
    position: sticky;
    top: 0;
    align-self: start;
    z-index: 1;
    display: flex;
    flex-direction: column;
    height: 100vh;
    padding: 16px;
    border-right: 1px solid var(--line);
    background: var(--surface);
  }
  .batch-nav h1 { margin-bottom: 12px; font-size: 20px; }
  .batch-nav .archive-meta {
    flex: none;
    margin: auto 0 0;
    padding-top: 12px;
    border-top: 1px solid var(--line);
  }
  .archive-tabs:not([hidden]) { display: flex; gap: 12px; }
  .archive-tabs { margin-top: 12px; border-bottom: 1px solid var(--line); }
  .batch-nav .archive-tabs { margin: 0 0 12px; }
  .archive-tabs button {
    padding: 5px 2px;
    color: var(--muted);
    background: transparent;
    border: 0;
    border-bottom: 2px solid transparent;
    font: inherit;
    font-size: 13px;
    cursor: pointer;
  }
  .archive-tabs button[aria-selected="true"] { color: var(--accent); border-bottom-color: currentColor; font-weight: 600; }
  .archive-tabs button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .archive.show-favorites :is(.archive-sort, .batch-nav-header, .batch-links, .notice),
  .archive.with-navigation.show-favorites .archive-header { display: none; }
  :is(.archive-search, .archive-sort):not([hidden]) { display: grid; gap: 4px; }
  :is(.archive-search, .archive-sort) { margin-top: 12px; color: var(--muted); font-size: 13px; }
  .batch-nav :is(.archive-search, .archive-sort) { margin: 0 0 12px; }
  :is(.archive-search input, .archive-sort select) {
    width: 100%;
    max-width: 240px;
    min-width: 0;
    padding: 6px 8px;
    color: var(--text);
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 4px;
    font: inherit;
  }
  :is(.archive-search input, .archive-sort select):focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .archive-search .delete-search-matches { justify-self: start; }
  .batch-nav-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .batch-nav-header h2 { margin: 0; font-size: 15px; }
  .batch-arrows:not([hidden]) { display: flex; gap: 4px; }
  .batch-arrows button {
    width: 36px;
    height: 36px;
    color: var(--accent);
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 4px;
    font: inherit;
    font-size: 19px;
    cursor: pointer;
  }
  .batch-arrows button:disabled { opacity: .45; cursor: default; }
  .batch-arrows button:not(:disabled):hover, .batch-links a:hover, .batch-links a[aria-current] { background: var(--fill); }
  .batch-links { list-style: none; padding: 0; margin: 8px 0 12px; min-height: 0; overflow: auto; }
  .batch-links li, .batch-title-row { display: flex; align-items: start; gap: 4px; }
  .batch-links li[hidden] { display: none; }
  .batch-links a { display: block; flex: 1; min-width: 0; padding: 6px 8px; border-radius: 4px; color: var(--text); text-decoration: none; }
  .batch-links a[aria-current] { color: var(--accent); font-weight: 600; }
  .batch-links time, .batch-links .unknown-date { display: block; color: var(--muted); font-size: 12px; font-weight: 400; }
  .batch-nav :focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .batch[id] { scroll-margin-top: var(--batch-offset, 12px); }
  .with-navigation .batch:is(:last-child, :nth-last-child(1 of .batch:not([hidden]))) { min-height: calc(100vh - var(--batch-offset)); }
  .batch + .batch { margin-top: 24px; }
  .batch-header { padding: 12px 0 8px; border-bottom: 1px solid var(--line); }
  .batch-header h2 { color: var(--accent); font-size: 15px; margin: 0; }
  .batch-title-row { justify-content: space-between; }
  .batch-meta { margin: 2px 0 0; }
  article { padding: 12px 0; border-bottom: 1px solid var(--line); }
  .date { margin: 0 0 6px; font-variant-numeric: tabular-nums; }
  .post-header { display: flex; align-items: start; justify-content: space-between; gap: 8px; margin-bottom: 6px; }
  .post-header .date { margin: 0; }
  .post-actions, .delete-toolbar { display: flex; align-items: center; gap: 6px; }
  .post-actions { flex: none; }
  .post-select { display: inline-flex; padding: 4px; cursor: pointer; }
  .post-select input { margin: 0; accent-color: var(--accent); cursor: pointer; }
  .delete-toolbar { margin-top: 10px; }
  .batch-nav .delete-toolbar { margin: 0 0 8px; }
  .favorite-post, .delete-post, .delete-selected, .clear-selection, .delete-batch, .delete-search-matches {
    flex: none;
    padding: 2px 8px;
    color: var(--muted);
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 4px;
    font: inherit;
    font-size: 12px;
    cursor: pointer;
  }
  :is(.delete-post, .delete-selected, .clear-selection, .delete-batch, .delete-search-matches):not(:disabled):hover { color: var(--text); background: var(--fill); }
  :is(.delete-post, .delete-selected, .clear-selection, .delete-batch, .delete-search-matches):focus-visible { outline: 2px solid var(--accent); }
  :is(.delete-post, .delete-selected, .clear-selection, .delete-batch, .delete-search-matches):disabled { opacity: .6; cursor: default; }
  .favorite-post:hover, .favorite-post[aria-pressed="true"] { color: var(--accent); background: var(--fill); }
  .favorite-post:focus-visible { outline: 2px solid var(--accent); }
  :root.archive-deleting, :root.image-preview-open { overflow: hidden; }
  .archive-delete-progress {
    position: fixed;
    inset: 0;
    width: min(280px, calc(100% - 32px));
    height: fit-content;
    margin: auto;
    padding: 20px;
    color: var(--text);
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 8px;
    cursor: wait;
  }
  .archive-delete-progress:not([open]) { display: none; }
  .archive-delete-progress::backdrop { background: rgb(0 0 0 / 40%); }
  .archive-delete-progress p { display: flex; align-items: center; gap: 10px; margin: 0; }
  .archive-delete-spinner {
    width: 18px;
    height: 18px;
    flex: none;
    border: 2px solid var(--line);
    border-top-color: var(--accent);
    border-radius: 50%;
    animation: archive-delete-spin .8s linear infinite;
  }
  @keyframes archive-delete-spin { to { transform: rotate(1turn); } }
  @media (prefers-reduced-motion: reduce) {
    .archive-delete-spinner { animation: none; }
  }
  .photos { display: flex; flex-wrap: wrap; gap: 4px; }
  .photo {
    display: block;
    width: min(var(--thumbnail-width), 100%);
    aspect-ratio: 3 / 4;
    overflow: hidden;
    border-radius: 4px;
    background: var(--fill);
  }
  .photo img { display: block; width: 100%; height: 100%; object-fit: cover; }
  .photo:hover, .photo:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .image-preview {
    position: fixed;
    inset: 0;
    width: fit-content;
    height: fit-content;
    max-width: 100%;
    max-height: 100%;
    margin: auto;
    padding: 0;
    color: var(--text);
    background: transparent;
    border: 0;
    overflow: visible;
  }
  .image-preview:not([open]) { display: none; }
  .image-preview::backdrop { background: rgb(0 0 0 / 72%); }
  .image-preview img {
    display: block;
    width: min(100vw, calc(100vh * var(--preview-aspect, 1)));
    width: min(100dvw, calc(100dvh * var(--preview-aspect, 1)));
    height: auto;
    max-height: 100vh;
    max-height: 100dvh;
    object-fit: contain;
  }
  .image-preview-close {
    position: fixed;
    top: 8px;
    right: 8px;
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    padding: 0;
    color: var(--text);
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 4px;
    font: inherit;
    font-size: 20px;
    line-height: 1;
    cursor: pointer;
  }
  .image-preview-close:hover { background: var(--fill); }
  .image-preview-close:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .caption { margin: 8px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; }
  @media (max-width: 600px) {
    .archive-header { padding: 20px 16px 16px; }
    main { padding-inline: 16px; }
  }
  @media (max-width: 760px) {
    .archive.with-navigation { --batch-offset: calc(206px + var(--sort-offset, 0px) + var(--selection-offset, 0px)); }
    .archive.with-navigation.with-sort { --sort-offset: 40px; }
    .archive.with-navigation.with-selection { --selection-offset: 36px; }
    .with-navigation .archive-body { display: block; }
    .batch-nav {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr);
      align-items: center;
      height: auto;
      gap: 4px 8px;
      padding: 6px 16px;
      border-right: 0;
      border-bottom: 1px solid var(--line);
    }
    .batch-nav h1 {
      grid-column: 1 / -1;
      margin: 0;
      font-size: 17px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .batch-nav :is(.archive-search, .archive-sort) {
      grid-column: 1 / -1;
      grid-template-columns: auto minmax(0, 1fr);
      align-items: center;
      gap: 8px;
      margin: 0 0 4px;
    }
    .batch-nav .archive-search { grid-template-columns: auto minmax(0, 1fr) auto; }
    .batch-nav .archive-tabs { grid-column: 1 / -1; margin: 0; }
    .batch-nav .archive-meta {
      grid-column: 1 / -1;
      margin: 0;
      padding-top: 4px;
      font-size: 12px;
    }
    .batch-nav .delete-toolbar { grid-column: 1 / -1; margin: 0; }
    .batch-nav-header h2 { display: none; }
    .batch-links { display: flex; min-width: 0; margin: 0; white-space: nowrap; }
    .batch-links li { flex: 0 0 auto; }
    .batch-links a { padding-block: 2px; }
  }
`;

const batchNavigationScript = `
  const batches = [...document.querySelectorAll(".batch-links a")].map((link) => ({
    link,
    section: document.getElementById(link.hash.slice(1)),
  }));
  let visibleBatches = batches;
  const controls = document.querySelector(".batch-arrows");
  const [previous, next] = controls.querySelectorAll("button");
  const list = document.querySelector(".batch-links");
  let current = -1;

  function updateCurrentBatch() {
    if (!visibleBatches.length) {
      previous.disabled = next.disabled = true;
      return;
    }
    const offset = parseFloat(getComputedStyle(visibleBatches[0].section).scrollMarginTop) + 2;
    let index = 0;
    while (index + 1 < visibleBatches.length && visibleBatches[index + 1].section.getBoundingClientRect().top <= offset) index += 1;
    if (index === current) return;
    visibleBatches[current]?.link.removeAttribute("aria-current");
    current = index;
    const { link } = visibleBatches[current];
    link.setAttribute("aria-current", "location");
    previous.disabled = current === 0;
    next.disabled = current === visibleBatches.length - 1;
    const item = link.getBoundingClientRect();
    const viewport = list.getBoundingClientRect();
    list.scrollBy({
      left: item.left < viewport.left ? item.left - viewport.left : Math.max(0, item.right - viewport.right),
      top: item.top < viewport.top ? item.top - viewport.top : Math.max(0, item.bottom - viewport.bottom),
    });
  }

  function refreshBatchNavigation() {
    visibleBatches[current]?.link.removeAttribute("aria-current");
    current = -1;
    visibleBatches = batches.filter(({ link, section }) => {
      link.parentElement.hidden = section.hidden;
      return !section.hidden;
    });
    updateCurrentBatch();
  }

  function jump(direction) {
    const target = visibleBatches[current + direction];
    if (!target) return;
    if (location.hash === target.link.hash) target.section.scrollIntoView();
    else location.hash = target.link.hash;
    updateCurrentBatch();
  }

  previous.addEventListener("click", () => jump(-1));
  next.addEventListener("click", () => jump(1));
  addEventListener("scroll", updateCurrentBatch, { passive: true });
  addEventListener("resize", updateCurrentBatch);
  addEventListener("hashchange", updateCurrentBatch);
  controls.hidden = false;
  updateCurrentBatch();
`;

const archiveViewScript = `
  const archiveRoot = document.querySelector(".archive");
  const archiveTabs = document.querySelector(".archive-tabs");
  const [batchesTab, favoritesTab] = archiveTabs.querySelectorAll("button");
  const batchesPanel = document.getElementById("archive-batches");
  const favoritesPanel = document.getElementById("archive-favorites");
  const favoriteSlots = new Map();
  const favoriteKey = "telegram-archive:favorites:" + location.pathname + ":" + document.title;
  const favoriteIds = new Set();
  try {
    const saved = JSON.parse(localStorage.getItem(favoriteKey) ?? "[]");
    if (Array.isArray(saved)) {
      for (const id of saved) if (typeof id === "string") favoriteIds.add(id);
    }
  } catch { /* Favorites can still be used for the current page. */ }

  function isArchiveFavorite(id) {
    return favoriteIds.has(id);
  }

  const search = document.getElementById("archive-search");
  const summary = document.querySelector(".archive-meta");
  const fullSummary = summary.textContent;
  const searchEmpty = document.getElementById("archive-search-empty");
  const searchDelete = document.querySelector(".delete-search-matches");
  const normalizeSearch = (text) => text.normalize("NFKC").toLowerCase().trim();
  const searchableBatches = [...document.querySelectorAll(".batch")].map((batch) => ({
    batch,
    posts: [...batch.querySelectorAll("article")].map((post) => ({
      post,
      favoriteButton: post.querySelector(".favorite-post"),
      caption: normalizeSearch(post.querySelector(".caption")?.textContent ?? ""),
      selection: post.querySelector(".select-post"),
      recordId: post.querySelector(".delete-post")?.dataset.recordId,
    })),
  }));
  let showFavorites = false;
  let keyword = "";
  let matchingRecordIds = [];

  function updateArchiveView() {
    matchingRecordIds = [];
    let favoriteCount = 0;
    let total = 0;
    let matches = 0;
    for (const { batch, posts } of searchableBatches) {
      let batchMatches = 0;
      for (const { post, favoriteButton, caption, selection, recordId } of posts) {
        const favorite = isArchiveFavorite(post.dataset.favoriteId);
        favoriteButton.hidden = false;
        favoriteButton.setAttribute("aria-pressed", String(favorite));
        favoriteButton.textContent = favorite ? "取消收藏" : "收藏";
        if (favorite) favoriteCount += 1;
        if (favorite === showFavorites) total += 1;
        post.hidden = favorite !== showFavorites || !caption.includes(keyword);
        if (post.hidden) {
          if (selection) selection.checked = false;
        } else {
          batchMatches += 1;
          if (keyword && recordId) matchingRecordIds.push(recordId);
        }
      }
      batch.hidden = showFavorites || batchMatches === 0;
      matches += batchMatches;
    }
    if (keyword) summary.textContent = "匹配 " + matches + " / " + total + " 条";
    else if (showFavorites) summary.textContent = "收藏 " + total + " 条";
    else summary.textContent = favoriteCount ? "显示 " + total + " 条采集消息" : fullSummary;
    searchEmpty.hidden = matches !== 0;
    searchEmpty.textContent = keyword ? "没有匹配的消息。" : showFavorites ? "还没有收藏的消息。" : "没有可显示的采集消息。";
    if (searchDelete) searchDelete.hidden = matchingRecordIds.length === 0;
    if (typeof refreshBatchNavigation === "function") refreshBatchNavigation();
    if (typeof updateSelection === "function") updateSelection();
  }

  function restoreFavorite(post) {
    const slot = favoriteSlots.get(post);
    if (!slot) return;
    slot.replaceWith(post);
    favoriteSlots.delete(post);
  }

  function selectArchiveTab(tab) {
    if (showFavorites === (tab === favoritesTab)) return;
    showFavorites = tab === favoritesTab;
    for (const tabButton of [batchesTab, favoritesTab]) {
      tabButton.setAttribute("aria-selected", String(tabButton === tab));
      tabButton.tabIndex = tabButton === tab ? 0 : -1;
    }
    if (showFavorites) {
      for (const post of batchesPanel.querySelectorAll("article")) {
        if (!isArchiveFavorite(post.dataset.favoriteId)) continue;
        const slot = document.createComment("");
        post.replaceWith(slot);
        favoriteSlots.set(post, slot);
        favoritesPanel.append(post);
      }
    } else {
      for (const post of favoriteSlots.keys()) restoreFavorite(post);
    }
    archiveRoot.classList.toggle("show-favorites", showFavorites);
    batchesPanel.hidden = showFavorites;
    favoritesPanel.hidden = !showFavorites;
    scrollTo(0, 0);
    updateArchiveView();
  }

  archiveTabs.hidden = false;
  batchesTab.addEventListener("click", () => selectArchiveTab(batchesTab));
  favoritesTab.addEventListener("click", () => selectArchiveTab(favoritesTab));
  archiveTabs.addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const tab = event.key === "Home" || (event.key !== "End" && showFavorites) ? batchesTab : favoritesTab;
    selectArchiveTab(tab);
    tab.focus();
  });
  archiveRoot.addEventListener("click", (event) => {
    const button = event.target.closest(".favorite-post");
    if (!button) return;
    const returnFocus = document.activeElement === button;
    const post = button.closest("article");
    const id = post.dataset.favoriteId;
    if (isArchiveFavorite(id)) {
      favoriteIds.delete(id);
      restoreFavorite(post);
    } else {
      favoriteIds.add(id);
    }
    try { localStorage.setItem(favoriteKey, JSON.stringify([...favoriteIds])); }
    catch { /* The current page still retains the favorite. */ }
    if (returnFocus) (showFavorites ? favoritesTab : batchesTab).focus({ preventScroll: true });
    updateArchiveView();
  });

  function applySearch() {
    const query = normalizeSearch(search.value);
    if (query === keyword) return;
    keyword = query;
    scrollTo(0, 0);
    updateArchiveView();
  }

  search.parentElement.hidden = false;
  search.addEventListener("input", (event) => {
    if (!event.isComposing) applySearch();
  });
  search.addEventListener("compositionend", applySearch);
  searchDelete?.addEventListener("click", () => {
    const count = matchingRecordIds.length;
    if (count) void deleteMessages(matchingRecordIds, "当前搜索匹配的 " + count + " 条消息");
  });
  keyword = normalizeSearch(search.value);
  updateArchiveView();
`;

const archiveSortScript = `
  const sortControl = document.getElementById("archive-sort");
  sortControl.parentElement.hidden = false;
  sortControl.addEventListener("change", () => {
    const order = sortControl.value;
    for (const batch of document.querySelectorAll(".batch")) {
      const posts = [...batch.querySelectorAll("article")].map((element) => ({
        element,
        index: Number(element.dataset.sourceIndex),
        timestamp: element.dataset.publishedAt === "" ? null : Number(element.dataset.publishedAt),
      }));
      if (posts.length < 2) continue;
      posts.sort((left, right) => {
        const bySource = left.index - right.index;
        if (order === "source" || left.timestamp === right.timestamp) return bySource;
        if (left.timestamp === null) return 1;
        if (right.timestamp === null) return -1;
        return (order === "asc" ? 1 : -1) * (left.timestamp - right.timestamp);
      });
      const sorted = document.createDocumentFragment();
      for (const { element } of posts) sorted.append(element);
      batch.append(sorted);
    }
  });
`;

const archiveDeleteScript = `
  const editToken = document.querySelector('meta[name="archive-edit-token"]')?.content;
  const archive = document.querySelector(".archive");
  const deleteProgress = document.querySelector(".archive-delete-progress");
  const bulkDelete = document.querySelector(".delete-selected");
  const clearSelection = document.querySelector(".clear-selection");
  const selectedPosts = () => [...document.querySelectorAll(".select-post:checked")];
  let deleting = false;

  function updateSelection() {
    if (!bulkDelete || deleting) return;
    const count = selectedPosts().length;
    bulkDelete.textContent = count ? "删除所选（" + count + "）" : "删除所选";
    bulkDelete.disabled = clearSelection.disabled = count === 0;
  }

  function setDeleting(active) {
    deleting = active;
    archive.setAttribute("aria-busy", String(active));
    document.documentElement.classList.toggle("archive-deleting", active);
    if (typeof deleteProgress.showModal === "function") {
      if (active) deleteProgress.showModal();
      else deleteProgress.close();
    } else {
      archive.hidden = active;
      deleteProgress.toggleAttribute("open", active);
    }
  }

  deleteProgress?.addEventListener("cancel", (event) => event.preventDefault());

  async function deleteMessages(ids, description) {
    if (!editToken) {
      alert("请运行 npm run edit-archive，并打开终端显示的本地管理地址。");
      return;
    }
    if (deleting || !ids.length) return;
    const selection = description ?? (ids.length === 1 ? "这条消息" : "选中的 " + ids.length + " 条消息");
    if (!confirm("从本地归档删除" + selection + "？失去全部归档引用的图片文件也会删除。之后的扫描会跳过相同记录。")) return;
    try {
      setDeleting(true);
      const response = await fetch("/api/records", {
        method: "DELETE",
        headers: { "Content-Type": "application/json", "X-Archive-Token": editToken },
        body: JSON.stringify({ ids }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      if (result.warning) alert(result.warning);
      const url = new URL(location.href);
      url.hash = "";
      history.replaceState(history.state, "", url);
      scrollTo(0, 0);
      location.reload();
    } catch (error) {
      setDeleting(false);
      updateSelection();
      alert(error.message || "本地删除失败。");
    }
  }

  document.addEventListener("click", (event) => {
    const button = event.target.closest(".delete-post, .delete-batch");
    if (!button || button.disabled) return;
    if (button.dataset.recordIds) {
      const allIds = button.dataset.recordIds.split(",");
      const ids = allIds.filter((id) => !isArchiveFavorite(id));
      const scope = ids.length === allIds.length ? "的全部 " : "中未收藏的 ";
      void deleteMessages(ids, "第 " + button.dataset.batchNumber + " 批" + scope + ids.length + " 条消息");
    } else {
      void deleteMessages([button.dataset.recordId]);
    }
  });
  bulkDelete?.addEventListener("click", () => {
    void deleteMessages(selectedPosts().map((input) => input.value));
  });
  clearSelection?.addEventListener("click", () => {
    if (deleting) return;
    for (const input of selectedPosts()) input.checked = false;
    updateSelection();
  });
  document.addEventListener("change", (event) => {
    if (event.target.matches(".select-post")) updateSelection();
  });
  updateSelection();
`;

const imagePreviewScript = `
  const imagePreview = document.querySelector(".image-preview");
  const previewImage = imagePreview.querySelector("img");
  let previewPhotos = [];
  let previewIndex = 0;
  let previewScroll = { x: 0, y: 0 };
  let lastPreviewWheel = -Infinity;

  function showPreviewPhoto(index) {
    previewIndex = index;
    const photo = previewPhotos[index];
    previewImage.src = photo.href;
    previewImage.alt = photo.querySelector("img").alt;
  }

  previewImage.addEventListener("load", () => {
    previewImage.style.setProperty("--preview-aspect", previewImage.naturalWidth / previewImage.naturalHeight);
  });

  document.addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const photo = event.target.closest(".photo");
    if (!photo || typeof imagePreview.showModal !== "function") return;
    const photos = [...document.querySelectorAll(".photo")].filter((link) => link.getClientRects().length > 0);
    const index = photos.indexOf(photo);
    if (index === -1) return;
    event.preventDefault();
    previewPhotos = photos;
    previewScroll = { x: scrollX, y: scrollY };
    lastPreviewWheel = -Infinity;
    showPreviewPhoto(index);
    imagePreview.showModal();
    document.documentElement.classList.add("image-preview-open");
    document.addEventListener("wheel", scrollPreview, { passive: false });
  });

  imagePreview.querySelector("button").addEventListener("click", () => imagePreview.close());
  imagePreview.addEventListener("click", (event) => {
    if (event.target === imagePreview) imagePreview.close();
  });
  function scrollPreview(event) {
    if (!imagePreview.open || event.ctrlKey || !event.deltaY) return;
    event.preventDefault();
    const now = performance.now();
    const sameGesture = now - lastPreviewWheel < 150;
    lastPreviewWheel = now;
    if (sameGesture) return;
    const next = previewIndex + Math.sign(event.deltaY);
    if (next >= 0 && next < previewPhotos.length) showPreviewPhoto(next);
  }
  imagePreview.addEventListener("close", () => {
    if (imagePreview.open) return;
    previewPhotos = [];
    document.removeEventListener("wheel", scrollPreview);
    document.documentElement.classList.remove("image-preview-open");
    scrollTo(previewScroll.x, previewScroll.y);
    previewImage.removeAttribute("src");
    previewImage.style.removeProperty("--preview-aspect");
  });
`;

export function renderContentHtml(payload: unknown, imageUrlPrefix = "images", width?: number, requireImages?: boolean,
  timeZone?: string, sortOrder?: ContentExportTarget["sortOrder"], editToken?: string) {
  const content = prepareContentExport(payload, "html", width, requireImages, timeZone, sortOrder);
  const title = `${escapeHtml(content.folder)} · 消息内容`;
  const canSearch = content.exported > 0;
  const hasImages = content.imageCount > 0;
  const canSort = content.sections.some(({ posts }) => posts.length > 1);
  const hasDeleteButtons = content.sections.some(({ posts }) => posts.some(({ id }) => id));
  const canSelect = Boolean(editToken) && hasDeleteButtons;
  const batches = content.sections.flatMap(({ batch }) => batch ? [batch] : []);
  const hasNavigation = batches.length > 1;
  const deleteBatchButton = (number: number, recordIds: string[], recordCount: number) => canSelect && recordIds.length === recordCount
    ? `<button class="delete-batch" type="button" data-batch-number="${number}" data-record-ids="${recordIds.join(",")}" aria-label="删除第 ${number} 批">删除</button>`
    : "";
  const deleteToolbar = canSelect ? `<div class="delete-toolbar">
  <button class="delete-selected" type="button" disabled>删除所选</button>
  <button class="clear-selection" type="button" disabled>清空选择</button>
</div>` : "";
  const tabs = canSearch ? `<div class="archive-tabs" role="tablist" aria-label="归档消息" hidden>
  <button id="archive-batches-tab" type="button" role="tab" aria-selected="true" aria-controls="archive-batches">采集批次</button>
  <button id="archive-favorites-tab" type="button" role="tab" aria-selected="false" aria-controls="archive-favorites" tabindex="-1">收藏</button>
</div>` : "";
  const searchControl = canSearch ? `<div class="archive-search" hidden>
  <label for="archive-search">搜索</label>
  <input id="archive-search" type="search" placeholder="输入消息关键词" autocomplete="off">
${hasDeleteButtons ? '  <button class="delete-search-matches" type="button" hidden>删除全部匹配</button>\n' : ""}</div>` : "";
  const sortControl = canSort ? `<label class="archive-sort" hidden>
  <span>${content.hasBatches ? "批次内排序" : "排序"}</span>
  <select id="archive-sort">
${Object.entries(sortOrderLabels).map(([value, label]) =>
    `    <option value="${value}"${value === content.sortOrder ? " selected" : ""}>${label}</option>`).join("\n")}
  </select>
</label>` : "";
  const legacyFavorites = new Map<string, number>();
  const sections = content.sections.map(({ batch, posts }) => {
    const batchTitle = batch ? `<h2>第 ${batch.number} 批 · ${batch.imported ? "本地补录" : "新增"} ${batch.recordCount} 条</h2>` : "";
    const batchDelete = batch && !hasNavigation ? deleteBatchButton(batch.number, batch.recordIds, batch.recordCount) : "";
    const heading = batch ? `<header class="batch-header">
  ${batchDelete ? `<div class="batch-title-row">${batchTitle}${batchDelete}</div>` : batchTitle}
  <p class="batch-meta">${batch.imported ? "Telegram Desktop 导入完成" : "采集完成"}：${escapeHtml(batch.finishedAt ?? "未知")}${batch.incomplete ? " · 部分采集" : ""}</p>
</header>` : "";
    const articles = posts.map(({ id, text, date, imageFiles, timestamp, sourceIndex }) => {
      const images = imageFiles.map((fileName, index) => {
        const url = escapeHtml(`${imageUrlPrefix}/${fileName}`);
        // Keep SVG links downloadable when the image preview is unavailable.
        const download = fileName.endsWith(".svg") ? " download" : "";
        return `<a class="photo" href="${url}"${download}><img src="${url}" alt="查看原图 ${index + 1}" loading="lazy" decoding="async"></a>`;
      });
      const gallery = images.length ? `<div class="photos">\n${images.join("\n")}\n</div>` : "";
      const caption = text.trim() ? `<p class="caption">${escapeHtml(text)}</p>` : "";
      const dateLine = `<p class="date">发布日期：${escapeHtml(date ?? "未知")}</p>`;
      const checkbox = canSelect && id
        ? `<label class="post-select"><input class="select-post" type="checkbox" value="${id}" aria-label="选择此条消息"></label>`
        : "";
      const postDelete = id ? `<button class="delete-post" type="button" data-record-id="${id}" aria-label="删除此条消息">删除</button>` : "";
      let favoriteId = id;
      if (!favoriteId) {
        const key = createHash("sha256").update(JSON.stringify([text, timestamp, imageFiles])).digest("hex");
        const occurrence = (legacyFavorites.get(key) ?? 0) + 1;
        legacyFavorites.set(key, occurrence);
        favoriteId = `legacy:${key}:${occurrence}`;
      }
      const favoriteButton = '<button class="favorite-post" type="button" aria-label="收藏消息" aria-pressed="false" hidden>收藏</button>';
      return `<article${canSort ? ` data-source-index="${sourceIndex}" data-published-at="${timestamp ?? ""}"` : ""} data-favorite-id="${favoriteId}">
<div class="post-header">${dateLine}<div class="post-actions">${favoriteButton}${checkbox}${postDelete}</div></div>
${[gallery, caption].filter(Boolean).join("\n")}
</article>`;
    });
    return `<section class="batch"${batch ? ` id="batch-${batch.number}"` : ""}>\n${[heading, ...articles].filter(Boolean).join("\n")}\n</section>`;
  });
  const summary = `<p class="archive-meta"${canSearch ? ' aria-live="polite"' : ""}>显示 ${content.exported} / ${content.recordCount} 条 · ${content.imageCount} 张图片</p>`;
  const navigation = hasNavigation ? `<nav class="batch-nav" aria-label="采集批次导航">
<h1>${title}</h1>
${tabs}
${searchControl}
${sortControl}
${deleteToolbar}
<div class="batch-nav-header">
  <h2>采集批次</h2>
  <div class="batch-arrows" hidden>
    <button type="button" aria-label="上一批" title="上一批">↑</button>
    <button type="button" aria-label="下一批" title="下一批">↓</button>
  </div>
</div>
<ol class="batch-links">
${batches.map(({ number, finishedAt, recordIds, recordCount }) => {
    const date = finishedAt?.split("（")[0];
    return `<li><a href="#batch-${number}">第 ${number} 批${date ? `<time>${escapeHtml(date)}</time>` : '<span class="unknown-date">采集时间未知</span>'}</a>${deleteBatchButton(number, recordIds, recordCount)}</li>`;
  }).join("\n")}
</ol>
${summary}
</nav>` : "";
  const browserScript = (hasNavigation ? batchNavigationScript : "") + (canSort ? archiveSortScript : "")
    + (hasDeleteButtons ? archiveDeleteScript : "") + (canSearch ? archiveViewScript : "")
    + (hasImages ? imagePreviewScript : "");
  const scriptHash = browserScript ? createHash("sha256").update(browserScript).digest("base64") : "";
  const notice = content.incomplete ? '<p class="notice">归档含未完成的采集批次。</p>' : "";
  const archiveHeader = !hasNavigation || notice ? `<header class="archive-header">
${hasNavigation ? "" : `<h1>${title}</h1>\n${summary}`}
${notice}
${hasNavigation ? "" : `${tabs}\n${searchControl}\n${sortControl}\n${deleteToolbar}`}
</header>` : "";
  const contentPanels = canSearch ? `<p class="empty" id="archive-search-empty" role="status" hidden>没有匹配的消息。</p>
<div id="archive-batches" role="tabpanel" aria-labelledby="archive-batches-tab">
${sections.join("\n")}
</div>
<div id="archive-favorites" role="tabpanel" aria-labelledby="archive-favorites-tab" hidden></div>`
    : '<p class="empty">没有可显示的消息。</p>';
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'${editToken ? "; connect-src 'self'" : ""}${scriptHash ? `; script-src 'sha256-${scriptHash}'` : ""}">
${editToken ? `<meta name="archive-edit-token" content="${escapeHtml(editToken)}">` : ""}
<title>${title}</title>
<style>
  .archive { --thumbnail-width: ${content.thumbnailWidth}px; }
${styles}</style>
</head>
<body>
<div class="archive${hasNavigation ? " with-navigation" : ""}${canSort ? " with-sort" : ""}${canSelect ? " with-selection" : ""}">
<div class="archive-body">
${navigation}
<div>
${archiveHeader}
<main>
${contentPanels}
</main>
</div>
</div>
</div>
${canSelect ? `<dialog class="archive-delete-progress" aria-labelledby="archive-delete-status">
  <p id="archive-delete-status"><span class="archive-delete-spinner" aria-hidden="true"></span>正在删除消息…</p>
</dialog>` : ""}
${hasImages ? `<dialog class="image-preview" aria-label="图片预览">
  <button class="image-preview-close" type="button" aria-label="关闭预览" autofocus>×</button>
  <img alt="">
</dialog>` : ""}
${browserScript ? `<script>${browserScript}</script>` : ""}
</body>
</html>
`;
  const { exported, skipped, imageCount, assets } = content;
  return { html, exported, skipped, imageCount, assets };
}

export async function writeContentHtml(payload: unknown, options: ContentExportTarget) {
  const prefix = contentAssetPrefix(options, "html");
  const result = renderContentHtml(payload, prefix, options.imageWidth, options.requireImages, options.timeZone, options.sortOrder);
  await writeContentExport(options, result.html, result.assets);
  return result;
}

export async function jsonToHtml(argv: string[]): Promise<void> {
  loadEnvironment();
  const options = readContentExportOptions("html", argv);
  if (options.help) {
    console.log("npm run json-to-html -- [--input <JSON路径>] [--output <HTML路径>] [--assets-dir <图片目录>] [--image-width <像素>] [--timezone <时区>] [--sort-order asc|desc|source] [--include-text-only | --images-only]\n默认输出与输入同名的 .html。页面按批次展示带图消息和发布日期，缩略图宽度默认 96px。\n可用 TELEGRAM_HTML_* 配置上述选项。");
    return;
  }
  const release = await acquireArchiveLock(options.input);
  try {
    const payload: unknown = JSON.parse(await readFile(options.input, "utf8"));
    const result = await writeContentHtml(payload, options);
    console.log(`已转换 ${result.exported} 条内容、${result.imageCount} 张图片（${result.assets.length} 个图片文件），跳过 ${result.skipped} 条内容；输出：${options.output}\n图片目录：${options.assetsDirectory}`);
  } finally { await release(); }
}
