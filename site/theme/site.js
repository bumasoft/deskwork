/* DeskWork docs — the whole of the client-side behaviour.
   No framework, no build step, no network except the search index this site ships with. */
(function () {
  "use strict";

  var body = document.body;
  var root = body.dataset.root || "./";
  var reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ---------------------------------------------------------------- the lamp */

  var themeButton = document.querySelector("[data-theme-toggle]");
  function setTheme(theme, remember) {
    document.documentElement.dataset.theme = theme;
    if (remember) {
      try {
        localStorage.setItem("deskwork-docs-theme", theme);
      } catch (e) {}
    }
    if (themeButton) {
      themeButton.setAttribute("aria-label", theme === "dark" ? "Switch to the light desk" : "Switch to the dark desk");
      themeButton.setAttribute("aria-pressed", String(theme === "dark"));
    }
  }
  setTheme(document.documentElement.dataset.theme || "light", false);
  if (themeButton) {
    themeButton.addEventListener("click", function () {
      setTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark", true);
    });
  }

  /* ---------------------------------------------------------------- the menu, on a small screen */

  var navButton = document.querySelector("[data-nav-toggle]");
  var scrim = document.querySelector(".nav-scrim");
  var sidebar = document.getElementById("sidebar");

  function setNav(open) {
    if (!sidebar) return;
    body.classList.toggle("nav-open", open);
    if (navButton) navButton.setAttribute("aria-expanded", String(open));
    if (scrim) scrim.hidden = !open;
    if (open) {
      var first = sidebar.querySelector("a");
      if (first && window.innerWidth <= 860) first.focus();
    } else if (navButton) navButton.focus();
  }
  if (navButton) {
    navButton.addEventListener("click", function () {
      setNav(!body.classList.contains("nav-open"));
    });
  }
  if (scrim) scrim.addEventListener("click", function () { setNav(false); });
  if (sidebar) {
    sidebar.addEventListener("click", function (e) {
      if (e.target.closest("a") && window.innerWidth <= 860) setNav(false);
    });
  }
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && body.classList.contains("nav-open")) setNav(false);
  });
  window.addEventListener("resize", function () {
    if (window.innerWidth > 860 && body.classList.contains("nav-open")) setNav(false);
  });

  /* ---------------------------------------------------------------- reading progress */

  var bar = document.querySelector(".reading i");
  var article = document.querySelector(".prose");
  function onScroll() {
    if (!bar || !article) return;
    var rect = article.getBoundingClientRect();
    var start = window.scrollY + rect.top;
    var total = article.offsetHeight - window.innerHeight + 160;
    var done = window.scrollY - start + 120;
    var pct = total <= 0 ? 100 : Math.max(0, Math.min(100, (done / total) * 100));
    bar.style.width = pct + "%";
  }
  if (bar && article) {
    var ticking = false;
    window.addEventListener("scroll", function () {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(function () {
        onScroll();
        ticking = false;
      });
    }, { passive: true });
    onScroll();
  }

  /* ---------------------------------------------------------------- "on this page" */

  var tocLinks = Array.prototype.slice.call(document.querySelectorAll("[data-toc]"));
  if (tocLinks.length) {
    var byId = {};
    tocLinks.forEach(function (a) { byId[a.dataset.toc] = a; });
    var headings = tocLinks
      .map(function (a) { return document.getElementById(a.dataset.toc); })
      .filter(Boolean);

    var mark = function (id) {
      tocLinks.forEach(function (a) { a.classList.toggle("active", a.dataset.toc === id); });
    };

    if ("IntersectionObserver" in window) {
      var visible = new Set();
      var observer = new IntersectionObserver(function (entries) {
        entries.forEach(function (en) {
          if (en.isIntersecting) visible.add(en.target.id);
          else visible.delete(en.target.id);
        });
        // the last heading that has crossed the top third of the viewport is the one being read
        var current = null;
        for (var i = 0; i < headings.length; i++) {
          if (headings[i].getBoundingClientRect().top < 180) current = headings[i].id;
          else break;
        }
        if (!current && visible.size) current = headings[0].id;
        if (current) mark(current);
      }, { rootMargin: "-80px 0px -65% 0px", threshold: [0, 1] });
      headings.forEach(function (h) { observer.observe(h); });
    }
  }

  /* ---------------------------------------------------------------- copy a command */

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    return new Promise(function (resolve, reject) {
      var area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      try {
        document.execCommand("copy") ? resolve() : reject(new Error("copy failed"));
      } catch (e) {
        reject(e);
      } finally {
        document.body.removeChild(area);
      }
    });
  }

  document.querySelectorAll(".copy").forEach(function (button) {
    button.addEventListener("click", function () {
      var block = button.closest(".code, .term");
      var code = block && block.querySelector("code, pre");
      if (!code) return;
      copyText(code.innerText.replace(/\n$/, "")).then(function () {
        var label = button.querySelector("span") || button;
        var old = label.textContent;
        button.classList.add("done");
        label.textContent = "Copied";
        setTimeout(function () {
          button.classList.remove("done");
          label.textContent = old === "Copied" ? "Copy" : old;
        }, 1500);
      });
    });
  });

  /* ---------------------------------------------------------------- search */

  var dialog = document.getElementById("search");
  var input = document.getElementById("search-input");
  var results = document.getElementById("search-results");
  var data = null;
  var loading = null;
  var rows = [];
  var active = -1;

  function norm(s) {
    return String(s || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");
  }

  function load() {
    if (data) return Promise.resolve(data);
    if (loading) return loading;
    loading = fetch(root + "search-index.json")
      .then(function (r) {
        if (!r.ok) throw new Error("no index");
        return r.json();
      })
      .then(function (json) {
        data = json.map(function (row) {
          return {
            u: row.u,
            p: row.p,
            s: row.s,
            h: row.h,
            id: row.id,
            x: row.x || "",
            nh: norm(row.h),
            np: norm(row.p + " " + (row.s || "")),
            nx: norm(row.x || ""),
          };
        });
        return data;
      })
      .catch(function () {
        data = [];
        return data;
      });
    return loading;
  }

  function escapeHtml(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function highlight(text, terms) {
    var out = escapeHtml(text);
    terms.forEach(function (term) {
      if (term.length < 2) return;
      var re = new RegExp("(" + term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ")", "gi");
      out = out.replace(re, "<mark>$1</mark>");
    });
    return out;
  }

  function snippet(text, terms) {
    var lower = text.toLowerCase();
    var at = -1;
    for (var i = 0; i < terms.length; i++) {
      var k = lower.indexOf(terms[i]);
      if (k >= 0 && (at < 0 || k < at)) at = k;
    }
    if (at < 0) return text.slice(0, 130);
    var start = Math.max(0, at - 42);
    var cut = text.slice(start, start + 150);
    return (start > 0 ? "…" : "") + cut + (start + 150 < text.length ? "…" : "");
  }

  function search(query) {
    var terms = norm(query).split(/\s+/).filter(Boolean);
    if (!terms.length) return [];
    var scored = [];
    for (var i = 0; i < data.length; i++) {
      var row = data[i];
      var score = 0;
      var everyTerm = true;
      for (var t = 0; t < terms.length; t++) {
        var term = terms[t];
        var hit = 0;
        if (row.nh === term) hit = 120;
        else if (row.nh.indexOf(term) === 0) hit = 90;
        else if (row.nh.indexOf(term) >= 0) hit = 65;
        else if (row.np.indexOf(term) >= 0) hit = 35;
        else if (row.nx.indexOf(term) >= 0) hit = 18;
        if (!hit) everyTerm = false;
        score += hit;
      }
      if (!everyTerm) continue;
      // a whole-phrase hit in the body is worth more than one scattered word
      if (row.nx.indexOf(norm(query)) >= 0) score += 30;
      if (row.h === "Overview" || row.h === row.p) score += 4;
      scored.push({ row: row, score: score });
    }
    scored.sort(function (a, b) { return b.score - a.score; });
    return scored.slice(0, 14).map(function (s) { return s.row; });
  }

  function render(query) {
    var terms = norm(query).split(/\s+/).filter(Boolean);
    if (!query.trim()) {
      results.innerHTML =
        '<p class="search-hint">Search every page of the docs. Try <b>key</b>, <b>marks</b>, <b>build</b> or <b>privacy</b>.</p>';
      rows = [];
      active = -1;
      return;
    }
    if (!data) {
      results.innerHTML = '<p class="search-hint">Opening the index…</p>';
      return;
    }
    var hits = search(query);
    rows = [];
    active = -1;
    if (!hits.length) {
      results.innerHTML =
        '<div class="search-none">Nothing matches <b>' +
        escapeHtml(query) +
        "</b>.<br />Try a shorter word, or <a href=\"" +
        root +
        'troubleshooting/">troubleshooting</a>.</div>';
      return;
    }
    var html = "";
    hits.forEach(function (row, index) {
      var where = row.s ? row.s + " · " : "";
      var body = row.x && row.h !== row.p ? "<p>" + highlight(snippet(row.x, terms), terms) + "</p>" : "";
      html +=
        '<a class="search-row" role="option" id="sr-' +
        index +
        '" href="' +
        root +
        row.u +
        '" data-index="' +
        index +
        '"><b>' +
        highlight(row.h, terms) +
        "</b> <small>" +
        escapeHtml(where + row.p) +
        "</small>" +
        body +
        "</a>";
      rows.push(row);
    });
    results.innerHTML = html;
  }

  function setActive(index) {
    var nodes = results.querySelectorAll(".search-row");
    if (!nodes.length) return;
    active = Math.max(0, Math.min(nodes.length - 1, index));
    nodes.forEach(function (n, i) { n.classList.toggle("active", i === active); });
    var node = nodes[active];
    if (node) {
      node.setAttribute("aria-selected", "true");
      input.setAttribute("aria-activedescendant", node.id);
      node.scrollIntoView({ block: "nearest" });
    }
  }

  function openSearch() {
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    load().then(function () {
      render(input.value);
      setTimeout(function () { input.focus(); }, 10);
    });
  }

  function closeSearch() {
    if (dialog && dialog.open) dialog.close();
  }

  document.querySelectorAll("[data-search-open]").forEach(function (b) {
    b.addEventListener("click", openSearch);
  });
  document.querySelectorAll("[data-search-close]").forEach(function (b) {
    b.addEventListener("click", closeSearch);
  });
  if (dialog) {
    dialog.addEventListener("click", function (e) {
      if (e.target === dialog) closeSearch();
    });
  }
  if (input) {
    input.addEventListener("input", function () { render(input.value); });
    input.addEventListener("keydown", function (e) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActive(active + 1);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActive(active - 1);
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (!rows.length) return;
        var row = rows[active < 0 ? 0 : active];
        if (row) window.location.href = root + row.u;
      }
    });
  }
  if (results) {
    results.addEventListener("mousemove", function (e) {
      var row = e.target.closest(".search-row");
      if (row) setActive(Number(row.dataset.index));
    });
  }

  document.addEventListener("keydown", function (e) {
    var typing = /^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || "");
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      dialog && dialog.open ? closeSearch() : openSearch();
      return;
    }
    if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey && !e.altKey && !(dialog && dialog.open)) {
      e.preventDefault();
      openSearch();
    }
  });

  /* opening search on a page that was loaded with a #fragment should not steal the anchor */
  if (location.hash && document.getElementById(location.hash.slice(1))) {
    // the browser already jumped; nothing to do
  }
})();
/* ---------------------------------------------------------------- enlarge an image */
(function () {
  var links = Array.prototype.slice.call(document.querySelectorAll("a.zoom"));
  var dialog = document.getElementById("lightbox");
  if (!links.length || !dialog) return;

  var img = document.getElementById("lb-img");
  var caption = document.getElementById("lb-caption");
  var count = document.getElementById("lb-count");
  var file = document.getElementById("lb-file");
  var closeBtn = dialog.querySelector("[data-lb-close]");
  var steps = dialog.querySelectorAll("[data-lb-step]");
  var current = links;
  var index = -1;
  var returnFocus = null;

  /* A page-wide gallery is right for an article, but not for the landing page: the two setup
     screenshots are a pair and the hero shot is not part of it. Keep a block together when the
     links share one; fall back to the page. */
  function galleryFor(link) {
    var group = link.closest(".shots, .hero-shot");
    return group ? Array.prototype.slice.call(group.querySelectorAll("a.zoom")) : links;
  }

  function show(i) {
    index = (i + current.length) % current.length;
    var link = current[index];
    var source = link.querySelector("img");
    var figure = link.closest("figure");
    var cap = figure ? figure.querySelector("figcaption") : null;

    img.src = link.getAttribute("href");
    img.alt = source ? source.alt : "";
    caption.textContent = cap ? cap.textContent.replace(/\s+/g, " ").trim() : source ? source.alt : "";
    count.textContent = current.length > 1 ? index + 1 + " / " + current.length : "";
    file.href = link.getAttribute("href");
    steps.forEach(function (b) { b.hidden = current.length < 2; });
  }

  function open(link) {
    returnFocus = document.activeElement;
    current = galleryFor(link);
    show(current.indexOf(link));
    if (!dialog.open) dialog.showModal();
    document.body.classList.add("lb-open");
    if (closeBtn) closeBtn.focus();
  }

  links.forEach(function (link) {
    link.addEventListener("click", function (e) {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      open(link);
    });
  });

  steps.forEach(function (button) {
    button.addEventListener("click", function () {
      show(index + Number(button.dataset.lbStep));
    });
  });

  if (closeBtn) closeBtn.addEventListener("click", function () { dialog.close(); });

  dialog.addEventListener("click", function (e) {
    if (e.target === dialog) dialog.close();
  });

  dialog.addEventListener("close", function () {
    document.body.classList.remove("lb-open");
    if (returnFocus && typeof returnFocus.focus === "function") returnFocus.focus();
    returnFocus = null;
  });

  document.addEventListener("keydown", function (e) {
    if (!dialog.open || !links.length) return;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      show(index - 1);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      show(index + 1);
    }
  });
})();
