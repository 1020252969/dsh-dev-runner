/**
 * Client-half smoke tests.
 *
 * The browser bundle cannot be rendered here, so this covers what a page load
 * would otherwise be the first to discover: the module registers its four seats
 * with the host, both locale dictionaries carry the same keys, and the two pure
 * helpers the panel leans on (ANSI parsing and draft conversion) behave.
 *
 * The module is imported with a stub `window.__ModuleLoader__` and stub React,
 * which is exactly how the harness loads it — `factory(require)` is called by
 * the loader, not by this file.
 */

import assert from 'node:assert/strict';

let spec;
globalThis.window = {
  __ModuleLoader__: {
    load(value) {
      spec = value;
    },
  },
};

const ReactShim = {
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  useEffect: () => {},
  useMemo: (factory) => factory(),
  useRef: (value) => ({ current: value }),
  useCallback: (fn) => fn(),
};
const jsxShim = {
  jsx: (type, props) => ({ type, props: props ?? {} }),
  jsxs: (type, props) => ({ type, props: props ?? {} }),
  Fragment: 'Fragment',
};
const requireShim = (id) => {
  if (id === 'react') return ReactShim;
  if (id === 'react/jsx-runtime') return jsxShim;
  throw new Error(`unexpected require(${id})`);
};

await import('../lib/client.js');

let failures = 0;
let total = 0;
function test(label, body) {
  total += 1;
  try {
    body();
    console.log(`ok   ${label}`);
  } catch (error) {
    failures += 1;
    console.log(`FAIL ${label}`);
    console.log(String(error?.stack ?? error).split('\n').slice(0, 6).join('\n'));
  }
}

/** A minimal stand-in for the client context, recording what got registered. */
function makeCtx() {
  const seats = [];
  const tabs = [];
  const locales = {};
  const opened = [];
  const ctx = {
    effect(fn) {
      return fn();
    },
    // The host serves `sidebarRight`; a client that only ever probes for it must
    // work when it is missing, which is why the stub can be switched off.
    get(name) {
      if (name !== 'sidebarRight') return undefined;
      return {
        openTab(kind) {
          opened.push(kind);
        },
      };
    },
    locale: {
      register(namespace, dictionaries) {
        locales[namespace] = dictionaries;
        return () => {};
      },
      bind(namespace) {
        const dictionaries = locales[namespace] ?? {};
        return (key, params) => {
          const template = (dictionaries.zh ?? {})[key] ?? key;
          if (params === undefined) return template;
          return template.replace(/\{(\w+)\}/gu, (_, name) => String(params[name]));
        };
      },
    },
    sidebarRightTabs: {
      register(value) {
        tabs.push(value);
        return () => {};
      },
    },
    slots: {
      inject(_slotName, callback) {
        callback();
        return () => {};
      },
      register(options, Component) {
        seats.push({ options, Component });
        return () => {};
      },
    },
  };
  return { ctx, seats, tabs, locales, opened };
}

test('the module declares one plugin named dsh-dev-runner', () => {
  assert.equal(spec.id, 'dsh-dev-runner');
  assert.equal(typeof spec.factory, 'function');
});

const plugin = spec.factory(requireShim);

test('the client half keeps the services both host lines serve', () => {
  assert.equal(plugin.name, 'dsh-dev-runner-client');
  assert.deepEqual(plugin.inject, ['slots', 'locale', 'sidebarRight', 'sidebarRightTabs']);
});

test('apply() registers the page type and all four seats', () => {
  const { ctx, seats, tabs } = makeCtx();
  plugin.apply(ctx);

  assert.equal(tabs.length, 1, 'expected exactly one page type');
  assert.equal(tabs[0].kind, 'dev-runner');
  assert.equal(tabs[0].id, 'dsh-dev-runner');
  assert.equal(tabs[0].multiple, false);
  assert.equal(tabs[0].guide[0].order, 21);

  const names = seats.map((seat) => seat.options.name);
  assert.deepEqual(names, [
    'sidebar.right.tab.guide.entry',
    'sidebar.right.pane.tab',
    'sidebar.right.pane.tab.title',
    'conversation.session.header.utilities',
  ]);
  for (const seat of seats) {
    assert.equal(seat.options.locale, 'devRunner');
    assert.equal(typeof seat.Component, 'function');
    assert.equal(typeof seat.options.inject, 'function');
    assert.ok(seat.options.inject('session-1').sessionId === 'session-1');
  }
  const header = seats[3];
  assert.equal(header.options.order, 30, 'header control should sit after the host controls');
  assert.equal(header.options.id, 'dsh-dev-runner');
});

