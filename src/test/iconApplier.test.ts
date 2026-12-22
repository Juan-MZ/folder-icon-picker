import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { beforeEach, test } from 'node:test';
import { applyIcon, currentIcon, hasCustomRule, removeRules, restoreDefaultIcon, savedRules, type ApplyContext } from '../iconApplier';
import { inspectActiveTheme, installedIconThemes, loadOtherTheme } from '../themeInspector';
import { changes, reset, state } from './vscodeMock';

const DOCUMENT = {
  iconDefinitions: {
    folder: { iconPath: './folder.svg' },
    'folder-docs': { iconPath: './folder-docs.svg' },
    'folder-test': { iconPath: './folder-test.svg' },
    _fd_docs: { iconPath: './folder_type_docs.svg' },
  },
  folder: 'folder',
  folderNames: { test: 'folder-test' } as Record<string, string>,
};

let root: string;
let themeFile: string;

beforeEach(() => {
  reset();
  root = mkdtempSync(path.join(tmpdir(), 'folder-icon-picker-'));
  mkdirSync(path.join(root, 'own', 'theme'), { recursive: true });
  mkdirSync(path.join(root, 'theme'));
  themeFile = path.join(root, 'theme', 'icons.json');
  writeFileSync(themeFile, JSON.stringify(DOCUMENT));
});

function install(id: string, properties: Record<string, { type: string }> = {}): void {
  state.user['workbench.iconTheme'] = id;
  state.extensions = [
    { packageJSON: {} },
    {
      extensionPath: path.join(root, 'theme'),
      isActive: true,
      packageJSON: { contributes: { iconThemes: [{ id, label: 'Theme', path: './icons.json' }], configuration: { properties } } },
    },
  ];
}

/** Rewrites the theme file like a real theme does when its settings change. */
function themeRebuildsWith(rules: () => Record<string, string>): void {
  changes.on('change', () => {
    writeFileSync(themeFile, JSON.stringify({ ...DOCUMENT, folderNames: { ...DOCUMENT.folderNames, ...rules() } }));
  });
}

async function open(name: string, isRoot = false): Promise<ApplyContext> {
  const inspection = await inspectActiveTheme();
  assert.equal(inspection.status, 'ok');
  assert(inspection.status === 'ok');
  return {
    extensionPath: path.join(root, 'own'),
    theme: inspection.theme,
    managed: inspection.managed,
    target: { name, isRoot },
  };
}

function icon(context: ApplyContext, id: string) {
  const found = context.theme.icons.find((candidate) => candidate.id === id);
  assert(found);
  return found;
}

const map = (key: string, scope: 'user' | 'workspace') => (state[scope][key] ?? {}) as Record<string, string>;

test('Material: writes the short name, keeps other rules and restores', async () => {
  const key = 'material-icon-theme.folders.associations';
  install('material-icon-theme');
  state.workspace[key] = { api: 'docs' };
  themeRebuildsWith(() => Object.fromEntries(Object.entries(map(key, 'workspace')).map(([k, v]) => [k, `folder-${v}`])));

  let context = await open('Billing');
  assert.equal(await applyIcon(context, icon(context, 'folder-docs'), 'workspace'), 'theme-setting');
  assert.deepEqual(state.workspace[key], { api: 'docs', billing: 'docs' });
  assert.equal(state.user[key], undefined);

  context = await open('Billing');
  assert.equal(hasCustomRule(context), true);
  assert.equal(currentIcon(context), 'folder-docs');
  assert.equal(await restoreDefaultIcon(context), true);
  assert.deepEqual(state.workspace[key], { api: 'docs' });
});

test('Material: a user rule would hide a workspace one, so it asks first', async () => {
  const key = 'material-icon-theme.folders.associations';
  install('material-icon-theme');
  state.user[key] = { docs: 'test' };
  themeRebuildsWith(() =>
    Object.fromEntries(Object.entries({ ...map(key, 'workspace'), ...map(key, 'user') }).map(([k, v]) => [k, `folder-${v}`])),
  );
  const context = await open('docs');

  state.answers = [undefined];
  assert.equal(await applyIcon(context, icon(context, 'folder-docs'), 'workspace'), 'cancelled');
  assert.equal(state.workspace[key], undefined);

  state.answers = [0];
  assert.equal(await applyIcon(context, icon(context, 'folder-docs'), 'workspace'), 'theme-setting');
  assert.deepEqual(state.workspace[key], { docs: 'docs' });
  assert.deepEqual(state.user[key], { docs: 'docs' });
});

