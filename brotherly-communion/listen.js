(() => {
  "use strict";
  const url = new URL(document.currentScript.dataset.audioManifest, document.baseURI);
  const book = document.querySelector("article.book");
  const tools = document.querySelector(".reading-tools");
  const blocks = new Map();
  const runs = new WeakMap();

  function check(valid) {
    if (!valid) throw new Error("Narration does not match this edition.");
  }
  async function hash(value) {
    const bytes = new TextEncoder().encode(JSON.stringify(value));
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("");
  }

  // Map offsets over the original text nodes, including italic and small-cap runs.
  // No spans or IDs are inserted in the print edition.
  async function prepare() {
    const response = await fetch(url, { mode: "same-origin" });
    if (!response.ok) throw new Error("Narration manifest unavailable.");
    const m = await response.json();
    check(m.schema === "kp-speech/1" && m.voice === "bm_daniel" && m.complete && m.sampleRate === 24000 &&
      m.work === "brotherly-communion" && m.revision === "8fe4d7553a57c096725b" && (await hash(m.tracks)).startsWith(m.revision));
    for (const p of book.querySelectorAll("[data-source]")) {
      const block = { text: "", chapter: p.closest("section").id, runs: [], cues: [] };
      check(!blocks.has(p.dataset.source));
      blocks.set(p.dataset.source, block);
      const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
      for (let node; (node = walker.nextNode());) {
        if (node.parentElement.closest("sup.note-call")) continue;
        const run = { node, start: block.text.length, block };
        runs.set(node, run);
        block.runs.push(run);
        block.text += node.data;
      }
    }
    check(m.edition === await hash(Array.from(blocks, ([id, b]) => [id, b.text])));
    const ids = new Set();
    const checks = [];
    m.tracks.forEach((track, i) => {
      check(new URL(track.src, url).origin === location.origin);
      let frame = 0;
      track.cues.forEach((cue, j) => {
        const block = blocks.get(cue.block);
        check(block && block.chapter === track.id && cue.chapter === track.id &&
          cue.startFrame === frame && cue.endFrame > frame && !ids.has(cue.id));
        frame = cue.endFrame;
        ids.add(cue.id);
        const exact = block.text.slice(cue.start, cue.stop);
        check(exact && exact === cue.printText);
        checks.push(hash([m.work, cue.block, exact, cue.occurrence]).then(digest => {
          check(cue.id === "s-" + digest.slice(0, 24));
        }));
        cue.track = i;
        cue.index = j;
        block.cues.push(cue);
      });
      check(frame === track.frames);
    });
    await Promise.all(checks);
    check(Array.from(blocks.values()).every(b => b.cues.length));
    return m;
  }

  function ranges(cue) {
    const parts = [];
    for (const { node, start } of blocks.get(cue.block).runs) {
      const from = Math.max(cue.start - start, 0);
      const to = Math.min(cue.stop - start, node.length);
      if (from >= to) continue;
      const range = new Range();
      range.setStart(node, from);
      range.setEnd(node, to);
      parts.push(range);
    }
    return parts;
  }

  const icon = path => '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="' + path + '"/></svg>';
  function mount(m) {
    const panel = document.createElement("section");
    panel.id = "narration";
    panel.className = "listen";
    panel.hidden = true;
    panel.setAttribute("aria-label", "Audiobook");
    panel.innerHTML = `
      <div class="listen-inner">
        <select class="listen-chapter" aria-label="Audio chapter"></select>
        <div class="listen-transport">
          <button type="button" aria-label="Previous sentence">${icon("M5 5v14M19 5v14L8 12Z")}</button>
          <button type="button" class="listen-play" aria-label="Play">${icon("M6 3v18l14-9Z")}</button>
          <button type="button" aria-label="Next sentence">${icon("M19 5v14M5 5v14l11-7Z")}</button>
        </div>
        <div class="listen-seek">
          <span aria-hidden="true"></span>
          <input type="range" min="0" step="0.1" value="0" aria-label="Position in chapter">
          <span aria-hidden="true"></span>
        </div>
        <select class="listen-speed" aria-label="Playback speed"></select>
        <label class="listen-follow"><input type="checkbox" checked>Auto-scroll</label>
      </div>
      <p class="listen-hint">Daniel · AI narration · Tap a sentence to seek</p>
      <p class="screen-note" role="status"></p>
      <p class="listen-problem" role="alert" hidden></p>
      <audio preload="metadata"></audio>`;
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "listen-open";
    toggle.setAttribute("aria-controls", panel.id);
    function label(open) {
      toggle.setAttribute("aria-expanded", String(open));
      toggle.setAttribute("aria-label", open ? "Close audio" : "Listen");
      toggle.innerHTML = open ? icon("M5 5l14 14M5 19L19 5") + "Close"
        : icon("M3 14v-2a9 9 0 0118 0v2M3 14h4v7H5a2 2 0 01-2-2zM21 14h-4v7h2a2 2 0 002-2z") + "Listen";
    }
    label(false);
    const get = selector => panel.querySelector(selector);
    const chapter = get(".listen-chapter");
    const audio = get("audio");
    const seek = get("input[type=range]");
    const follow = get("input[type=checkbox]");
    const speed = get(".listen-speed");
    const status = get("[role=status]");
    const problem = get("[role=alert]");
    const [prev, play, next] = panel.querySelectorAll("button");
    const [elapsed, length] = panel.querySelectorAll(".listen-seek span");
    const { tracks, sampleRate } = m;
    for (const t of tracks) chapter.add(new Option(t.label, t.id));
    for (const n of [0.75, 1, 1.25, 1.5, 1.75, 2]) speed.add(new Option(n + "×", n));
    speed.value = "1";
    const root = document.documentElement;
    const key = ["kp.listen", m.work, m.edition, m.revision].join(":");
    let index = 0, pending = 0, active, animation, savedAt = 0, generation = 0;
    const track = () => tracks[index];
    const position = () => pending ?? audio.currentTime;
    const duration = () => track().frames / sampleRate;
    const clock = seconds => Math.floor(seconds / 60) + ":" + String(Math.floor(seconds % 60)).padStart(2, "0");
    try {
      const saved = JSON.parse(localStorage.getItem(key));
      const i = tracks.findIndex(t => t.id === saved?.chapter);
      if (i >= 0 && Number.isInteger(saved.frame) && saved.frame >= 0 && saved.frame < tracks[i].frames) {
        index = i;
        pending = saved.frame / sampleRate;
        if ([...speed.options].some(o => o.value === saved.speed)) speed.value = saved.speed;
        follow.checked = saved.follow !== false;
      }
    } catch { /* Storage is optional. */ }
    function save() {
      if (!active || problem.textContent || (audio.ended && index === tracks.length - 1)) return;
      savedAt = performance.now();
      const frame = Math.min(track().frames - 1, Math.round(position() * sampleRate));
      try {
        localStorage.setItem(key, JSON.stringify({
          edition: m.edition, revision: m.revision, chapter: track().id,
          cue: active.id, frame, speed: speed.value, follow: follow.checked
        }));
      } catch { /* Continue playback in private browsing. */ }
    }

    const custom = !!(window.Highlight && CSS.highlights);
    const mark = document.createElement("div");
    mark.className = "listen-mark";
    mark.setAttribute("aria-hidden", "true");
    function clear() {
      if (custom) CSS.highlights.delete("kp-speaking");
      mark.replaceChildren();
    }
    function paint(center = false) {
      clear();
      if (panel.hidden || !active || !problem.hidden) return;
      const parts = ranges(active);
      const rects = parts.flatMap(range => [...range.getClientRects()]).filter(r => r.width && r.height);
      if (custom) CSS.highlights.set("kp-speaking", new Highlight(...parts));
      else for (const r of rects) {
        const box = document.createElement("i");
        Object.assign(box.style, {
          top: r.top + scrollY + "px", left: r.left + scrollX + "px",
          width: r.width + "px", height: r.height + "px"
        });
        mark.append(box);
      }
      if (!rects.length || !follow.checked) return;
      const upper = tools.offsetHeight + 18;
      const lower = panel.getBoundingClientRect().top - 18;
      const first = rects[0].top;
      const last = rects[rects.length - 1].bottom;
      if (center || first < upper || last > lower) {
        const room = Math.max(0, lower - upper - (last - first));
        const delta = first - upper - Math.min(room, (lower - upper) * .27);
        const smooth = Math.abs(delta) < innerHeight * 1.25 && !matchMedia("(prefers-reduced-motion: reduce)").matches;
        if (Math.abs(delta) > 2) window.scrollBy({ top: delta, behavior: smooth ? "smooth" : "instant" });
      }
    }

    // The audio clock is authoritative even after a seek or playback-rate change.
    function sync(center = false) {
      if (panel.hidden || !problem.hidden) return;
      const t = track();
      const seconds = Math.min(position(), duration());
      const frame = Math.min(t.frames - 1, Math.round(seconds * sampleRate));
      let lo = 0, hi = t.cues.length;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (t.cues[mid].startFrame <= frame) lo = mid;
        else hi = mid;
      }
      const cue = t.cues[lo];
      const changed = active !== cue;
      if (changed) {
        active = cue;
        panel.dataset.sentence = cue.id;
        prev.disabled = !index && !lo;
        next.disabled = index === tracks.length - 1 && lo === t.cues.length - 1;
      }
      if (changed || center) paint(center);
      if (changed || center) watchBoundary();
      if (Math.abs(seek.valueAsNumber - seconds) > .049) seek.value = seconds;
      if (elapsed.textContent !== clock(seconds)) {
        elapsed.textContent = clock(seconds);
        seek.setAttribute("aria-valuetext", clock(seconds) + " of " + clock(duration()));
      }
      if (!audio.paused && performance.now() - savedAt > 1500) save();
    }
    // A delayed animation frame should not postpone a sentence change.
    // This one-shot wakeup rechecks the media clock. It never advances text on wall time.
    let boundaryTimer = 0;
    function watchBoundary() {
      clearTimeout(boundaryTimer);
      boundaryTimer = 0;
      if (panel.hidden || audio.paused || audio.ended || audio.seeking ||
          !active || !problem.hidden || pending !== null || document.hidden ||
          active.index + 1 === track().cues.length) return;
      const delay = 1000 * (active.endFrame / sampleRate - audio.currentTime) / audio.playbackRate;
      boundaryTimer = setTimeout(() => {
        boundaryTimer = 0;
        if (audio.paused || audio.seeking || panel.hidden || document.hidden) return;
        sync();
        if (!boundaryTimer) watchBoundary();
      }, Math.max(6, delay - 3));
    }
    for (const event of ["playing", "pause", "seeked", "ratechange", "waiting"]) {
      audio.addEventListener(event, watchBoundary);
    }
    document.addEventListener("visibilitychange", watchBoundary);
    function tick() {
      cancelAnimationFrame(animation);
      sync();
      if (!panel.hidden && !audio.paused && !document.hidden) animation = requestAnimationFrame(tick);
    }
    function transport() {
      const playing = !audio.paused;
      play.setAttribute("aria-label", playing ? "Pause" : "Play");
      play.innerHTML = icon(playing ? "M6 4h3v16H6zM15 4h3v16h-3z" : "M6 3v18l14-9Z");
      tick();
    }
    function fail(message) {
      problem.textContent = message;
      problem.hidden = false;
      audio.pause();
      clear();
    }
    function start() {
      const request = generation;
      audio.play().catch(error => {
        if (request === generation && !panel.hidden && error.name !== "AbortError" && problem.hidden) {
          fail("Audio could not start. Press Play to retry.");
        }
      });
    }
    function rate() {
      audio.defaultPlaybackRate = audio.playbackRate = Number(speed.value);
    }
    // Use one media element for all chapters. Do not fetch a recording until Listen opens.
    let settleScroll;
    function go(i, seconds, resume) {
      const change = !audio.src || index !== i || !problem.hidden;
      generation++;
      problem.hidden = true;
      problem.textContent = "";
      if (change) audio.pause();
      index = i;
      pending = Math.max(0, Math.min(seconds, duration() - 1 / sampleRate));
      if (change) {
        chapter.value = track().id;
        status.textContent = track().label;
        seek.max = duration();
        length.textContent = clock(duration());
        elapsed.textContent = "";
        audio.src = new URL(track().src, url).href;
        rate();
        audio.load();
      } else if (audio.readyState >= 1) {
        audio.currentTime = pending;
        pending = null;
      }
      sync(true);
      // An earlier smooth scroll can finish after a fast seek. Recheck once
      // after it settles, unless the listener has taken over scrolling.
      clearTimeout(settleScroll);
      if (follow.checked) settleScroll = setTimeout(() => {
        if (!panel.hidden && follow.checked) paint();
      }, 550);
      save();
      if (resume && audio.paused) start();
    }
    audio.addEventListener("loadedmetadata", () => {
      if (audio.currentSrc !== new URL(track().src, url).href) return;
      if (Math.abs(audio.duration - duration()) > .08) {
        fail("This recording does not match the text. Please reload the reader.");
        return;
      }
      rate();
      if (pending !== null) audio.currentTime = pending;
      pending = null;
      sync();
    });
    audio.addEventListener("error", () => {
      if (audio.error) fail("Recording unavailable. Press Play to retry or choose another chapter.");
    });
    audio.addEventListener("play", transport);
    audio.addEventListener("pause", () => { transport(); save(); });
    audio.addEventListener("timeupdate", () => sync());
    audio.addEventListener("seeked", () => { sync(); save(); });
    audio.addEventListener("ended", () => {
      if (!audio.ended || panel.hidden) return;
      if (index + 1 < tracks.length) go(index + 1, 0, true);
      else {
        status.textContent = "End of audiobook";
        transport();
        try { localStorage.removeItem(key); } catch {}
      }
    });
    play.addEventListener("click", () => {
      if (!problem.hidden) go(index, position(), true);
      else if (!audio.paused) audio.pause();
      else if (audio.ended) go(0, 0, true);
      else { paint(); start(); }
    });
    function jump(cue, resume = !audio.paused) {
      if (cue) go(cue.track, cue.startFrame / sampleRate, resume);
    }
    prev.addEventListener("click", () => jump(track().cues[active.index - 1] || tracks[index - 1]?.cues.slice(-1)[0]));
    next.addEventListener("click", () => jump(track().cues[active.index + 1] || tracks[index + 1]?.cues[0]));
    chapter.addEventListener("change", () => go(chapter.selectedIndex, 0, !audio.paused));
    speed.addEventListener("change", () => { rate(); save(); });
    seek.addEventListener("input", () => go(index, seek.valueAsNumber, !audio.paused));
    follow.addEventListener("change", () => { if (follow.checked) paint(true); save(); });

    function manual(event) {
      if (panel.hidden || !follow.checked || panel.contains(event.target)) return;
      follow.checked = false;
      save();
    }
    for (const name of ["wheel", "touchmove"]) window.addEventListener(name, manual, { passive: true });
    document.addEventListener("keydown", event => {
      if (panel.hidden) return;
      if (event.key === "Escape" && !document.querySelector("#book-menu[open]") && !event.defaultPrevented) {
        toggle.click();
      } else if (["PageUp", "PageDown", "Home", "End", "ArrowDown", "ArrowUp", " "].includes(event.key)
        && !event.target.closest("button,select,input,summary")) manual(event);
    }, true);
    document.addEventListener("click", event => {
      if (event.target.closest("a[href^='#'],.footer-top")) manual(event);
    });
    book.addEventListener("click", event => {
      if (panel.hidden || event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey ||
          event.altKey || !event.detail || event.target.closest("a,summary,button,input,select") ||
          !window.getSelection()?.isCollapsed) return;
      const { clientX: x, clientY: y } = event;
      const caret = document.caretPositionFromPoint?.(x, y);
      const range = caret ? null : document.caretRangeFromPoint?.(x, y);
      const run = runs.get(caret?.offsetNode ?? range?.startContainer);
      if (!run) return;
      const offset = run.start + (caret?.offset ?? range.startOffset);
      const cue = run.block.cues.find(c => offset >= c.start && offset <= c.stop);
      if (cue && ranges(cue).some(r => [...r.getClientRects()].some(rect =>
        x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom))) jump(cue, true);
    });

    function layout() {
      if (panel.hidden) return;
      root.style.setProperty("--listen-height", panel.offsetHeight + "px");
      paint();
    }
    toggle.addEventListener("click", () => {
      const open = panel.hidden;
      label(open);
      panel.hidden = !open;
      root.classList.toggle("listen-on", open);
      if (open) {
        layout();
        if (audio.ended && index === tracks.length - 1) go(0, 0, false);
        else go(index, position(), false);
        play.focus({ preventScroll: true });
      } else {
        audio.pause();
        save();
        clear();
        root.style.removeProperty("--listen-height");
        toggle.focus({ preventScroll: true });
      }
    });
    document.addEventListener("visibilitychange", () => { if (document.hidden) save(); tick(); });
    window.addEventListener("pagehide", save);
    window.addEventListener("beforeprint", clear);
    window.addEventListener("afterprint", () => paint());
    window.addEventListener("resize", layout);
    if (window.ResizeObserver) {
      const observer = new ResizeObserver(layout);
      observer.observe(panel);
      observer.observe(book);
    }
    document.querySelector("#main").append(panel);
    if (!custom) document.body.append(mark);
    tools.querySelector(".size-tools").before(toggle);
  }

  if (book && tools && window.crypto?.subtle && document.createElement("audio").canPlayType("audio/mpeg")) {
    prepare().then(mount).catch(error => console.warn("Audiobook unavailable.", error));
  }
})();