test('the header pill opens the panel through the host sidebar service', () => {
  const { ctx, seats, opened } = makeCtx();
  plugin.apply(ctx);
  const open = seats[3].options.inject('session-1').openPanel;
  assert.equal(typeof open, 'function', 'the header seat must receive a way to open the panel');
  assert.equal(open(), true);
  assert.deepEqual(opened, ['dev-runner']);

  // A host line without the service must leave the pill informational rather
  // than throwing inside a header click handler.
  const bare = makeCtx();
  bare.ctx.get = () => undefined;
  plugin.apply(bare.ctx);
  const bareOpen = bare.seats[3].options.inject('session-1').openPanel;
  assert.equal(bareOpen(), false, 'no service means no door, not a crash');
  assert.deepEqual(bare.opened, []);
});

test('a seat that throws does not stop the others from registering', () => {
  const { ctx, seats } = makeCtx();
  const original = ctx.sidebarRightTabs.register;
  ctx.sidebarRightTabs.register = () => {
    throw new Error('this host line serves no tab registry');
  };
  // The failure is the point of this test, so keep its warning out of the suite
  // output: a red line here would hide a real one.
  const originalError = console.error;
  console.error = () => {};
  try {
    plugin.apply(ctx);
  } finally {
    console.error = originalError;
    ctx.sidebarRightTabs.register = original;
  }
  assert.equal(seats.length, 4, 'the four seats must survive a failing tab registry');
});

test('both locale dictionaries define the same keys', () => {
  const { ctx, locales } = makeCtx();
  plugin.apply(ctx);
  const dictionaries = locales.devRunner;
  assert.ok(dictionaries !== undefined, 'locale namespace devRunner must be registered');
  const zh = Object.keys(dictionaries.zh).sort();
  const en = Object.keys(dictionaries.en).sort();
  const missingInEn = zh.filter((key) => !en.includes(key));
  const missingInZh = en.filter((key) => !zh.includes(key));
  assert.deepEqual(missingInEn, [], `English is missing: ${missingInEn.join(', ')}`);
  assert.deepEqual(missingInZh, [], `Chinese is missing: ${missingInZh.join(', ')}`);
});

const {
  ansiSpans, stripAnsi, projectToDraft, draftToProject, draftProblems, discoveryPlan, optionKey,
  normalizePath, projectWorkspace, resolveWorkspace, applyFilters,
  applyRefine, sortByDependency, groupByRole, scopedAction, workspaceShortName, pillView,
  readScopePreference, writeScopePreference, SCOPE_STORAGE_KEY,
} = plugin.testing;
const t = (key, params) => {
  if (params === undefined) return key;
  return `${key}(${Object.entries(params).map(([name, value]) => `${name}=${value}`).join(',')})`;
};

test('SGR colours become spans instead of text', () => {
  const spans = ansiSpans('\u001b[32mready\u001b[0m on \u001b[1;31mport 8080\u001b[0m');
  const text = spans.map((span) => span.text).join('');
  assert.equal(text, 'ready on port 8080');
  assert.equal(spans[0].style.color, '#16a34a');
  const bold = spans.find((span) => span.text === 'port 8080');
  assert.equal(bold.style.color, '#dc2626');
  assert.equal(bold.style.fontWeight, 600);
});

test('256-colour and truecolor sequences are understood', () => {
  const indexed = ansiSpans('\u001b[38;5;196mx\u001b[0m');
  assert.equal(indexed[0].style.color, 'rgb(255, 0, 0)');
  const truecolor = ansiSpans('\u001b[38;2;1;2;3my\u001b[0m');
  assert.equal(truecolor[0].style.color, 'rgb(1, 2, 3)');
  const grey = ansiSpans('\u001b[38;5;240mz\u001b[0m');
  assert.equal(grey[0].style.color, 'rgb(88, 88, 88)');
});

test('an unknown code never eats the text after it', () => {
  const spans = ansiSpans('before \u001b[99m after');
  assert.equal(spans.map((span) => span.text).join(''), 'before  after');
});

test('stripAnsi leaves copyable plain text and drops cursor moves', () => {
  assert.equal(stripAnsi('\u001b[2K\u001b[1Gline\u001b[0m'), 'line');
  assert.equal(stripAnsi('plain'), 'plain');
});

test('a project survives a round trip through the editor draft', () => {
  const project = {
    id: 'api',
    name: 'api',
    cwd: 'D:\\srv\\api',
    command: 'mvn spring-boot:run',
    args: '-q',
    role: 'backend',
    framework: 'spring',
    readyPort: 8080,
    readyUrl: '',
    readyTimeoutMs: 120000,
    stopGraceMs: 8000,
    autoRestart: true,
    restartDelayMs: 1000,
    dependsOn: ['db'],
    env: { SPRING_PROFILES_ACTIVE: 'dev' },
    before: [{ name: 'compile', command: 'mvn -q compile', expect: '' }],
  };
  const back = draftToProject(projectToDraft(project));
  assert.equal(back.id, 'api');
  assert.equal(back.cwd, 'D:\\srv\\api');
  assert.equal(back.args, '-q');
  assert.equal(back.readyPort, 8080);
  assert.equal(back.autoRestart, true);
  assert.deepEqual(back.dependsOn, ['db']);
  assert.deepEqual(back.env, { SPRING_PROFILES_ACTIVE: 'dev' });
  assert.deepEqual(back.before, [{ name: 'compile', command: 'mvn -q compile', expect: '', continueOnError: false }]);
  assert.equal(back.readyHost, '', 'an unset readyHost stays empty rather than becoming undefined');
});