test('vscode-icons: writes its rule format and asks it to rebuild when needed', async () => {
  const key = 'vsicons.associations.folders';
  install('vscode-icons');
  state.workspace[key] = [{ icon: 'aws', extensions: ['infra'], format: 'svg' }];
  state.onCommand = () => {
    writeFileSync(themeFile, JSON.stringify({ ...DOCUMENT, folderNames: { billing: '_fd_docs' } }));
  };
  const context = await open('billing');
  await applyIcon(context, icon(context, '_fd_docs'), 'workspace');
  assert.deepEqual(state.workspace[key], [
    { icon: 'aws', extensions: ['infra'], format: 'svg' },
    { icon: 'docs', extensions: ['billing'], format: 'svg' },
  ]);
  assert.deepEqual(state.commands, ['vscode-icons.regenerateIcons']);
  assert.deepEqual(state.dialogs, []);
});

test('Symbols: a first workspace rule keeps the user rules visible, and restoring cleans up', async () => {
  const key = 'symbols.folders.associations';
  install('symbols');
  state.user[key] = { api: 'folder-test' };
  themeRebuildsWith(() => (state.workspace[key] ?? state.user[key] ?? {}) as Record<string, string>);
  let context = await open('billing');
  await applyIcon(context, icon(context, 'folder-docs'), 'workspace');
  assert.deepEqual(state.workspace[key], { api: 'folder-test', billing: 'folder-docs' });
  context = await open('billing');
  await restoreDefaultIcon(context);
  assert.equal(state.workspace[key], undefined);
  assert.deepEqual(state.user[key], { api: 'folder-test' });
});

test('unknown theme with a working setting: finds the name format that it accepts', async () => {
  const key = 'other.folders.associations';
  install('other', { [key]: { type: 'object' } });
  themeRebuildsWith(() =>
    Object.fromEntries(
      Object.entries(map(key, 'workspace')).filter(([, v]) => !v.startsWith('folder-')).map(([k, v]) => [k, `folder-${v}`]),
    ),
  );
  const context = await open('billing');
  await applyIcon(context, icon(context, 'folder-docs'), 'workspace');
  assert.deepEqual(state.workspace[key], { billing: 'docs' });
  assert.deepEqual(state.dialogs, []);
});

test('unknown theme that ignores its own setting: undoes the change and uses the managed copy', async () => {
  const key = 'other.folders.associations';
  install('other', { [key]: { type: 'object' } });
  let context = await open('billing');
  assert.equal(await applyIcon(context, icon(context, 'folder-docs'), 'workspace'), 'managed-copy');
  assert.equal(state.workspace[key], undefined);
  assert.equal(state.workspace['workbench.iconTheme'], 'folder-icon-picker-managed');
  assert.deepEqual(state.workspace['folderIconPicker.managed.associations'], { other: { billing: 'folder-docs' } });
  const file = path.join(root, 'own', 'theme', 'managed-icon-theme.json');
  const copy = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(copy.folderNames.billing, 'folder-docs');
  assert.equal(path.resolve(path.dirname(file), copy.iconDefinitions.folder.iconPath), path.join(root, 'theme', 'folder.svg'));
  assert.deepEqual(JSON.parse(readFileSync(themeFile, 'utf8')), DOCUMENT);

  // From here the managed copy is active: a second change updates it.
  context = await open('billing');
  assert.equal(context.managed, true);
  assert.equal(currentIcon(context), 'folder-docs');
  await applyIcon(context, icon(context, 'folder-test'), 'workspace');
  assert.deepEqual(state.dialogs, []);

  await restoreDefaultIcon(await open('billing'));
  assert.deepEqual(state.workspace['workbench.iconTheme'], undefined);
  assert.equal(state.user['workbench.iconTheme'], 'other');
  assert.equal(state.workspace['folderIconPicker.managed.baseTheme'], undefined);
});

