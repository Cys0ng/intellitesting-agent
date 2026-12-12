// IntelliTesting chat view. Talks to ChatViewProvider (src/chatView.ts) via postMessage.
(function () {
	'use strict';
	const vscode = acquireVsCodeApi();

	const $ = id => document.getElementById(id);
	const chat = $('chat');
	const welcome = $('welcome');
	const fileChip = $('file-chip');
	const input = $('instruction-input');
	const specInput = $('spec-input');
	const specWrapper = $('spec-wrapper');
	const specIndicator = $('spec-indicator');
	const sendBtn = $('send-btn');
	const stopBtn = $('stop-btn');

	const state = { file: null, language: null, spec: '', busy: false };
	let live = null;      // the timeline being streamed for the current agent run
	let suiteSeq = 0;     // ids for generated suites, so test results find their cards

	// ----- helpers ---------------------------------------------------------------------

	function el(tag, cls, text) {
		const e = document.createElement(tag);
		if (cls) { e.className = cls; }
		if (text !== undefined) { e.textContent = text; }
		return e;
	}

	function escapeHtml(s) {
		return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
	}

	/** A small, safe subset of Markdown: fenced code, inline code, bold, paragraphs. */
	function markdown(text) {
		const parts = String(text || '').split(/```(\w*)\n?([\s\S]*?)```/g);
		let html = '';
		for (let i = 0; i < parts.length; i += 3) {
			const prose = escapeHtml(parts[i])
				.replace(/`([^`\n]+)`/g, '<code>$1</code>')
				.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
				.trim();
			if (prose) { html += prose.split(/\n{2,}/).map(p => '<p>' + p.replace(/\n/g, '<br>') + '</p>').join(''); }
			if (i + 2 < parts.length) {
				const lang = parts[i + 1] ? ' class="language-' + escapeHtml(parts[i + 1]) + '"' : '';
				html += '<pre><code' + lang + '>' + escapeHtml(parts[i + 2].replace(/\n$/, '')) + '</code></pre>';
			}
		}
		return html;
	}

	function highlight(root) {
		if (!window.hljs) { return; }
		root.querySelectorAll('pre code[class*="language-"]').forEach(code => {
			delete code.dataset.highlighted;
			try { window.hljs.highlightElement(code); } catch (e) { /* unknown language: leave plain */ }
		});
	}

	function hljsLanguage(language) {
		const l = (language || '').toLowerCase();
		return { java: 'java', python: 'python', typescript: 'typescript', javascript: 'javascript' }[l] || 'plaintext';
	}

	function scrollToEnd() { chat.scrollTop = chat.scrollHeight; }

	function toast(text, level) {
		const t = el('div', 'toast ' + (level || 'info'), text);
		t.title = 'Click to dismiss';
		t.onclick = () => t.remove();
		$('toasts').appendChild(t);
		setTimeout(() => t.remove(), level === 'error' ? 9000 : 5000);
	}

	function formatMs(ms) {
		return ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(1) + ' s';
	}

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
		if (head.endsWith('}')) { head = head.slice(0, -1).trimEnd(); }
		return head + '\n\n' + bodies.join('\n\n') + '\n}\n';
	}

	// ----- busy state, header, composer ------------------------------------------------

	function setBusy(value) {
		state.busy = value;
		document.body.classList.toggle('busy', value);
		sendBtn.hidden = value;
		stopBtn.hidden = !value;
		if (value) {
			startLiveTrace();
		} else {
			finishLiveTrace();
		}
	}

	function setHeader() {
		fileChip.textContent = state.file ? state.file.split(/[\\/]/).pop() : 'No file';
		fileChip.title = state.file || 'Select code and run Generate Unit Tests';
		specIndicator.hidden = !state.spec;
	}

	function send() {
		const text = input.value.trim();
		const spec = specInput.value.trim();
		if (!text && !spec) { return; }
		if (state.busy) { toast('The agent is still working. Stop it first, or wait.', 'warning'); return; }
		vscode.postMessage({ command: 'userMessage', text, specification: spec });
		input.value = '';
		specInput.value = '';
		specWrapper.hidden = true;
		$('toggle-spec-btn').textContent = '+ Specification';
		autosize();
	}

	function autosize() {
		input.style.height = 'auto';
		input.style.height = input.scrollHeight + 'px';
	}

	// ----- agent timeline --------------------------------------------------------------

	const STEP_ICONS = {
		start: '●', think: '…', analyze: '⌕', read: '≡', run: '▶', pass: '✓',
		fail: '✗', plan: '☰', submit: '✓', error: '!',
	};

	function stepRow(step) {
		const li = el('li', 'step ' + (step.kind || ''));
		li.appendChild(el('span', 'icon', STEP_ICONS[step.kind] || '•'));
		li.appendChild(el('span', 'title', step.title));
		li.appendChild(el('span', 'time', step.atMs !== undefined ? formatMs(step.atMs) : ''));
		if (step.detail) { li.appendChild(el('pre', 'detail', step.detail)); }
		return li;
	}

	function traceSummary(steps, durationMs) {
		const runs = steps.filter(s => s.kind === 'run').length;
		const parts = [steps.length + (steps.length === 1 ? ' step' : ' steps')];
		if (runs) { parts.push(runs + (runs === 1 ? ' test run' : ' test runs')); }
		if (durationMs) { parts.push(formatMs(durationMs)); }
		return 'Agent trace · ' + parts.join(' · ');
	}

	function renderTrace(steps, durationMs) {
		const details = el('details', 'trace');
		details.appendChild(el('summary', null, traceSummary(steps, durationMs)));
		const list = el('ol', 'steps');
		steps.forEach(s => list.appendChild(stepRow(s)));
		details.appendChild(list);
		return details;
	}

	function startLiveTrace() {
		if (live) { return; }
		hideWelcome();
		const details = el('details', 'trace live');
		details.open = true;
		const summary = el('summary', null, 'Agent working…');
		const list = el('ol', 'steps');
		const pending = el('li', 'step pending');
		pending.appendChild(el('span', 'icon', '●'));
		pending.appendChild(el('span', 'title muted', 'Waiting for the model…'));
		pending.appendChild(el('span', 'time', ''));
		list.appendChild(pending);
		details.append(summary, list);
		chat.appendChild(details);
		live = { details, summary, list, pending, steps: [], started: Date.now() };
		scrollToEnd();
	}

	function addLiveStep(step) {
		if (!live) { startLiveTrace(); }
		live.steps.push(step);
		live.list.insertBefore(stepRow(step), live.pending);
		live.summary.textContent = 'Agent working… ' + live.steps.length + (live.steps.length === 1 ? ' step' : ' steps');
		live.pending.querySelector('.title').textContent =
			step.kind === 'run' ? 'Running tests…' :
			step.kind === 'fail' ? 'Fixing the failing tests…' : 'Thinking…';
		scrollToEnd();
	}

	function finishLiveTrace() {
		if (!live) { return; }
		const last = live.steps[live.steps.length - 1];
		const duration = last && last.atMs !== undefined ? last.atMs : Date.now() - live.started;
		live.pending.remove();
		live.details.classList.remove('live');
		if (live.steps.length === 0) {
			live.details.remove();
		} else {
			live.summary.textContent = traceSummary(live.steps, duration);
			live.details.open = false;
		}
		live = null;
	}

	// ----- messages --------------------------------------------------------------------

	function hideWelcome() { welcome.hidden = true; }

	function addEntry(entry) {
		hideWelcome();
		if (entry.role === 'trace') {
			chat.appendChild(renderTrace(entry.steps || [], entry.durationMs));
			return;
		}
		const msg = el('div', 'msg ' + entry.role);
		const labels = { user: 'You', assistant: 'Agent', error: 'Error' };
		if (labels[entry.role]) { msg.appendChild(el('div', 'who', labels[entry.role])); }
		const bubble = el('div', 'bubble');
		msg.appendChild(bubble);

		if (entry.isCode) {
			try {
				renderSuite(bubble, JSON.parse(entry.content), entry.suggestedPath, entry.language || state.language);
			} catch (e) {
				bubble.innerHTML = markdown('Could not read the generated tests: ' + e.message);
			}
		} else {
			let text = entry.display || entry.content;
			if (entry.role === 'user' && text.startsWith('[Spec Provided]\n')) {
				text = text.slice('[Spec Provided]\n'.length) || '(specification only)';
				msg.querySelector('.who').textContent = 'You · with specification';
			}
			bubble.innerHTML = markdown(text);
			if (entry.proposedPlan) { renderPlan(bubble, entry.proposedPlan); }
		}
		chat.appendChild(msg);
		highlight(msg);
		scrollToEnd();
	}

	function reviewPanel(title, actions) {
		const panel = el('div', 'review');
		const header = el('div', 'review-header');
		header.appendChild(el('span', 'review-title', title));
		const summary = el('span', 'review-summary');
		header.appendChild(summary);
		actions.forEach(a => header.appendChild(a));
		const body = el('div', 'review-body');
		panel.append(header, body);
		return { panel, body, summary };
	}

	function button(label, cls, onClick, title) {
		const b = el('button', cls, label);
		if (title) { b.title = title; }
		b.onclick = onClick;
		return b;
	}

	/** Checkbox that marks a card as approved (kept) or rejected (left out). */
	function approveBox(card, onChange) {
		const box = el('input');
		box.type = 'checkbox';
		box.checked = true;
		box.title = 'Keep this one';
		box.onchange = () => { card.classList.toggle('rejected', !box.checked); onChange(); };
		return box;
	}

	// --- proposed plan ---

	function renderPlan(container, plan) {
		const cards = [];
		const generate = button('Generate tests', null, () => {
			const approved = cards.filter(c => c.box.checked).map(c => ({
				scenario: c.scenario.textContent.trim(),
				inputs: c.inputs.textContent.trim(),
				expected_output: c.expected.textContent.trim(),
			}));
			if (approved.length === 0) { toast('Tick at least one scenario first.', 'warning'); return; }
			const text = 'I have approved the following test plan. Please generate the code for these cases:\n' + JSON.stringify(approved, null, 2);
			const display = 'Generate tests for ' + approved.length + ' approved scenario' + (approved.length === 1 ? '' : 's') + '.';
			vscode.postMessage({ command: 'userMessage', text, display });
		}, 'Generate test code for the ticked scenarios');
		const { panel, body, summary } = reviewPanel('Proposed test plan', [generate]);
		const update = () => {
			const n = cards.filter(c => c.box.checked).length;
			summary.textContent = n + ' of ' + cards.length + ' selected';
			generate.disabled = n === 0;
		};

		plan.forEach(p => {
			const card = el('div', 'card');
			const header = el('div', 'card-header');
			const box = approveBox(card, update);
			const scenario = el('div', 'card-title card-editable', p.scenario);
			scenario.contentEditable = 'plaintext-only';
			header.append(box, scenario);
			const cardBody = el('div', 'card-body');
			const field = (label, value) => {
				const row = el('div', 'field');
				row.appendChild(el('span', 'label', label + ': '));
				const v = el('span', 'card-editable', value);
				v.contentEditable = 'plaintext-only';
				row.appendChild(v);
				cardBody.appendChild(row);
				return v;
			};
			const inputs = field('Inputs', p.inputs);
			const expected = field('Expected', p.expected_output);
			card.append(header, cardBody);
			body.appendChild(card);
			cards.push({ box, scenario, inputs, expected });
		});
		update();
		container.appendChild(panel);
	}

	// --- generated suite ---

	const suites = {};

	function renderSuite(container, data, suggestedPath, language) {
		const suiteId = 'suite-' + (++suiteSeq);
		const tests = [];
		const approved = () => tests.filter(t => t.box.checked);

		const runAll = button('Run', 'secondary', () => {
			const chosen = approved();
			if (chosen.length === 0) { toast('Tick at least one test first.', 'warning'); return; }
			run(chosen);
		}, 'Run the ticked tests locally');
		const apply = button('Apply…', null, () => {
			const chosen = approved();
			if (chosen.length === 0) { toast('Tick at least one test first.', 'warning'); return; }
			vscode.postMessage({
				command: 'applyTest',
				code: assemble(language, data.imports_and_setup, chosen.map(t => t.code.textContent)),
				path: suggestedPath,
				count: chosen.length,
			});
		}, 'Preview the test file as a diff, then write it');

		const { panel, body, summary } = reviewPanel('Generated tests', [runAll, apply]);
		if (suggestedPath) { panel.insertBefore(el('div', 'path', suggestedPath), body); }

		const update = () => {
			const chosen = approved();
			const counts = { pass: 0, fail: 0, error: 0 };
			tests.forEach(t => { if (counts[t.status] !== undefined) { counts[t.status]++; } });
			let text = chosen.length + ' of ' + tests.length + ' selected';
			if (counts.pass || counts.fail || counts.error) {
				text += ' · ' + counts.pass + ' passed';
				if (counts.fail) { text += ', ' + counts.fail + ' failed'; }
				if (counts.error) { text += ', ' + counts.error + ' errored'; }
			}
			summary.textContent = text;
			runAll.disabled = apply.disabled = chosen.length === 0;
		};

		const run = chosen => {
			vscode.postMessage({
				command: 'runTests',
				suite: suiteId,
				language,
				ids: chosen.map(t => t.name),
				code: assemble(language, data.imports_and_setup, chosen.map(t => t.code.textContent)),
			});
		};

		(data.test_cases || []).forEach(tc => {
			const t = testCard(tc, language, update, () => run([t]));
			tests.push(t);
			body.appendChild(t.card);
		});
		suites[suiteId] = { tests, update };
		update();
		container.appendChild(panel);
	}

	function testCard(tc, language, onChange, onRun) {
		const card = el('div', 'card');
		const t = { card, name: testName(tc), status: 'idle' };
		const header = el('div', 'card-header');
		t.box = approveBox(card, onChange);
		t.badge = el('span', 'badge idle');
		header.append(t.box, el('span', 'card-title', tc.id), t.badge, button('Run', 'secondary small', onRun, 'Run this test locally'));

		const cardBody = el('div', 'card-body');
		if (tc.intent) { cardBody.appendChild(fieldRow('Intent', tc.intent)); }
		if (tc.expected_behavior) { cardBody.appendChild(fieldRow('Expects', tc.expected_behavior)); }
		const codeWrap = el('div', 'card-code');
		const pre = el('pre');
		pre.contentEditable = 'plaintext-only';
		pre.spellcheck = false;
		pre.title = 'You can edit the test before running or applying it';
		t.code = el('code', 'language-' + hljsLanguage(language), tc.code);
		pre.appendChild(t.code);
		pre.addEventListener('blur', () => { t.code.textContent = t.code.textContent; highlight(codeWrap); });
		codeWrap.appendChild(pre);
		cardBody.appendChild(codeWrap);
		t.failure = el('div', 'failure');
		t.failure.hidden = true;
		cardBody.appendChild(t.failure);
		card.append(header, cardBody);

		t.setStatus = (status, message) => {
			t.status = status;
			t.badge.className = 'badge ' + status;
			t.badge.textContent = { running: 'running', pass: 'passed', fail: 'failed', error: 'error' }[status] || '';
			t.failure.hidden = !(status === 'fail' || status === 'error');
			t.failure.className = 'failure' + (status === 'error' ? ' error' : '');
			t.failure.replaceChildren();
			if (!t.failure.hidden) {
				t.failure.appendChild(el('pre', null, message || (status === 'fail' ? 'Test failed.' : 'Could not run the test.')));
				t.failure.appendChild(button('Ask agent to fix', 'small', () => askToFix(tc.id, status, message, t.code.textContent),
					'Send the failure to the agent'));
			}
			onChange();
		};
		return t;
	}

	function fieldRow(label, value) {
		const row = el('div', 'field');
		row.appendChild(el('span', 'label', label + ': '));
		const v = el('span');
		v.innerHTML = markdown(value).replace(/^<p>|<\/p>$/g, '');
		row.appendChild(v);
		return row;
	}

	function askToFix(id, status, message, code) {
		if (state.busy) { toast('The agent is still working. Stop it first, or wait.', 'warning'); return; }
		const what = status === 'fail' ? 'fails' : 'does not compile or run';
		const text = 'The test `' + id + '` ' + what + ' when I run it locally:\n```\n' + (message || '').trim() + '\n```\n' +
			'This is the test as it is now:\n```\n' + code.trim() + '\n```\n' +
			'Fix the test if the test is wrong. If the code under test has a bug, keep the test and tell me what the bug is.';
		vscode.postMessage({ command: 'userMessage', text, display: 'Fix `' + id + '` (' + (status === 'fail' ? 'failed' : 'error') + ').' });
	}

	function testsRunning(msg) {
		const suite = suites[msg.suite];
		if (!suite) { return; }
		suite.tests.filter(t => msg.ids.includes(t.name)).forEach(t => t.setStatus('running'));
	}

	function testResults(msg) {
		const suite = suites[msg.suite];
		if (!suite) { return; }
		suite.tests.filter(t => msg.ids.includes(t.name)).forEach(t => {
			const r = msg.results[t.name] || { status: 'error', message: 'No result reported for this test.' };
			t.setStatus(r.status, r.message);
		});
	}

	// ----- host messages ---------------------------------------------------------------

	window.addEventListener('message', event => {
		const msg = event.data;
		switch (msg.command) {
			case 'reset':
				live = null;
				Object.keys(suites).forEach(k => delete suites[k]);
				chat.replaceChildren(welcome);
				welcome.hidden = false;
				state.file = msg.file;
				state.language = msg.language;
				state.spec = msg.spec || '';
				setHeader();
				setBusy(!!msg.busy);
				break;
			case 'addEntry': addEntry(msg.entry); break;
			case 'agentStep': addLiveStep(Object.assign({ atMs: msg.elapsedMs }, msg.step)); break;
			case 'setBusy': setBusy(!!msg.value); break;
			case 'testsRunning': testsRunning(msg); break;
			case 'testResults': testResults(msg); break;
			case 'toast': toast(msg.text, msg.level); break;
		}
	});

	// ----- composer wiring -------------------------------------------------------------

	sendBtn.onclick = send;
	stopBtn.onclick = () => vscode.postMessage({ command: 'cancel' });
	$('new-chat-btn').onclick = () => {
		if (state.busy) { toast('Stop the agent before starting a new chat.', 'warning'); return; }
		vscode.postMessage({ command: 'newChat' });
	};
	input.addEventListener('input', autosize);
	input.addEventListener('keydown', e => {
		if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
	});
	$('toggle-spec-btn').onclick = () => {
		specWrapper.hidden = !specWrapper.hidden;
		$('toggle-spec-btn').textContent = specWrapper.hidden ? '+ Specification' : '− Specification';
		if (!specWrapper.hidden) { specInput.focus(); }
	};
	$('upload-btn').onclick = () => $('file-upload').click();
	$('file-upload').onchange = e => {
		const file = e.target.files[0];
		if (!file) { return; }
		const reader = new FileReader();
		reader.onload = () => { specInput.value += (specInput.value ? '\n\n' : '') + '### ' + file.name + '\n' + reader.result; };
		reader.readAsText(file);
		e.target.value = '';
	};

	vscode.postMessage({ command: 'webviewReady' });
}());