test('the editor can round-trip a step that is allowed to fail', () => {
  // `continueOnError` was supported by the host but unreachable from the panel:
  // the draft format had no column for it. It now rides in the fourth cell as the
  // word `continue`, which is also accepted when the expect text is empty.
  const project = {
    id: 'api', name: 'api', cwd: '/srv/api', command: 'run', args: '', role: 'service', framework: '',
    readyPort: 8080, readyUrl: '', readyTimeoutMs: 120000, stopGraceMs: 8000, autoRestart: false,
    restartDelayMs: 1000, dependsOn: [], env: {},
    before: [
      { name: 'compile', command: 'mvn -q compile', expect: 'BUILD SUCCESS', continueOnError: false },
      { name: 'migrate', command: 'flyway migrate', expect: '', continueOnError: true },
    ],
  };
  const draft = projectToDraft(project);
  assert.equal(draft.beforeText.split('\n')[0], 'compile | mvn -q compile | BUILD SUCCESS');
  assert.equal(draft.beforeText.split('\n')[1], 'migrate | flyway migrate |  | continue');
  const back = draftToProject(draft);
  assert.deepEqual(back.before, project.before);
});

test('the editor exposes the probe host, and an empty one means auto', () => {
  // `readyHost` was in the config schema and the README but had no field in the
  // panel, so a Vite server that binds only ::1 could not be expressed by hand.
  const draft = projectToDraft({ id: 'api', cwd: '/srv/api', command: 'run', readyPort: 5173, readyHost: '::1' });
  assert.equal(draft.readyHost, '::1');
  assert.equal(draftToProject(draft).readyHost, '::1');
  const auto = draftToProject(projectToDraft({ id: 'api', cwd: '/srv/api', command: 'run', readyPort: 5173 }));
  assert.equal(auto.readyHost, '');
});
test('a blank optional number stays absent rather than becoming zero', () => {
  const back = draftToProject(projectToDraft({ id: 'x', cwd: '/x', command: 'y' }));
  assert.equal('readyPort' in back, false);
  assert.equal('readyTimeoutMs' in back, false);
  assert.equal(back.name, 'x', 'an empty name falls back to the id');
});

test('the editor refuses a draft the store would reject', () => {
  const problems = draftProblems(projectToDraft({ id: 'x', command: '' }), new Set(), t);
  assert.ok(problems.some((problem) => problem.startsWith('editor.invalid.cwd')), problems.join(' '));
  assert.ok(problems.some((problem) => problem.startsWith('editor.invalid.command')), problems.join(' '));
});

test('the editor catches a bad port, a bad url and an unknown dependency', () => {
  const draft = projectToDraft({
    id: 'x',
    cwd: '/x',
    command: 'y',
    readyPort: 70000,
    readyUrl: 'localhost:8080',
    dependsOn: ['ghost'],
  });
  const problems = draftProblems(draft, new Set(['api']), t);
  assert.ok(problems.some((problem) => problem.startsWith('editor.invalid.port')), problems.join(' '));
  assert.ok(problems.some((problem) => problem.startsWith('editor.invalid.url')), problems.join(' '));
  assert.ok(problems.some((problem) => problem.startsWith('editor.invalid.dependsOn')), problems.join(' '));
  draft.readyPort = '8080';
  draft.readyUrl = 'http://127.0.0.1:8080/health';
  draft.dependsOn = 'api';
  assert.deepEqual(draftProblems(draft, new Set(['api']), t), []);
});

test('malformed env and pre-launch lines are reported with their line number', () => {
  const draft = projectToDraft({ id: 'x', cwd: '/x', command: 'y' });
  draft.envText = 'GOOD=1\nNOT_AN_ASSIGNMENT';
  draft.beforeText = 'compile | mvn -q compile\njustaname';
  const problems = draftProblems(draft, new Set(), t);
  assert.ok(problems.some((problem) => problem.startsWith('editor.invalid.env(line=2)')), problems.join(' '));
  assert.ok(problems.some((problem) => problem.startsWith('editor.invalid.before(line=2)')), problems.join(' '));
});