test('a rule for one parent folder lives next to the general one, and both can be listed and removed', async () => {
  const key = 'symbols.folders.associations';
  install('symbols');
  themeRebuildsWith(() => map(key, 'workspace'));
  const general = await open('assets');
  await applyIcon(general, icon(general, 'folder-docs'), 'workspace');
  const specific = await open('Web/assets');
  await applyIcon(specific, icon(specific, 'folder-test'), 'workspace');
  assert.deepEqual(state.workspace[key], { assets: 'folder-docs', 'web/assets': 'folder-test' });
  assert.equal(currentIcon(await open('web/assets')), 'folder-test');
  assert.equal(currentIcon(await open('assets')), 'folder-docs');

  const rules = savedRules(specific);
  assert.deepEqual(rules.map((rule) => [rule.name, rule.icon, rule.scope]), [
    ['assets', 'folder-docs', 'workspace'],
    ['web/assets', 'folder-test', 'workspace'],
  ]);
  await removeRules(specific, rules);
  assert.equal(state.workspace[key], undefined);
});

test('an icon from another installed theme is added to a copy of the active one', async () => {
  install('material-icon-theme');
  mkdirSync(path.join(root, 'other'));
  writeFileSync(path.join(root, 'other', 'icons.json'), JSON.stringify({
    iconDefinitions: {
      'folder-star': { iconPath: './star.svg' },
      'folder-star-open': { iconPath: './star-open.svg' },
      'folder-star-light': { iconPath: './star-light.svg' },
    },
    folderNames: { star: 'folder-star' },
    folderNamesExpanded: { star: 'folder-star-open' },
    light: { folderNames: { star: 'folder-star-light' } },
  }));
  state.extensions.push({
    extensionPath: path.join(root, 'other'),
    isActive: false,
    packageJSON: { contributes: { iconThemes: [{ id: 'other', path: './icons.json' }] } },
  });
  const source = installedIconThemes().find((theme) => theme.id === 'other');
  assert(source);
  const star = (await loadOtherTheme(source))?.icons.find((candidate) => candidate.id === 'folder-star');
  assert(star);

  let context = await open('billing');
  assert.equal(await applyIcon(context, star, 'workspace', 'other'), 'managed-copy');
  assert.deepEqual(state.workspace['folderIconPicker.managed.associations'], {
    'material-icon-theme': { billing: 'other::folder-star' },
  });
  const file = path.join(root, 'own', 'theme', 'managed-icon-theme.json');
  const copy = JSON.parse(readFileSync(file, 'utf8'));
  const iconFile = (id: string) => path.relative(root, path.resolve(path.dirname(file), copy.iconDefinitions[id].iconPath));
  assert.equal(iconFile(copy.folderNames.billing), path.join('other', 'star.svg'));
  assert.equal(iconFile(copy.folderNamesExpanded.billing), path.join('other', 'star-open.svg'));
  assert.equal(iconFile(copy.light.folderNames.billing), path.join('other', 'star-light.svg'));
  assert.equal(copy.folderNames.test, 'folder-test');

  context = await open('billing');
  assert.equal(currentIcon(context), 'other::folder-star');
  await restoreDefaultIcon(context);
  assert.equal(state.workspace['workbench.iconTheme'], undefined);
});

test('without a workspace everything goes to the user settings', async () => {
  install('symbols');
  state.folders = undefined;
  themeRebuildsWith(() => map('symbols.folders.associations', 'user'));
  const context = await open('billing');
  await applyIcon(context, icon(context, 'folder-docs'), 'workspace');
  assert.deepEqual(state.workspace, {});
  assert.deepEqual(state.user['symbols.folders.associations'], { billing: 'folder-docs' });
});

test('reports missing themes, themes without folders and broken files', async () => {
  assert.equal((await inspectActiveTheme()).status, 'no-theme');
  state.user['workbench.iconTheme'] = null;
  assert.equal((await inspectActiveTheme()).status, 'no-theme');
  state.user['workbench.iconTheme'] = 'uninstalled';
  assert.equal((await inspectActiveTheme()).status, 'not-found');
  install('files-only');
  writeFileSync(themeFile, '{"iconDefinitions":{"a":{"iconPath":"a.svg"}},"file":"a"}');
  const inspection = await inspectActiveTheme();
  assert(inspection.status === 'ok' && inspection.theme.icons.length === 0);
  writeFileSync(themeFile, '{"iconDefinitions":');
  assert.equal((await inspectActiveTheme()).status, 'unreadable');
});
