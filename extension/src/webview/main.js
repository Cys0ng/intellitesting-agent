// IntelliTesting chat view. Talks to ChatViewProvider (src/chatView.ts) via postMessage.
(function () {
	'use strict';
	const vscode = acquireVsCodeApi();
	const $ = id => document.getElementById(id);

	// ----- icons (inline SVG, drawn on a 24px grid, stroke = currentColor) --------------
	const ICONS = {
		sparkle: '<path d="M12 3.5l1.8 5.1a2 2 0 0 0 1.2 1.2l5.1 1.8-5.1 1.8a2 2 0 0 0-1.2 1.2L12 19.7l-1.8-5.1a2 2 0 0 0-1.2-1.2L3.9 11.6 9 9.8a2 2 0 0 0 1.2-1.2z" fill="currentColor" stroke="none"/><path d="M19 3v3M17.5 4.5h3" />',
		newChat: '<path d="M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6"/><path d="M17.6 3.4a2 2 0 0 1 2.9 2.9L13 13.8l-3.6.8.8-3.6z"/>',
		send: '<path d="M12 19V5M6 11l6-6 6 6"/>',
		stop: '<rect x="5" y="5" width="14" height="14" rx="2.5" fill="currentColor" stroke="none"/>',
		plus: '<path d="M12 5v14M5 12h14"/>',
		x: '<path d="M6 6l12 12M18 6L6 18"/>',
		check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
		play: '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor" stroke-linejoin="round"/>',
		chevron: '<path d="M9.5 6l6 6-6 6"/>',
		copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>',
		file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>',
		spec: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
		cursor: '<path d="M5 3l5.5 16 2.4-6.6L19.5 10z"/>',
		alert: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17h.01"/>',
		info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5h.01"/>',
		list: '<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>',
		flask: '<path d="M9 3h6M10 3v6L4.8 18.2A1.8 1.8 0 0 0 6.4 21h11.2a1.8 1.8 0 0 0 1.6-2.8L14 9V3M7.5 14h9"/>',
		save: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
		search: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>',
		book: '<path d="M4 5a2 2 0 0 1 2-2h13v15H6a2 2 0 0 0-2 2z"/><path d="M4 20a2 2 0 0 0 2 1h13"/>',
		dot: '<circle cx="12" cy="12" r="3" fill="currentColor" stroke="none"/>',
		target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3.5"/>',
		code: '<path d="M9 8l-4 4 4 4M15 8l4 4-4 4"/>',
		bulb: '<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z"/>',
	};
	function icon(name) {
		const span = document.createElement('span');
		span.dataset.icon = name;
		span.innerHTML = svg(name);
		return span;
	}
	function svg(name) {
		return '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICONS[name] || '') + '</svg>';
	}
	function hydrateIcons(root) {
		root.querySelectorAll('[data-icon]:empty').forEach(e => { e.innerHTML = svg(e.dataset.icon); });
	}
	hydrateIcons(document);

	// ----- elements and state -----------------------------------------------------------
	const chat = $('chat');
	const welcome = $('welcome');
	const input = $('instruction-input');
	const specInput = $('spec-input');
	const specPanel = $('spec-panel');
	const specBtn = $('toggle-spec-btn');
	const sendBtn = $('send-btn');
	const stopBtn = $('stop-btn');

	const state = { file: null, language: null, spec: '', selection: null, busy: false };
	let live = null;      // the "thinking" block of the current agent run
	let suiteSeq = 0;     // ids for generated suites, so test results find their rows
	const suites = {};

	// ----- small helpers ----------------------------------------------------------------
	function el(tag, cls, text) {
		const e = document.createElement(tag);
		if (cls) { e.className = cls; }
		if (text !== undefined && text !== null) { e.textContent = text; }
		return e;
	}
	function button(cls, content, onClick, title) {
		const b = el('button', cls);
		(Array.isArray(content) ? content : [content]).forEach(c => b.append(typeof c === 'string' ? document.createTextNode(c) : c));
		if (title) { b.title = title; b.setAttribute('aria-label', title); }
		b.addEventListener('click', e => { e.stopPropagation(); onClick(e); });
		return b;
	}
	function escapeHtml(s) {
		return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
	}
	function formatMs(ms) { return ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(1) + ' s'; }
	function plural(n, word) { return n + ' ' + word + (n === 1 ? '' : /(x|s|ch)$/.test(word) ? 'es' : 's'); }
	function scrollToEnd() { requestAnimationFrame(() => { chat.scrollTop = chat.scrollHeight; }); }
	function hljsLanguage(language) {
		const l = (language || '').toLowerCase();
		return { java: 'java', python: 'python', py: 'python', typescript: 'typescript', ts: 'typescript', javascript: 'javascript', js: 'javascript', json: 'json' }[l] || 'plaintext';
	}
	function highlight(code) {
		if (!window.hljs) { return; }
		delete code.dataset.highlighted;
		try { window.hljs.highlightElement(code); } catch (e) { /* leave plain */ }
	}

	function toast(text, level) {
		const t = el('div', 'toast ' + (level || 'info'));
		t.append(icon(level === 'error' ? 'alert' : level === 'warning' ? 'alert' : 'info'), el('span', null, text));
		t.title = 'Click to dismiss';
		t.onclick = () => t.remove();
		$('toasts').appendChild(t);
		setTimeout(() => t.remove(), level === 'error' ? 9000 : 4500);
	}

	// ----- markdown (safe subset) ---------------------------------------------------------

	/** Fenced code, headings, bullet and numbered lists, bold, italics and inline code. */
	function renderMarkdown(container, text) {
		container.classList.add('md');
		const parts = String(text || '').split(/```([\w+-]*)[^\n]*\n?([\s\S]*?)```/g);
		for (let i = 0; i < parts.length; i += 3) {
			const prose = parts[i];
			if (prose.trim()) { container.insertAdjacentHTML('beforeend', proseHtml(prose)); }
			if (i + 2 < parts.length) { container.appendChild(codeBlock(parts[i + 2].replace(/\n$/, ''), parts[i + 1])); }
		}
	}
	function inline(s) {
		return escapeHtml(s)
			.replace(/`([^`\n]+)`/g, '<code>$1</code>')
			.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
			.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, '$1<em>$2</em>');
	}
	function proseHtml(text) {
		const out = [];
		let list = null; let para = [];
		const flushPara = () => { if (para.length) { out.push('<p>' + para.map(inline).join('<br>') + '</p>'); para = []; } };
		const flushList = () => { if (list) { out.push('<' + list.tag + '>' + list.items.map(i => '<li>' + inline(i) + '</li>').join('') + '</' + list.tag + '>'); list = null; } };
		for (const raw of text.split('\n')) {
			const line = raw.trimEnd();
			let m;
			if (!line.trim()) { flushPara(); flushList(); continue; }
			if ((m = /^\s*(#{1,6})\s+(.*)$/.exec(line))) {
				flushPara(); flushList();
				out.push('<h4>' + inline(m[2].replace(/^[\u2600-\u27BF\uFE0F\u{1F300}-\u{1FAFF}\s]+/u, '')) + '</h4>');
			} else if ((m = /^\s*[-*•]\s+(.*)$/.exec(line))) {
				flushPara();
				if (!list || list.tag !== 'ul') { flushList(); list = { tag: 'ul', items: [] }; }
				list.items.push(m[1]);
			} else if ((m = /^\s*\d+[.)]\s+(.*)$/.exec(line))) {
				flushPara();
				if (!list || list.tag !== 'ol') { flushList(); list = { tag: 'ol', items: [] }; }
				list.items.push(m[1]);
			} else if (list && /^\s{2,}\S/.test(raw)) {
				list.items[list.items.length - 1] += ' ' + line.trim();
			} else {
				flushList();
				para.push(line);
			}
		}
		flushPara(); flushList();
		return out.join('');
	}

	/** A code block with a header showing the language and a copy button. */
	function codeBlock(text, language, opts) {
		opts = opts || {};
		const wrap = el('div', 'code-block');
		const head = el('div', 'code-head');
		head.appendChild(el('span', null, opts.label || (language || 'text')));
		const actions = el('div', 'actions');
		(opts.actions || []).forEach(a => actions.appendChild(a));
		const pre = el('pre');
		const code = el('code', 'language-' + hljsLanguage(language), text);
		actions.appendChild(button('icon-btn small', icon('copy'), () => {
			navigator.clipboard.writeText(code.textContent).then(() => toast('Copied to clipboard.'));
		}, 'Copy'));
		head.appendChild(actions);
		pre.appendChild(code);
		if (opts.editable) {
			pre.contentEditable = 'plaintext-only';
			pre.spellcheck = false;
			pre.title = 'Editable: your changes are used when you run or apply';
			pre.addEventListener('blur', () => { code.textContent = code.textContent; highlight(code); });
		}
		wrap.append(head, pre);
		highlight(code);
		wrap.code = code;
		return wrap;
	}

	// ----- busy state, header, composer -------------------------------------------------

	function setBusy(value) {
		state.busy = value;
		sendBtn.hidden = value;
		stopBtn.hidden = !value;
		if (value) { startThinking(); } else { finishThinking(); }
		updateSend();
	}

	function setContext() {
		const chip = $('context-chip');
		if (state.file) {
			let text = state.file.split(/[\\/]/).pop();
			if (state.selection) { text += ' · lines ' + (state.selection.start + 1) + '–' + (state.selection.end + 1); }
			$('context-text').textContent = text;
			chip.title = state.file;
			chip.hidden = false;
		} else {
			chip.hidden = true;
		}
		$('spec-chip').hidden = !state.spec;
		input.placeholder = state.file ? 'Ask a follow-up, or describe what else to test' : 'Select code in the editor to start';
	}

	function updateSend() {
		sendBtn.disabled = state.busy || (!input.value.trim() && !specInput.value.trim());
	}

	function send() {
		const text = input.value.trim();
		const spec = specInput.value.trim();
		if (!text && !spec) { return; }
		if (state.busy) { toast('The agent is still working. Stop it first, or wait.', 'warning'); return; }
		vscode.postMessage({ command: 'userMessage', text, specification: spec });
		if (spec) { state.spec = spec; $('spec-chip').hidden = false; } // failures now read as spec mismatches
		input.value = '';
		specInput.value = '';
		showSpec(false);
		autosize();
		updateSend();
	}

	function autosize() {
		input.style.height = 'auto';
		input.style.height = Math.min(input.scrollHeight, 180) + 'px';
	}

	function showSpec(show) {
		specPanel.hidden = !show;
		specBtn.classList.toggle('active', show);
		if (show) { specInput.focus(); }
	}

	// ----- agent timeline ("thinking") ----------------------------------------------------

	const STEP_ICONS = { start: 'dot', think: 'bulb', analyze: 'search', read: 'book', run: 'play', pass: 'check', fail: 'x', plan: 'list', submit: 'check', error: 'alert' };
	const LIVE_LABEL = { start: 'Starting…', think: 'Thinking…', analyze: 'Analysing the code…', read: 'Reading files…', run: 'Running the tests…', fail: 'Fixing failing tests…', pass: 'Wrapping up…', plan: 'Drafting a test plan…', submit: 'Finishing…' };

	function stepRow(step) {
		const li = el('li', 'step ' + (step.kind || ''));
		const dot = el('span', 'step-dot');
		dot.appendChild(icon(STEP_ICONS[step.kind] || 'dot'));
		li.append(dot, el('span', 'step-title', step.title), el('span', 'step-time', step.atMs !== undefined ? formatMs(step.atMs) : ''));
		if (step.detail) { li.appendChild(el('pre', 'step-detail', step.detail)); }
		return li;
	}

	function summarize(steps, durationMs) {
		const runs = steps.filter(s => s.kind === 'run').length;
		const fixes = steps.filter(s => s.kind === 'fail').length;
		let text = 'Worked for ' + (durationMs ? formatMs(durationMs) : plural(steps.length, 'step'));
		const extra = [];
		if (runs) { extra.push(plural(runs, 'test run')); }
		if (fixes) { extra.push(plural(fixes, 'fix')); }
		if (extra.length) { text += ' · ' + extra.join(', '); }
		return text;
	}

	function thinkingBlock(open) {
		const row = el('div', 'msg trace-row');
		const avatar = el('span', 'avatar');
		avatar.appendChild(icon('sparkle'));
		const box = el('div', 'thinking' + (open ? ' open' : ''));
		const head = el('button', 'thinking-head');
		const lead = el('span');
		const label = el('span', 'label');
		const elapsed = el('span', 'elapsed');
		const chev = icon('chevron');
		chev.classList.add('chev');
		head.append(lead, label, elapsed, chev);
		head.onclick = () => box.classList.toggle('open');
		const body = el('div', 'thinking-body');
		const list = el('ol', 'steps');
		body.appendChild(list);
		box.append(head, body);
		row.append(avatar, box);
		return { row, box, lead, label, elapsed, list };
	}

	function renderTrace(steps, durationMs) {
		const t = thinkingBlock(false);
		t.lead.appendChild(icon('check'));
		t.lead.style.color = 'var(--pass)';
		t.label.textContent = summarize(steps, durationMs);
		steps.forEach(s => t.list.appendChild(stepRow(s)));
		return t.row;
	}

	function startThinking() {
		if (live) { return; }
		hideWelcome();
		const t = thinkingBlock(true);
		t.box.classList.add('live');
		t.lead.appendChild(el('span', 'spinner'));
		t.label.textContent = 'Starting…';
		const pending = el('li', 'step pending');
		const dot = el('span', 'step-dot');
		dot.appendChild(el('span', 'spinner'));
		pending.append(dot, el('span', 'step-title muted', 'Waiting for the model…'), el('span', 'step-time', ''));
		t.list.appendChild(pending);
		chat.appendChild(t.row);
		live = Object.assign(t, { pending, steps: [], started: Date.now() });
		live.timer = setInterval(() => { live && (live.elapsed.textContent = formatMs(Math.round((Date.now() - live.started) / 100) * 100)); }, 100);
		scrollToEnd();
	}

	function addLiveStep(step) {
		if (!live) { startThinking(); }
		live.steps.push(step);
		live.list.insertBefore(stepRow(step), live.pending);
		live.label.textContent = LIVE_LABEL[step.kind === 'run' || step.kind === 'fail' ? step.kind : 'think'] || step.title;
		if (step.kind === 'run' || step.kind === 'analyze' || step.kind === 'read' || step.kind === 'plan') { live.label.textContent = step.title.replace(/\.*$/, '…'); }
		live.pending.querySelector('.step-title').textContent = LIVE_LABEL[step.kind] || 'Thinking…';
		scrollToEnd();
	}

	function finishThinking() {
		if (!live) { return; }
		clearInterval(live.timer);
		const last = live.steps[live.steps.length - 1];
		const duration = last && last.atMs !== undefined ? last.atMs : Date.now() - live.started;
		live.pending.remove();
		if (live.steps.length === 0) {
			live.row.remove();
		} else {
			live.box.classList.remove('live', 'open');
			live.lead.replaceChildren(icon('check'));
			live.lead.style.color = 'var(--pass)';
			live.label.textContent = summarize(live.steps, duration);
			live.elapsed.textContent = '';
		}
		live = null;
	}

	// ----- conversation entries -----------------------------------------------------------

	function hideWelcome() { welcome.hidden = true; }

	function assistantRow(cls) {
		const row = el('div', 'msg ' + (cls || 'assistant'));
		const avatar = el('span', 'avatar');
		avatar.appendChild(icon('sparkle'));
		const body = el('div', 'msg-body');
		row.append(avatar, body);
		return { row, body };
	}

	function addEntry(entry) {
		hideWelcome();
		let node;
		if (entry.role === 'trace') {
			node = renderTrace(entry.steps || [], entry.durationMs);
		} else if (entry.role === 'user') {
			node = el('div', 'msg user');
			const bubble = el('div', 'bubble');
			let text = entry.display || entry.content;
			if (text.startsWith('[Spec Provided]\n')) {
				text = text.slice('[Spec Provided]\n'.length);
				const chip = el('span', 'chip accent');
				chip.append(icon('spec'), 'Specification attached');
				bubble.appendChild(chip);
			}
			if (text.trim()) { const md = el('div'); renderMarkdown(md, text); bubble.appendChild(md); }
			node.appendChild(bubble);
		} else if (entry.role === 'system') {
			node = el('div', 'msg system');
			const t = el('span', 'sys-text');
			t.append(icon('flask'), el('span', null, entry.content));
			node.appendChild(t);
		} else if (entry.role === 'error') {
			const a = assistantRow('error');
			const card = el('div', 'error-card');
			const text = el('div');
			renderMarkdown(text, entry.content);
			card.append(icon('alert'), text);
			a.body.appendChild(card);
			node = a.row;
		} else {
			const a = assistantRow();
			if (entry.isCode) {
				try {
					renderSuite(a.body, JSON.parse(entry.content), entry.suggestedPath, entry.language || state.language);
				} catch (e) {
					renderMarkdown(a.body, 'Could not read the generated tests: ' + e.message);
				}
			} else {
				renderMarkdown(a.body, entry.display || entry.content);
				if (entry.proposedPlan) { renderPlan(a.body, entry.proposedPlan); }
			}
			node = a.row;
		}
		chat.appendChild(node);
		scrollToEnd();
	}

	// ----- shared panel pieces --------------------------------------------------------------

	function panel(iconName, title, subtitle) {
		const p = el('div', 'panel');
		const head = el('div', 'panel-head');
		const ic = el('span', 'panel-icon');
		ic.appendChild(icon(iconName));
		const titles = el('div', 'titles');
		titles.appendChild(el('span', 'panel-title', title));
		if (subtitle) {
			const sub = el('span', 'panel-sub');
			sub.append(icon('file'), el('span', null, subtitle));
			sub.title = subtitle;
			titles.appendChild(sub);
		}
		head.append(ic, titles);
		const stats = el('div', 'panel-stats');
		const select = el('label', 'panel-select');
		const all = el('input', 'check');
		all.type = 'checkbox';
		const selectText = el('span');
		select.append(all, selectText);
		const list = el('div', 'panel-list');
		const foot = el('div', 'panel-foot');
		p.append(head, stats, select, list, foot);
		return { p, stats, all, selectText, list, foot };
	}

	function wireSelectAll(parts, items, noun, onChange) {
		const update = () => {
			const n = items.filter(i => i.box.checked).length;
			parts.all.checked = n === items.length;
			parts.all.indeterminate = n > 0 && n < items.length;
			parts.selectText.textContent = n + ' of ' + plural(items.length, noun) + ' selected';
			onChange(n);
		};
		parts.all.onchange = () => { items.forEach(i => { i.box.checked = parts.all.checked; i.item.classList.toggle('rejected', !i.box.checked); }); update(); };
		return update;
	}

	function itemShell(onToggle) {
		const item = el('div', 'item');
		const row = el('div', 'item-row');
		const box = el('input', 'check');
		box.type = 'checkbox';
		box.checked = true;
		box.title = 'Include';
		box.addEventListener('click', e => e.stopPropagation());
		box.addEventListener('change', () => { item.classList.toggle('rejected', !box.checked); onToggle(); });
		const main = el('div', 'item-main');
		const actions = el('div', 'item-actions');
		const chev = icon('chevron');
		chev.classList.add('chev');
		row.append(box, main, actions, chev);
		row.onclick = () => item.classList.toggle('open');
		const detail = el('div', 'item-detail');
		item.append(row, detail);
		return { item, row, box, main, actions, detail };
	}

	// ----- card helpers -------------------------------------------------------------------------

	const KINDS = {
		happy: { label: 'Happy path', icon: 'check' },
		boundary: { label: 'Boundary', icon: 'target' },
		error: { label: 'Error case', icon: 'alert' },
	};
	/** The kind of a scenario: from the agent when it says, otherwise guessed from the wording. */
	function kindOf(declared, text) {
		const k = String(declared || '').toLowerCase();
		if (KINDS[k]) { return k; }
		const t = String(text || '').toLowerCase();
		if (/reject|invalid|throw|exception|\bnull\b|negative|unknown|error|empty|illegal/.test(t)) { return 'error'; }
		if (/bound|exact|minimum|maximum|threshold|limit|edge|zero|round|\bat\b \d/.test(t)) { return 'boundary'; }
		return 'happy';
	}
	function kindPill(kind) {
		const pill = el('span', 'kind-pill ' + kind);
		pill.append(icon(KINDS[kind].icon), KINDS[kind].label);
		return pill;
	}
	/** testFreeShipping_ExactlyFifty -> "Free shipping · exactly fifty" */
	function humanize(id) {
		const parts = String(id || '').replace(/^test_?/i, '').split('_').filter(Boolean)
			.map(p => p.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').toLowerCase());
		const text = parts.join(' · ');
		return text ? text[0].toUpperCase() + text.slice(1) : String(id || '');
	}
	function section(label, iconName) {
		const s = el('div', 'card-section');
		const h = el('div', 'card-label');
		h.append(icon(iconName), label);
		s.appendChild(h);
		return s;
	}

	/** Previous / next buttons, a row of jump dots and a counter, used to page through long lists. */
	function pager(label) {
		const nav = el('div', 'pager');
		const prev = button('icon-btn small pager-prev', icon('chevron'), () => {}, 'Previous ' + label);
		const dots = el('div', 'pager-dots');
		const next = button('icon-btn small', icon('chevron'), () => {}, 'Next ' + label);
		const count = el('span', 'pager-count');
		const bar = el('div', 'pager-bar');
		const fill = el('div', 'pager-fill');
		bar.appendChild(fill);
		nav.append(bar, prev, dots, next, count);
		return { nav, prev, dots, next, count, progress: f => { fill.style.width = Math.round(f * 100) + '%'; } };
	}

	/** Left / right arrow keys page through a panel, except while typing in it. */
	function arrowKeys(panelEl, onPrev, onNext) {
		panelEl.tabIndex = 0;
		panelEl.addEventListener('keydown', e => {
			if (e.target.isContentEditable || /INPUT|TEXTAREA/.test(e.target.tagName)) { return; }
			if (e.key === 'ArrowLeft') { e.preventDefault(); onPrev(); }
			if (e.key === 'ArrowRight') { e.preventDefault(); onNext(); }
		});
	}

	// ----- proposed plan ----------------------------------------------------------------------

	function renderPlan(container, plan) {
		const parts = panel('list', 'Proposed test plan');
		const items = [];
		const generate = button('btn primary grow', [icon('sparkle'), 'Generate tests'], () => {
			const approved = items.filter(i => i.box.checked).map(i => ({
				scenario: i.scenario.textContent.trim(),
				inputs: i.inputs.textContent.trim(),
				expected_output: i.expected.textContent.trim(),
			}));
			if (approved.length === 0) { toast('Select at least one scenario first.', 'warning'); return; }
			if (state.busy) { toast('The agent is still working. Stop it first, or wait.', 'warning'); return; }
			const text = 'I have approved the following test plan. Please generate the code for these cases:\n' + JSON.stringify(approved, null, 2);
			vscode.postMessage({ command: 'userMessage', text, display: 'Generate tests for ' + plural(approved.length, 'approved scenario') + '.' });
		});
		parts.foot.appendChild(generate);
		const update = wireSelectAll(parts, items, 'scenario', n => {
			generate.disabled = n === 0;
			generate.lastChild.textContent = n ? 'Generate ' + plural(n, 'test') : 'Generate tests';
		});
		parts.stats.remove();

		plan.forEach(p => {
			const s = itemShell(() => update());
			const editable = (cls, text) => {
				const v = el('div', 'editable ' + cls, text);
				v.contentEditable = 'plaintext-only';
				v.spellcheck = false;
				v.title = 'Click to edit';
				return v;
			};
			const kind = kindOf(p.category, p.scenario + ' ' + p.expected_output);
			s.item.classList.add('kind-' + kind);
			s.main.appendChild(kindPill(kind));
			const scenario = editable('card-title', p.scenario);
			s.main.appendChild(scenario);

			// Given -> Expect, drawn as a small flow.
			const flow = el('div', 'flow');
			const given = el('div', 'flow-box');
			const givenHead = el('div', 'card-label');
			givenHead.append(icon('list'), 'Given');
			const inputs = editable('flow-value inputs', String(p.inputs || '').split(/\s*;\s*|\s*,\s+(?=\w+\s*=)/).filter(Boolean).join('\n') || '—');
			given.append(givenHead, inputs);
			const arrow = el('div', 'flow-arrow');
			arrow.appendChild(icon('chevron'));
			const expect = el('div', 'flow-box expect');
			const expectHead = el('div', 'card-label');
			expectHead.append(icon('target'), 'Expect');
			const expected = editable('flow-value', p.expected_output);
			expect.append(expectHead, expected);
			flow.append(given, arrow, expect);
			s.detail.appendChild(flow);

			if (p.rationale) {
				const why = el('div', 'why');
				why.append(icon('bulb'), el('span', null, p.rationale));
				s.detail.appendChild(why);
			}
			s.detail.appendChild(el('div', 'muted small hint', 'Click any value to edit it. Untick a scenario to leave it out.'));
			parts.list.appendChild(s.item);
			items.push(Object.assign(s, {
				scenario,
				inputs: { get textContent() { return inputs.textContent.split(/\n+/).map(x => x.trim()).filter(Boolean).join('; '); } },
				expected,
			}));
		});
		update();

		// One scenario card at a time, the same way as generated tests.
		if (items.length > 0) {
			let page = 0;
			const nav = pager('scenario');
			items.forEach(it => { it.item.classList.add('card', 'open'); it.row.onclick = null; });
			parts.list.classList.add('deck');
			const go = i => {
				page = Math.max(0, Math.min(items.length - 1, i));
				items.forEach((it, k) => { it.item.hidden = k !== page; });
				nav.dots.hidden = items.length > 60;
				nav.dots.replaceChildren(...items.map((it, k) =>
					button('pager-dot' + (it.box.checked ? '' : ' off') + (k === page ? ' active' : ''), [], () => go(k), it.scenario.textContent)));
				nav.count.textContent = (page + 1) + ' / ' + items.length;
				nav.progress((page + 1) / items.length);
				nav.prev.disabled = page === 0;
				nav.next.disabled = page === items.length - 1;
			};
			items.forEach(it => it.box.addEventListener('change', () => go(page)));
			nav.prev.onclick = () => go(page - 1);
			nav.next.onclick = () => go(page + 1);
			arrowKeys(parts.p, () => go(page - 1), () => go(page + 1));
			parts.list.after(nav.nav);
			go(0);
		}
		container.appendChild(parts.p);
	}

	// ----- generated suite --------------------------------------------------------------------

	/** Name the test runner reports for a test: the method / function name in its code. */
	function testName(tc) {
		const m = /\bdef\s+(test\w*)\s*\(/.exec(tc.code) || /\bvoid\s+(\w+)\s*\(/.exec(tc.code);
		return m ? m[1] : tc.id;
	}

	/** Build a runnable test file from the shared setup and some test bodies. */
	function assemble(language, setup, bodies) {
		let head = String(setup || '').trimEnd();
		if (language === 'python') {
			return head + '\n\n\n' + bodies.map(b => b.trimEnd()).join('\n\n\n') + '\n';
		}
		// The setup should leave the class open, but models sometimes close it. Only drop a final
		// brace that closes the class: a helper method at the end also ends with '}'.
		if (head.endsWith('}') && braceDepth(head) <= 0) { head = head.slice(0, -1).trimEnd(); }
		return head + '\n\n' + bodies.join('\n\n') + '\n}\n';
	}

	/** Open minus closed braces, ignoring those inside strings, chars and comments. */
	function braceDepth(code) {
		const stripped = code
			.replace(/\/\*[\s\S]*?\*\//g, '')
			.replace(/\/\/.*$/gm, '')
			.replace(/"(?:\\.|[^"\\])*"/g, '""')
			.replace(/'(?:\\.|[^'\\])*'/g, "''");
		let depth = 0;
		for (const ch of stripped) { if (ch === '{') { depth++; } else if (ch === '}') { depth--; } }
		return depth;
	}

	function renderSuite(container, data, suggestedPath, language) {
		const suiteId = 'suite-' + (++suiteSeq);
		const n = (data.test_cases || []).length;
		const intro = el('div', 'md');
		intro.innerHTML = '<p>I wrote ' + plural(n, 'test') + '. Run them here, ask me to fix any that fail, then apply the ones you want.</p>';
		container.appendChild(intro);

		const parts = panel('flask', 'Generated tests', suggestedPath);
		const tests = [];
		const chosen = () => tests.filter(t => t.box.checked);
		const code = list => assemble(language, data.imports_and_setup, list.map(t => t.block.code.textContent));
		const run = list => {
			if (list.length === 0) { toast('Select at least one test first.', 'warning'); return; }
			vscode.postMessage({ command: 'runTests', suite: suiteId, language, ids: list.map(t => t.name), code: code(list) });
		};
		const runBtn = button('btn secondary', [icon('play'), 'Run'], () => run(chosen()), 'Run the selected tests locally');
		const applyBtn = button('btn primary grow', [icon('save'), 'Apply to file'], () => {
			const list = chosen();
			if (list.length === 0) { toast('Select at least one test first.', 'warning'); return; }
			vscode.postMessage({ command: 'applyTest', code: code(list), path: suggestedPath, count: list.length });
		}, 'Preview the test file as a diff, then save it');
		parts.foot.append(runBtn, applyBtn);

		// One test card at a time. The stat chips double as filters, and the dots jump to a test.
		const view = { filter: 'all', current: null };
		const FILTERS = {
			all: () => true,
			pass: t => t.status === 'pass',
			fail: t => t.status === 'fail',
			error: t => t.status === 'error',
		};
		const shown = () => tests.filter(FILTERS[view.filter]);
		const nav = pager('test');
		const show = t => {
			if (!tests.length) { nav.nav.hidden = true; return; }
			const list = shown();
			if (!list.length) { view.filter = 'all'; return show(t); }
			view.current = list.includes(t) ? t : list[0];
			const i = list.indexOf(view.current);
			tests.forEach(x => { x.item.hidden = x !== view.current; });
			nav.dots.hidden = list.length > 60;
			nav.dots.replaceChildren(...list.map((x, k) => {
				const d = button('pager-dot ' + x.status + (k === i ? ' active' : ''), [], () => show(x), x.name);
				return d;
			}));
			nav.count.textContent = (i + 1) + ' / ' + list.length;
			nav.progress((i + 1) / list.length);
			nav.prev.disabled = i === 0;
			nav.next.disabled = i === list.length - 1;
		};
		const step = d => { const list = shown(); show(list[list.indexOf(view.current) + d] || view.current); };
		nav.prev.onclick = () => step(-1);
		nav.next.onclick = () => step(1);
		arrowKeys(parts.p, () => step(-1), () => step(1));

		const refreshStats = () => {
			const c = { pass: 0, fail: 0, error: 0, running: 0 };
			tests.forEach(t => { if (c[t.status] !== undefined) { c[t.status]++; } });
			if (view.filter !== 'all' && !c[view.filter]) { view.filter = 'all'; }
			parts.stats.replaceChildren();
			const stat = (cls, ic, text, filter) => {
				const s = filter ? button('stat filter ' + cls + (view.filter === filter ? ' active' : ''), [], () => {
					view.filter = view.filter === filter && filter !== 'all' ? 'all' : filter;
					refreshStats();
				}, filter === 'all' ? 'Show all tests' : 'Show only these') : el('span', 'stat ' + cls);
				if (ic) { s.appendChild(icon(ic)); }
				s.append(text);
				parts.stats.appendChild(s);
			};
			stat('', 'flask', plural(tests.length, 'test'), 'all');
			if (c.running) { stat('', null, c.running + ' running'); }
			if (c.pass) { stat('pass', 'check', c.pass + ' passed', 'pass'); }
			if (c.fail) { stat('fail', 'x', c.fail + ' failed', 'fail'); }
			if (c.error) { stat('error', 'alert', c.error + ' error', 'error'); }
			if (view.current) { show(view.current); }
		};
		const update = wireSelectAll(parts, tests, 'test', k => {
			runBtn.disabled = applyBtn.disabled = k === 0;
			applyBtn.lastChild.textContent = k === tests.length ? 'Apply to file' : 'Apply ' + k + ' to file';
		});

		(data.test_cases || []).forEach(tc => {
			const t = testItem(tc, language, () => update(), () => run([t]), refreshStats);
			t.item.classList.add('card', 'open');
			t.row.onclick = null;
			tests.push(t);
			parts.list.appendChild(t.item);
		});
		parts.list.classList.add('deck');
		parts.list.after(nav.nav);
		suites[suiteId] = {
			tests,
			// After a run, open the first failing test so the problem is in view.
			onResults: () => {
				const bad = tests.find(t => t.status === 'fail' || t.status === 'error');
				if (bad && !FILTERS[view.filter](bad)) { view.filter = 'all'; }
				refreshStats();
				if (bad) { show(bad); }
			},
		};
		update();
		show(tests[0]);
		refreshStats();
		container.appendChild(parts.p);
	}

	function testItem(tc, language, onToggle, onRun, onStatus) {
		const s = itemShell(onToggle);
		const t = Object.assign(s, { name: testName(tc), status: 'idle' });
		t.statusEl = el('span', 'status idle');
		t.statusEl.title = 'Not run yet';
		s.row.insertBefore(t.statusEl, s.main);
		const kind = kindOf('', tc.id + ' ' + (tc.intent || '') + ' ' + (tc.expected_behavior || ''));
		s.item.classList.add('kind-' + kind);
		const tags = el('div', 'card-tags');
		t.statusText = el('span', 'status-text idle', 'Not run yet');
		tags.append(kindPill(kind), t.statusText);
		s.main.append(tags, el('div', 'card-title', humanize(tc.id)), el('span', 'item-name', tc.id));
		s.actions.appendChild(button('btn secondary small', [icon('play'), 'Run'], onRun, 'Run this test'));

		if (tc.intent) { s.detail.appendChild(el('p', 'card-intent', tc.intent)); }
		if (tc.expected_behavior) {
			const exp = section('Expected behaviour', 'target');
			exp.classList.add('callout');
			const body = el('div');
			renderMarkdown(body, tc.expected_behavior);
			exp.appendChild(body);
			s.detail.appendChild(exp);
		}
		t.failure = el('div', 'failure');
		t.failure.hidden = true;
		s.detail.appendChild(t.failure);
		const codeSec = section('Test code', 'code');
		t.block = codeBlock(tc.code, language, { editable: true, label: hljsLanguage(language) === 'plaintext' ? 'test' : language });
		codeSec.appendChild(t.block);
		s.detail.appendChild(codeSec);

		t.setStatus = (status, message) => {
			t.status = status;
			t.statusEl.className = 'status ' + status;
			t.statusEl.replaceChildren();
			const titles = { idle: 'Not run yet', running: 'Running…', pass: 'Passed', fail: 'Failed', error: 'Could not run' };
			t.statusEl.title = titles[status] || '';
			if (status === 'running') { t.statusEl.appendChild(el('span', 'spinner')); }
			if (status === 'pass') { t.statusEl.appendChild(icon('check')); }
			if (status === 'fail') { t.statusEl.appendChild(icon('x')); }
			if (status === 'error') { t.statusEl.appendChild(icon('alert')); }
			t.statusText.className = 'status-text ' + status;
			t.statusText.textContent = { idle: 'Not run yet', running: 'Running…', pass: 'Passed', fail: 'Failed', error: 'Could not run' }[status] || '';

			const bad = status === 'fail' || status === 'error';
			t.failure.hidden = !bad;
			t.failure.className = 'failure' + (status === 'error' ? ' error' : '');
			t.failure.replaceChildren();
			if (bad) {
				const head = el('div', 'failure-head');
				head.append(icon(status === 'fail' ? 'x' : 'alert'), el('span', 'spacer', status === 'fail' ? (state.spec ? 'Code differs from the spec' : 'Test failed') : 'Could not compile or run'));
				head.appendChild(button('btn ghost small fix-btn', [icon('sparkle'), 'Ask agent to fix'],
					() => askToFix(tc.id, status, message, t.block.code.textContent)));
				const text = (message || '').replace(/\t/g, '  ').trim();
				t.failure.appendChild(head);
				// "expected:<62.50> but was:<67.49>" becomes a side-by-side comparison.
				const cmp = /expected:?\s*<([\s\S]*?)>\s*but was:?\s*<([\s\S]*?)>/.exec(text)
					|| /assert\s+(.+?)\s*==\s*(.+)$/m.exec(text);
				if (cmp) {
					const diff = el('div', 'diff');
					const side = (cls, label, value) => {
						const box = el('div', 'diff-side ' + cls);
						box.append(el('span', 'diff-label', label), el('code', 'diff-value', value));
						return box;
					};
					diff.append(side('want', 'Expected', cmp[1]), side('got', 'Actual', cmp[2]));
					t.failure.appendChild(diff);
				} else if (text) {
					const first = text.split('\n').find(l => /error|exception|fail/i.test(l)) || text.split('\n')[0];
					t.failure.appendChild(el('div', 'failure-line', first.replace(/^.*?[\\/]([^\\/]+\.\w+:\d+:)/, '$1')));
				}
				const more = el('details', 'trace');
				more.append(el('summary', null, 'Full output'), el('pre', null, text || 'No details reported.'));
				t.failure.appendChild(more);
			}
			onStatus();
		};
		return t;
	}

	function askToFix(id, status, message, code) {
		if (state.busy) { toast('The agent is still working. Stop it first, or wait.', 'warning'); return; }
		const what = status === 'fail' ? 'fails' : 'does not compile or run';
		const text = 'The test `' + id + '` ' + what + ' when I run it locally:\n```\n' + (message || '').trim() + '\n```\n' +
			'This is the test as it is now:\n```\n' + code.trim() + '\n```\n' +
			'Fix the test if the test is wrong. If the code under test has a bug, keep the test and tell me what the bug is.';
		vscode.postMessage({ command: 'userMessage', text, display: 'Fix `' + id + '` (' + (status === 'fail' ? 'failed' : 'error') + ').' });
	}

	function forSuite(msg, fn) {
		const suite = suites[msg.suite];
		if (suite) { suite.tests.filter(t => msg.ids.includes(t.name)).forEach(fn); }
	}

	// ----- host messages ------------------------------------------------------------------------

	window.addEventListener('message', event => {
		const msg = event.data;
		switch (msg.command) {
			case 'reset':
				if (live) { clearInterval(live.timer); }
				live = null;
				Object.keys(suites).forEach(k => delete suites[k]);
				chat.replaceChildren(welcome);
				welcome.hidden = false;
				state.file = msg.file;
				state.language = msg.language;
				state.spec = msg.spec || '';
				state.selection = msg.selection || null;
				setContext();
				setBusy(!!msg.busy);
				break;
			case 'addEntry': addEntry(msg.entry); break;
			case 'agentStep': addLiveStep(Object.assign({ atMs: msg.elapsedMs }, msg.step)); break;
			case 'setBusy': setBusy(!!msg.value); break;
			case 'testsRunning': forSuite(msg, t => t.setStatus('running')); break;
			case 'testResults':
				forSuite(msg, t => {
					const r = msg.results[t.name] || { status: 'error', message: 'No result was reported for this test.' };
					t.setStatus(r.status, r.message);
				});
				if (suites[msg.suite] && suites[msg.suite].onResults) { suites[msg.suite].onResults(); }
				break;
			case 'toast': toast(msg.text, msg.level); break;
		}
	});

	// ----- composer wiring ----------------------------------------------------------------------

	sendBtn.onclick = send;
	stopBtn.onclick = () => vscode.postMessage({ command: 'cancel' });
	$('new-chat-btn').onclick = () => {
		if (state.busy) { toast('Stop the agent before starting a new chat.', 'warning'); return; }
		vscode.postMessage({ command: 'newChat' });
	};
	input.addEventListener('input', () => { autosize(); updateSend(); });
	specInput.addEventListener('input', updateSend);
	input.addEventListener('keydown', e => {
		if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
	});
	specBtn.onclick = () => showSpec(specPanel.hidden);
	$('close-spec-btn').onclick = () => showSpec(false);
	$('sg-generate').onclick = () => vscode.postMessage({ command: 'generateSelection' });
	$('sg-spec').onclick = () => showSpec(true);
	$('upload-btn').onclick = () => $('file-upload').click();
	$('file-upload').onchange = e => {
		const file = e.target.files[0];
		if (!file) { return; }
		const reader = new FileReader();
		reader.onload = () => {
			specInput.value += (specInput.value ? '\n\n' : '') + '### ' + file.name + '\n' + reader.result;
			updateSend();
			toast('Loaded ' + file.name + ' into the specification.');
		};
		reader.readAsText(file);
		e.target.value = '';
	};

	setContext();
	vscode.postMessage({ command: 'webviewReady' });
}());