/** The shape `POST /discover` answers with, trimmed to what planning reads. */
function scanFixture() {
  return [
    {
      id: 'garden-api',
      name: 'garden-api',
      cwd: 'D:\\garden\\garden-api',
      role: 'backend',
      framework: 'spring',
      command: 'mvn -Dmaven.test.skip=true spring-boot:run',
      readyPort: 8080,
      commandOptions: [
        { command: 'mvn -Dmaven.test.skip=true spring-boot:run', note: 'standard' },
        { command: 'mvn -q -Dmaven.test.skip=true compile', note: 'compile first' },
      ],
    },
    {
      id: 'garden-uniapp',
      name: 'garden-uniapp',
      cwd: 'D:\\garden\\garden-uniapp',
      role: 'frontend',
      framework: 'uni-app',
      command: 'npm run dev:h5',
      readyPort: 5173,
      dependsOn: ['garden-api'],
      commandOptions: [
        { script: 'dev:h5', command: 'npm run dev:h5', readyPort: 5173 },
        { script: 'dev:mp-weixin', command: 'npm run dev:mp-weixin', readyPort: null },
      ],
    },
  ];
}

test('one command per candidate keeps the discovered ids', () => {
  const plan = discoveryPlan(scanFixture(), [optionKey('garden-api', 0), optionKey('garden-uniapp', 0)]);
  assert.deepEqual(plan.map((project) => project.id), ['garden-api', 'garden-uniapp']);
  assert.equal(plan[0].command, 'mvn -Dmaven.test.skip=true spring-boot:run');
  assert.equal(plan[1].command, 'npm run dev:h5');
  assert.deepEqual(plan[1].dependsOn, ['garden-api']);
  assert.equal(plan[0].source, 'discovered');
});

test('two commands of one project become two projects with unique ids', () => {
  const plan = discoveryPlan(scanFixture(), [
    optionKey('garden-uniapp', 0),
    optionKey('garden-uniapp', 1),
  ]);
  assert.deepEqual(plan.map((project) => project.id), ['garden-uniapp-dev-h5', 'garden-uniapp-dev-mp-weixin']);
  assert.deepEqual(plan.map((project) => project.command), ['npm run dev:h5', 'npm run dev:mp-weixin']);
  assert.deepEqual(plan.map((project) => project.name), ['garden-uniapp · dev:h5', 'garden-uniapp · dev:mp-weixin']);
  assert.equal(plan[1].readyPort, null, 'a compile-only target keeps its null port');
});

test('splitting a project rewires whoever depended on it', () => {
  const plan = discoveryPlan(scanFixture(), [
    optionKey('garden-api', 0),
    optionKey('garden-api', 1),
    optionKey('garden-uniapp', 0),
  ]);
  const frontend = plan.find((project) => project.id === 'garden-uniapp');
  assert.deepEqual(frontend.dependsOn, ['garden-api-standard', 'garden-api-compile-first']);
  assert.deepEqual(plan[0].dependsOn, [], 'nothing depends on itself');
});

test('an unpicked candidate produces nothing, and a dependency may be unpicked', () => {
  assert.deepEqual(discoveryPlan(scanFixture(), []), []);
  const orphan = discoveryPlan(scanFixture(), [optionKey('garden-uniapp', 0)]);
  assert.deepEqual(orphan.map((project) => project.id), ['garden-uniapp']);
  assert.deepEqual(orphan[0].dependsOn, ['garden-api'],
    'the declared dependency survives even though that candidate was not picked');
});

test('a project belongs to the deepest workspace that contains it', () => {
  const shallow = { path: 'D:\\workspace', title: 'workspace' };
  const deep = { path: 'D:/workspace/garden', title: 'garden' };
  const workspaces = [shallow, deep];
  // Deepest wins: D:\workspace is where repositories are parked, D:\workspace\garden
  // is the one being worked on, and its services must not leak into the parent.
  assert.equal(projectWorkspace({ cwd: 'D:\\workspace\\garden\\api' }, workspaces), deep);
  assert.equal(projectWorkspace({ cwd: 'D:\\workspace\\other' }, workspaces), shallow);
  assert.equal(projectWorkspace({ cwd: 'D:\\workspace\\garden' }, workspaces), deep,
    'the workspace folder itself counts as inside it');
  // Ancestor means whole segments: a naive prefix compare would call this a match.
  assert.equal(projectWorkspace({ cwd: 'D:\\work\\garden' }, workspaces), undefined,
    'D:\\work is not an ancestor of D:\\workspace');
  assert.equal(projectWorkspace({ cwd: 'd:\\WORKSPACE\\Garden\\Api' }, workspaces), deep,
    'a Windows path matches case-insensitively and through either separator');
  assert.equal(projectWorkspace({ cwd: '/SRV/api' }, [{ path: '/srv' }]), undefined,
    'a POSIX path stays case-sensitive');
  const posixRoot = { path: '/srv/' };
  assert.equal(projectWorkspace({ cwd: '/srv/api' }, [posixRoot]), posixRoot,
    'a trailing separator on the workspace root does not hide it');
  assert.equal(projectWorkspace({ cwd: '' }, workspaces), undefined);
  assert.equal(projectWorkspace(undefined, workspaces), undefined);
});

