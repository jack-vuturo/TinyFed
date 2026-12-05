// TinyFed website: copy buttons, tabs, the landing page's round diagram,
// the sidebar on small screens, the "on this page" highlight, and search.
// No dependencies.
(() => {
  const base = document.documentElement.dataset.base || '';
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  document.documentElement.classList.add('js');

  // ---- Copy code ----
  document.addEventListener('click', async (event) => {
    const button = event.target.closest('.copy');
    if (!button) return;
    const text = $('pre', button.closest('.code')).innerText.replace(/\n$/, '');
    try {
      await navigator.clipboard.writeText(text);
      button.classList.add('copied');
      button.setAttribute('aria-label', 'Copied');
      setTimeout(() => {
        button.classList.remove('copied');
        button.setAttribute('aria-label', 'Copy code');
      }, 1600);
    } catch {
      /* clipboard not available (http, or permission denied): leave the code selectable */
    }
  });

  // ---- Tabs ----
  for (const tabs of $$('[data-tabs]')) {
    const buttons = $$('[role="tab"]', tabs);
    const pill = $('.tab-pill', tabs);
    const current = () => buttons.find((button) => button.getAttribute('aria-selected') === 'true');
    const movePill = () => {
      if (!pill) return;
      pill.style.setProperty('--x', current().offsetLeft + 'px');
      pill.style.setProperty('--w', current().offsetWidth + 'px');
    };
    const select = (chosen) => {
      for (const button of buttons) {
        const on = button === chosen;
        button.setAttribute('aria-selected', String(on));
        button.tabIndex = on ? 0 : -1;
        document.getElementById(button.getAttribute('aria-controls')).hidden = !on;
      }
      tabs.classList.add('switched');
      movePill();
    };
    if (pill) {
      movePill();
      pill.parentElement.classList.add('has-pill');
      addEventListener('resize', movePill);
      document.fonts?.ready.then(movePill);
    }
    buttons.forEach((button, i) => {
      button.addEventListener('click', () => select(button));
      button.addEventListener('keydown', (event) => {
        const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
        if (!step) return;
        const next = buttons[(i + step + buttons.length) % buttons.length];
        select(next);
        next.focus();
      });
    });
  }

  // ---- The round: the hero diagram and the four steps share one clock ----
  const flow = $('[data-round]');
  const steps = $('[data-round-steps]');
  if (flow && steps) {
    const PHASE_MS = 2400; // keep in step with --phase in site.css
    const items = $$('li', steps);
    const visible = new Map();
    let phase = -1;
    let timer = 0;
    const show = (next) => {
      phase = (next + items.length) % items.length;
      items.forEach((item, i) => {
        item.classList.toggle('done', i < phase);
        item.classList.toggle('active', false);
      });
      // Reading a size between the two writes restarts the CSS animations.
      flow.dataset.phase = '';
      void flow.offsetWidth;
      flow.dataset.phase = phase;
      items[phase].classList.add('active');
    };
    const stop = () => {
      clearInterval(timer);
      timer = 0;
    };
    const run = () => {
      timer = setInterval(() => show(phase + 1), PHASE_MS);
    };
    const start = () => {
      const onScreen = [...visible.values()].some(Boolean);
      if (still || timer || document.hidden || !onScreen) return;
      show(phase + 1);
      run();
    };
    steps.classList.add('running');
    for (const button of $$('button', steps)) {
      button.addEventListener('click', () => {
        stop();
        show(Number(button.dataset.phase));
        if (!still) run();
      });
    }
    if (still) show(0);
    else {
      const watch = new IntersectionObserver((entries) => {
        for (const entry of entries) visible.set(entry.target, entry.isIntersecting);
        if ([...visible.values()].some(Boolean)) start();
        else stop();
      });
      // Let the hero's load sequence finish before the first packet leaves.
      setTimeout(() => {
        watch.observe(flow);
        watch.observe(steps);
      }, 1100);
      document.addEventListener('visibilitychange', () => (document.hidden ? stop() : start()));
    }
  }

  // ---- Groups that settle in on scroll ----
  const groups = $$('[data-reveal]');
  if (groups.length) {
    const reveal = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add('in');
        reveal.unobserve(entry.target);
      }
    }, { rootMargin: '0px 0px -12% 0px' });
    for (const group of groups) {
      [...group.children].forEach((child, i) => child.style.setProperty('--i', i));
      reveal.observe(group);
    }
  }

  // ---- Sidebar ----
  const toggle = $('[data-toggle-sidebar]');
  const sidebar = $('#sidebar');
  if (toggle && sidebar) {
    const set = (open) => {
      document.body.classList.toggle('sidebar-open', open);
      toggle.setAttribute('aria-expanded', String(open));
    };
    toggle.addEventListener('click', () => set(!document.body.classList.contains('sidebar-open')));
    document.addEventListener('click', (event) => {
      if (!document.body.classList.contains('sidebar-open')) return;
      if (!sidebar.contains(event.target) && !toggle.contains(event.target)) set(false);
    });
    document.addEventListener('keydown', (event) => event.key === 'Escape' && set(false));
    $('[aria-current="page"]', sidebar)?.scrollIntoView({ block: 'center' });
  }

  // ---- On this page ----
  const tocLinks = $$('.toc a');
  if (tocLinks.length) {
    const headings = tocLinks.map((a) => document.getElementById(decodeURIComponent(a.hash.slice(1)))).filter(Boolean);
    const mark = () => {
      let current = headings[0];
      for (const heading of headings) if (heading.getBoundingClientRect().top < 120) current = heading;
      for (const a of tocLinks) a.classList.toggle('active', a.hash === '#' + current.id);
    };
    addEventListener('scroll', mark, { passive: true });
    mark();
  }

  // ---- Search ----
  const dialog = $('#search');
  const input = $('#search-input');
  const results = $('#search-results');
  const empty = $('#search-empty');
  let index = null;
  let selected = 0;

  const escapeHtml = (text) => text.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
  const highlight = (text, words) => {
    let out = escapeHtml(text);
    for (const word of words) out = out.replace(new RegExp(`(${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi'), '<mark>$1</mark>');
    return out;
  };
  const snippet = (text, words) => {
    const at = Math.max(0, ...words.map((w) => text.toLowerCase().indexOf(w)).filter((i) => i >= 0).slice(0, 1));
    const start = Math.max(0, at - 40);
    return (start ? '…' : '') + text.slice(start, start + 140);
  };

  function search(query) {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length || !index) return [];
    return index
      .map((entry) => {
        const title = (entry.heading || entry.page).toLowerCase();
        const text = entry.text.toLowerCase();
        let score = 0;
        for (const word of words) {
          if (title.includes(word)) score += title.startsWith(word) ? 12 : 8;
          else if (entry.page.toLowerCase().includes(word)) score += 4;
          else if (text.includes(word)) score += 1;
          else return null;
        }
        return { entry, score: score + (entry.heading ? 0 : 1) };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score)
      .slice(0, 8)
      .map(({ entry }) => ({ entry, words }));
  }

  function render() {
    const found = search(input.value);
    selected = 0;
    results.innerHTML = found
      .map(({ entry, words }, i) =>
        `<li role="option" aria-selected="${i === 0}"><a href="${escapeHtml(entry.url)}">` +
        `<small>${escapeHtml(entry.group)}${entry.heading ? ' / ' + escapeHtml(entry.page) : ''}</small>` +
        `<strong>${highlight(entry.heading || entry.page, words)}</strong>` +
        `<span>${highlight(snippet(entry.text, words), words)}</span></a></li>`)
      .join('');
    empty.hidden = found.length > 0;
    if (!found.length && input.value.trim()) empty.textContent = `Nothing found for "${input.value.trim()}".`;
  }

  async function openSearch() {
    if (!dialog || dialog.open) return;
    dialog.showModal();
    input.select();
    if (!index) {
      try {
        index = await (await fetch(base + '/search.json')).json();
      } catch {
        index = [];
        empty.textContent = 'Search could not load. Check your connection and try again.';
      }
      render();
    }
  }

  if (dialog) {
    for (const button of $$('[data-open-search]')) button.addEventListener('click', openSearch);
    document.addEventListener('keydown', (event) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? '');
      if ((event.key === '/' && !typing) || (event.key.toLowerCase() === 'k' && (event.metaKey || event.ctrlKey))) {
        event.preventDefault();
        openSearch();
      }
    });
    input.addEventListener('input', render);
    input.addEventListener('keydown', (event) => {
      const items = $$('li', results);
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (!items.length) return;
        selected = (selected + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        items.forEach((item, i) => item.setAttribute('aria-selected', String(i === selected)));
        items[selected].scrollIntoView({ block: 'nearest' });
      } else if (event.key === 'Enter') {
        event.preventDefault();
        const link = items[selected] && $('a', items[selected]);
        if (link) location.href = link.href;
      }
    });
    dialog.addEventListener('click', (event) => event.target === dialog && dialog.close());
    results.addEventListener('click', () => dialog.close());
  }
})();
