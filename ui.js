// =============================================================================
// js/ui.js
// -----------------------------------------------------------------------------
// All DOM chrome lives here: the intro title card, the slim top bar
// (wordmark, search, theme toggle, loading state), and the preview drawer
// that slides in when a poster is focused. The WebGL wall itself is never
// touched by this file — same separation of concerns as the real site's
// `#voroforce` canvas div sitting outside React's `#root`, driven by the
// same store instead of props.
//
// Every visual update here happens because of a store subscription, not
// because main.js reached in and called a method — that's what keeps this
// file honest about being "just a view" of the store's state, mirroring
// why the real app bridges its imperative engine and declarative UI through
// Zustand in the first place.
// =============================================================================

export function initUI({ store, onDismissIntro, onThemeToggle, onSearch, onClosePreview }) {
  const root = document.getElementById("ui-root");

  root.innerHTML = `
    <div class="intro" id="intro">
      <div class="intro-inner">
        <p class="intro-eyebrow">an interactive film archive</p>
        <h1 class="intro-title">Nothing to Watch</h1>
        <p class="intro-blurb">
          Thousands of posters, arranged by feel — genres drift into
          neighborhoods, favorites cluster together, and the whole wall
          keeps gently settling as you explore it.
        </p>
        <button class="intro-enter" id="intro-enter" aria-label="Enter the gallery">
          Enter <span class="intro-enter-hint">(press space, or click)</span>
        </button>
      </div>
    </div>

    <header class="topbar" id="topbar" aria-hidden="true">
      <div class="topbar-brand">Nothing to Watch</div>
      <div class="topbar-search">
        <input
          type="search"
          id="search-input"
          placeholder="Find a title…"
          aria-label="Search loaded titles"
          autocomplete="off"
        />
      </div>
      <div class="topbar-status" id="topbar-status" aria-live="polite"></div>
      <button class="theme-toggle" id="theme-toggle" aria-label="Toggle light and dark theme">
        <span id="theme-toggle-icon">◐</span>
      </button>
    </header>

    <aside class="preview" id="preview" aria-hidden="true">
      <button class="preview-close" id="preview-close" aria-label="Close preview">✕</button>
      <div class="preview-body" id="preview-body"></div>
    </aside>
  `;

  const intro = root.querySelector("#intro");
  const introEnter = root.querySelector("#intro-enter");
  const topbar = root.querySelector("#topbar");
  const topbarStatus = root.querySelector("#topbar-status");
  const searchInput = root.querySelector("#search-input");
  const themeToggle = root.querySelector("#theme-toggle");
  const themeIcon = root.querySelector("#theme-toggle-icon");
  const preview = root.querySelector("#preview");
  const previewBody = root.querySelector("#preview-body");
  const previewClose = root.querySelector("#preview-close");

  introEnter.addEventListener("click", onDismissIntro);
  themeToggle.addEventListener("click", onThemeToggle);
  previewClose.addEventListener("click", onClosePreview);
  searchInput.addEventListener("input", (e) => onSearch(e.target.value));

  // Matches the real project's documented "space key" intro shortcut.
  window.addEventListener("keydown", (e) => {
    const s = store.getState();
    if (s.mode === "intro" && (e.code === "Space" || e.code === "Enter")) {
      e.preventDefault();
      onDismissIntro();
    }
    if (s.mode === "preview" && e.code === "Escape") {
      onClosePreview();
    }
  });

  function renderPreview(movie) {
    if (!movie) {
      previewBody.innerHTML = "";
      return;
    }
    const genres = movie.genres?.length ? movie.genres.join(" · ") : "—";
    const rating = movie.rating != null ? movie.rating.toFixed(1) : "—";
    previewBody.innerHTML = `
      <p class="preview-eyebrow">${genres}</p>
      <h2 class="preview-title">${escapeHtml(movie.title)}</h2>
      <p class="preview-meta">${movie.year ?? "—"} &nbsp;·&nbsp; ★ ${rating}</p>
      <p class="preview-overview">${escapeHtml(movie.overview || "No synopsis available.")}</p>
    `;
  }

  function applyState(state) {
    const introOn = state.mode === "intro";
    intro.classList.toggle("is-hidden", !introOn);
    intro.setAttribute("aria-hidden", String(!introOn));

    topbar.setAttribute("aria-hidden", String(introOn));
    topbar.classList.toggle("is-visible", !introOn);

    const previewOn = state.mode === "preview";
    preview.classList.toggle("is-open", previewOn);
    preview.setAttribute("aria-hidden", String(!previewOn));
    if (previewOn) renderPreview(state.selectedMovie);

    if (state.loading.total > 0 && state.loading.loaded < state.loading.total) {
      topbarStatus.textContent = `loading… ${state.loading.loaded}/${state.loading.total}`;
    } else {
      topbarStatus.textContent = `${state.movieCount ?? 0} films loaded`;
    }

    themeIcon.textContent = state.theme === "dark" ? "◐" : "◑";
    document.documentElement.dataset.theme = state.theme;
  }

  applyState(store.getState());
  store.subscribe(applyState);
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}