test('a path is normalised for comparison without losing its identity', () => {
  assert.equal(normalizePath('D:\\workspace\\garden'), 'd:/workspace/garden');
  assert.equal(normalizePath('D:/workspace/garden/'), 'd:/workspace/garden');
  assert.equal(normalizePath('D:\\\\workspace///garden'), 'd:/workspace/garden');
  assert.equal(normalizePath('D:\\'), 'd:/', 'a drive root keeps its separator');
  assert.equal(normalizePath('/'), '/', 'a POSIX root keeps its separator');
  assert.equal(normalizePath('/srv/Api'), '/srv/Api', 'no drive letter means no case folding');
  assert.equal(normalizePath(''), '');
});

test('the current workspace comes from the session, then from the workspace list', () => {
  const garden = { path: 'D:\\workspace\\garden', title: 'garden', sessionIds: ['session-1'] };
  const other = { path: 'D:\\workspace\\other', title: 'other', sessionIds: ['session-2'] };
  const workspaces = [garden, other];

  // The session's own folder is the most precise answer, and it is what a session
  // opened on a subdirectory needs — the workspace row alone would be the parent.
  const bySession = resolveWorkspace({ cwd: 'D:\\workspace\\garden\\api' }, workspaces, 'session-1');
  assert.equal(bySession.path, 'D:\\workspace\\garden\\api');
  assert.equal(bySession.found, true);

  // A folder no workspace was registered over is still a scope: the title falls
  // back to the folder name rather than becoming empty.
  const loose = resolveWorkspace({ cwd: 'C:\\scratch\\tmp' }, workspaces, 'session-1');
  assert.equal(loose.path, 'C:\\scratch\\tmp');
  assert.equal(loose.title, 'tmp');

  // No cwd on the session: the workspace that lists this session owns it.
  const byMembership = resolveWorkspace({ id: 'session-2' }, workspaces, 'session-2');
  assert.equal(byMembership.path, 'D:\\workspace\\other');
  assert.equal(byMembership.title, 'other');

  // The panel can be mounted with no session at all (the guide page), and the host
  // may not serve either store. Both mean "no scope", which the caller turns into
  // the explicit 全部 fallback — never into a silently empty list.
  const missing = resolveWorkspace(undefined, workspaces, 'session-9');
  assert.equal(missing.found, false);
  assert.equal(resolveWorkspace({ id: 'session-9' }, workspaces, 'session-9').found, false);
  assert.equal(resolveWorkspace({ id: 'session-1' }, [], 'session-1').found, false);
  assert.equal(resolveWorkspace(undefined, undefined, '').found, false);
  // A session that carries no folder is not "no scope" — the workspace that lists
  // it still answers, so an empty cwd falls through to membership.
  assert.equal(resolveWorkspace({ id: 'session-1', cwd: '' }, workspaces, 'session-1').path,
    'D:\\workspace\\garden');
  assert.equal(resolveWorkspace({ id: 'session-9', cwd: '' }, workspaces, 'session-9').found, false);
});

test('the workspace scope decides which projects the view shows', () => {
  const workspaces = [
    { path: 'D:\\workspace', title: 'workspace' },
    { path: 'D:\\workspace\\garden', title: 'garden' },
  ];
  const projects = [
    { id: 'api', name: 'api', cwd: 'D:\\workspace\\garden\\api' },
    { id: 'web', name: 'web', cwd: 'D:\\workspace\\garden\\web' },
    { id: 'other', name: 'other', cwd: 'D:\\workspace\\other' },
    { id: 'stray', name: 'stray', cwd: 'C:\\scratch' },
  ];
  const ids = (filter) => applyFilters(projects, filter, workspaces).visible.map((project) => project.id);

  assert.deepEqual(ids({ mode: 'all' }), ['api', 'web', 'other', 'stray'],
    'the all scope is today’s behaviour: the whole table');
  assert.deepEqual(ids({ mode: 'workspace', path: 'D:\\workspace\\garden' }), ['api', 'web']);
  assert.deepEqual(ids({ mode: 'workspace', path: 'D:\\workspace' }), ['other'],
    'the shallower root keeps only what the deeper one does not claim');
  // An unresolvable session cannot scope anything, so auto falls back to the whole
  // table instead of showing nothing and looking broken.
  assert.deepEqual(ids({ mode: 'auto', path: '' }), ['api', 'web', 'other', 'stray']);
  assert.deepEqual(ids({ mode: 'other' }), ['stray']);
  assert.deepEqual(ids({ mode: 'workspace', path: 'D:\\workspace\\empty' }), []);
  // A workspace given with different separators or case still matches its projects.
  assert.deepEqual(ids({ mode: 'workspace', path: 'd:/workspace/garden/' }), ['api', 'web']);

  const view = applyFilters(projects, { mode: 'auto', path: 'D:\\workspace\\garden' }, workspaces);
  assert.equal(view.hidden, 2, 'how many the scope removed, for the “另有 N 个” notice');
  assert.equal(view.outside, 1, 'projects belonging to no workspace at all');
  assert.deepEqual(view.workspaceCounts, [
    { key: 'd:/workspace/garden', title: 'garden', count: 2 },
    { key: 'd:/workspace', title: 'workspace', count: 1 },
    // The unowned bucket is selectable on its own and carries no title: the
    // component renders its own label for it.
    { key: 'other', title: '', count: 1 },
  ], 'deepest root first, so a workspace and its parent do not read as one row');
  assert.deepEqual(applyFilters([], { mode: 'all' }, []).visible, []);
  assert.deepEqual(applyFilters(projects, { mode: 'nonsense' }, workspaces).visible.map((p) => p.id),
    ['api', 'web', 'other', 'stray'], 'an unknown mode must not hide anything');
});

test('the scope choice survives a reload and a hostile storage', () => {
  const storage = new Map();
  globalThis.localStorage = {
    getItem: (key) => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => storage.set(key, String(value)),
  };
  assert.deepEqual(readScopePreference(), { mode: 'auto', path: '', roles: [], states: [], query: '' },
    'a fresh profile follows the session and filters nothing');
  writeScopePreference({ mode: 'workspace', path: 'D:\\garden', roles: ['backend'], states: [], query: 'dev' });
  assert.deepEqual(readScopePreference(), { mode: 'workspace', path: 'D:\\garden', roles: ['backend'], states: [], query: 'dev' });
  writeScopePreference({ mode: 'all' });
  assert.deepEqual(readScopePreference(), { mode: 'all', path: '', roles: [], states: [], query: '' });

  // A hand-edited or half-written row must not blank the panel.
  storage.set(SCOPE_STORAGE_KEY, 'not json');
  assert.deepEqual(readScopePreference(), { mode: 'auto', path: '', roles: [], states: [], query: '' });
  storage.set(SCOPE_STORAGE_KEY, JSON.stringify({ mode: 'delete-everything' }));
  assert.equal(readScopePreference().mode, 'auto', 'an unknown mode is not obeyed');
  storage.set(SCOPE_STORAGE_KEY, JSON.stringify({ mode: 'auto', roles: ['backend', 'ghost', 7], states: 'nope' }));
  assert.deepEqual(readScopePreference().roles, ['backend'], 'unknown chips are dropped, not trusted');
  assert.deepEqual(readScopePreference().states, [], 'a non-list becomes no selection');

  // Private mode: `localStorage` exists but throws on every access.
  globalThis.localStorage = {
    get item() { throw new Error('SecurityError'); },
    getItem() { throw new Error('SecurityError'); },
    setItem() { throw new Error('SecurityError'); },
  };
  assert.deepEqual(readScopePreference(), { mode: 'auto', path: '', roles: [], states: [], query: '' });
  assert.doesNotThrow(() => writeScopePreference({ mode: 'all' }));
  delete globalThis.localStorage;
  assert.deepEqual(readScopePreference(), { mode: 'auto', path: '', roles: [], states: [], query: '' }, 'no storage at all still answers');
});

test('the role, state and query groups narrow a workspace view union-in-group, intersect-across', () => {
  const rows = [
    { id: 'api', name: '后端', role: 'backend', state: 'running', cwd: 'D:\\garden\\api', command: 'mvn spring-boot:run', dependsOn: [] },
    { id: 'web', name: '前端', role: 'frontend', state: 'running', cwd: 'D:\\garden\\web', command: 'npm run dev', dependsOn: ['api'] },
    { id: 'admin', name: '管理台', role: 'frontend', state: 'stopped', cwd: 'D:\\garden\\admin', command: 'npm run dev', dependsOn: ['api'] },
    { id: 'eureka', name: '注册中心', role: 'infra', state: 'failed', cwd: 'D:\\garden\\eureka', command: 'java -jar eureka.jar', dependsOn: [] },
    { id: 'migrate', name: '迁移', role: 'service', state: 'done', cwd: 'D:\\garden\\db', command: 'flyway migrate', dependsOn: [] },
  ];
  const empty = { roles: [], states: [], query: '' };
  assert.deepEqual(applyRefine(rows, empty).visible.map((row) => row.id),
    ['api', 'web', 'admin', 'eureka', 'migrate'], 'nothing selected keeps everything');

  // Union inside a group: two roles means both.
  assert.deepEqual(applyRefine(rows, { ...empty, roles: ['backend', 'infra'] }).visible.map((row) => row.id),
    ['api', 'eureka']);
  // Intersection across groups: role AND state.
  assert.deepEqual(applyRefine(rows, { ...empty, roles: ['frontend'], states: ['stopped'] }).visible.map((row) => row.id),
    ['admin']);
  // `done` is its own bucket: a finished one-shot must not hide inside "stopped".
  assert.deepEqual(applyRefine(rows, { ...empty, states: ['done'] }).visible.map((row) => row.id),
    ['migrate']);
  // An unknown state reads as stopped, the same way the list already labels it.
  assert.equal(applyRefine([{ id: 'x', state: 'weird' }], { ...empty, states: ['stopped'] }).visible.length, 1);

  // Query folds case and covers the four readable fields.
  for (const needle of ['FLYWAY', 'D:\\garden\\web', 'eureka', 'admin']) {
    assert.equal(applyRefine(rows, { ...empty, query: needle }).visible.length >= 1, true, `${needle} matches`);
  }
  assert.equal(applyRefine(rows, { ...empty, query: 'nope' }).visible.length, 0);
  // ANSI must not split the word it decorates.
  const coloured = [{ id: 'api', name: 'a', role: 'backend', state: 'running', cwd: 'C:\\a', command: 'mvn \u001b[31mspring\u001b[0m-boot:run' }];
  assert.equal(applyRefine(coloured, { ...empty, query: 'spring-boot' }).visible.length, 1);

  // Every chip counts with the *other* conditions applied, so selecting a role
  // renumbers the state chips instead of leaving the whole-table totals behind.
  const counts = applyRefine(rows, { ...empty, roles: ['frontend'] }).counts;
  assert.equal(counts.states.running, 1, 'only one frontend is running');
  assert.equal(counts.states.stopped, 1);
  assert.equal(counts.states.failed, 0, 'the infra failure is out of the selected role');
  assert.equal(applyRefine(rows, { ...empty, states: ['running'] }).counts.roles.backend, 1);
  assert.equal(applyRefine(rows, { ...empty, states: ['running'] }).counts.roles.infra, 0);
  // A chip nobody selected still reports what a click would find.
  assert.equal(applyRefine(rows, { ...empty, query: 'dev' }).counts.roles.frontend, 2);
});

test('a filtered list comes back in dependency order', () => {
  const rows = [
    { id: 'web', role: 'frontend', dependsOn: ['api'] },
    { id: 'gateway', role: 'service', dependsOn: ['web', 'api'] },
    { id: 'api', role: 'backend', dependsOn: [] },
  ];
  assert.deepEqual(sortByDependency(rows).map((row) => row.id), ['api', 'web', 'gateway']);
  // A dependency the view filtered away is not an error and not a dropped row.
  assert.deepEqual(sortByDependency([{ id: 'web', dependsOn: ['gone'] }]).map((row) => row.id), ['web']);
  assert.deepEqual(sortByDependency([]), [], 'an empty group stays empty');
});

test('a filtered list comes back grouped by role, headers only when there is more than one', () => {
  const rows = [
    { id: 'web', role: 'frontend', state: 'stopped', dependsOn: ['api'] },
    { id: 'api', role: 'backend', state: 'running', dependsOn: [] },
    { id: 'admin', role: 'frontend', state: 'running', dependsOn: ['api', 'web'] },
    { id: 'eureka', role: 'infra', state: 'failed', dependsOn: [] },
  ];
  const groups = groupByRole(rows);
  assert.equal(groups.length, 3, 'backend, frontend, infra');
  assert.deepEqual(groups.map((group) => group.role), ['backend', 'frontend', 'infra'], 'chip order, not first-seen');
  assert.deepEqual(groups[1].projects.map((row) => row.id), ['web', 'admin'], 'a frontend that depends on another comes after it');
  assert.deepEqual([groups[1].running, groups[1].total], [1, 2], 'the header count is live/total');
  assert.deepEqual([groups[0].running, groups[0].total], [1, 1]);
  assert.deepEqual([groups[2].running, groups[2].total], [0, 1]);

  const single = groupByRole([{ id: 'api', role: 'backend', state: 'running' }, { id: 'worker', role: 'backend', state: 'stopped' }]);
  assert.equal(single.length, 1, 'one group only');
  assert.equal(single[0].header, false, 'and the caller is told not to draw a header for it');
  assert.deepEqual(groupByRole([]), [], 'nothing visible means nothing grouped');
});

test('the bulk buttons act on the view, and say so, except under 全部', () => {
  const rows = [
    { id: 'api', name: '后端' },
    { id: 'web', name: '前端' },
  ];
  const view = (mode, visible) => ({ effective: { mode }, visible });

  // 全部: today's whole-table request — no ids, so the host takes every row.
  const all = scopedAction(view('all', rows), t, true);
  assert.equal(all.label, 'action.startAll', 'the label is unchanged under 全部');
  assert.equal(all.ids, null, 'no id list means the whole table');
  assert.equal(all.empty, false, 'a non-empty view is actionable');

  // A workspace scope renames the button: it no longer means "everything".
  const ws = scopedAction(view('workspace', rows), t, false);
  assert.equal(ws.label, 'action.stopWorkspace', 'stop says 本工作区');
  assert.deepEqual(ws.ids, ['api', 'web'], 'the request names exactly the visible rows');
  assert.equal(ws.scopeNote, 'notice.scopedCount(count=2)', 'and the tooltip counts them');

  // The auto mode resolves to a concrete path upstream, so it behaves like
  // workspace here; the two share a label because both act on one workspace.
  assert.equal(scopedAction(view('auto', rows), t, true).label, 'action.startWorkspace');
  // 其它 is a scope too, not the whole table — its button must not imply otherwise.
  assert.deepEqual(scopedAction(view('other', rows), t, true).ids, ['api', 'web'], '其它 acts on its rows only');

  // An empty view is a reason, not a request: no-op POSTs confuse more than they help.
  const empty = scopedAction(view('workspace', []), t, true);
  assert.equal(empty.empty, true, 'the button knows it has nothing to act on');
});

test('a workspace’s short name is the last path element, with junk trimmed', () => {
  assert.equal(workspaceShortName('D:\\garden\\garden-api', ''), 'garden-api', 'basename of a Windows path');
  assert.equal(workspaceShortName('D:\\garden\\', ''), 'garden', 'a trailing separator is not a name');
  assert.equal(workspaceShortName('/srv/api/', ''), 'api', 'posix works too');
  assert.equal(workspaceShortName('', 'D:\\x\\y'), 'y', 'no title falls back to the path');
  assert.equal(workspaceShortName('花园服务', 'D:\\x\\y'), '花园服务', 'a real title wins over the path');
  assert.equal(workspaceShortName('', ''), '', 'nothing resolves to nothing, never a stray separator');
  assert.equal(workspaceShortName(undefined, undefined), '', 'missing input stays empty');
});

test('the pill counts the workspace, not the chips, and names what it hides', () => {
  const running = { id: 'a', state: 'running' };
  const starting = { id: 'b', state: 'starting' };
  const stopped = { id: 'c', state: 'stopped' };
  const failed = { id: 'd', state: 'failed' };
  // A useScopeView-shaped object: workspace-level visible rows, the hidden live
  // count from applyFilters, and the resolved workspace for the tooltip name.
  const base = {
    visible: [running, starting, stopped, failed],
    effective: { mode: 'workspace', path: 'D:\\garden' },
    resolved: { found: true, title: 'D:\\projects\\garden', path: 'D:\\garden' },
    hiddenLive: 2,
  };
  const pill = pillView(base, t);
  assert.deepEqual([pill.running, pill.total], [2, 4], 'a failed service is visible but not running');
  assert.equal(pill.summary, 'header.summary(running=2,total=4)');
  assert.equal(pill.elsewhere, 2, 'the hidden live services are reported');
  assert.equal(pill.elsewhereNote, 'header.elsewhere(count=2)');
  assert.equal(pill.scoped, true, 'the tooltip says which workspace this is');
  assert.equal(pill.name, 'garden', 'short name from the deepest path element');

  // 全部 covers everything, so there is nothing outside the pill to warn about —
  // the elsewhere line would be a contradiction, not a caveat.
  const all = pillView({ ...base, effective: { mode: 'all' }, resolved: { found: false } }, t);
  assert.equal(all.elsewhere, 0, 'the whole table leaves nothing elsewhere');
  assert.equal(all.scoped, false, 'and the tooltip stays unscoped');

  // 其它 is the outside on purpose; warning about the outside would be absurd.
  const other = pillView({ ...base, effective: { mode: 'other' }, resolved: { found: false } }, t);
  assert.equal(other.elsewhere, 0, 'the other-workspaces view hides nothing that matters');
});

test('the scope view counts services running outside it, for the pill', () => {
  const projects = [
    { id: 'api', cwd: 'D:\\garden\\api', state: 'running' },
    { id: 'web', cwd: 'D:\\garden\\web', state: 'stopped' },
    { id: 'other', cwd: 'D:\\workspace\\other', state: 'running' },
    { id: 'stray', cwd: 'C:\\scratch', state: 'starting' },
    { id: 'dead', cwd: 'C:\\scratch2', state: 'failed' },
  ];
  const view = applyFilters(projects, { mode: 'workspace', path: 'D:\\garden' }, []);
  assert.equal(view.hidden, 3, 'three rows leave the view');
  assert.equal(view.hiddenLive, 2, 'two of them are live — the pill has to say so');
  // The whole-table view hides nothing, live included.
  assert.equal(applyFilters(projects, { mode: 'all' }, []).hiddenLive, 0);
});

if (failures > 0) {
  console.log(`\n${total - failures}/${total} client tests passed`);
  process.exitCode = 1;
} else {
  console.log(`\n${total}/${total} client tests passed`);
}
