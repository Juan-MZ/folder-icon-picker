import assert from 'node:assert/strict';
import * as path from 'node:path';
import { test } from 'node:test';
import { discoverFolderSetting, getFromRules, removeFromRules, setInMap, setInRules } from '../associations';
import { buildManagedTheme, extractFolderIcons, iconLabel, parseThemeDocument } from '../themeParser';

const THEME = parseThemeDocument(`\uFEFF{
  // comments and trailing commas are allowed
  "iconDefinitions": {
    "file": { "iconPath": "./icons/file.svg" },
    "folder": { "iconPath": "./icons/folder.svg" },
    "folder-open": { "iconPath": "./icons/folder-open.svg" },
    "folder-docs": { "iconPath": "./icons/folder-docs.svg" },
    "folder-docs-open": { "iconPath": "./icons/folder-docs-open.svg" },
    "folder-docs-light": { "iconPath": "./icons/folder-docs-light.svg" },
    "folder-unused": { "iconPath": "./icons/folder-unused.svg" },
    "folder-font": { "fontCharacter": "\\\\E001", "fontId": "glyphs" },
  },
  "fonts": [{ "id": "glyphs", "src": [{ "path": "./glyphs.woff", "format": "woff" }] }],
  "file": "file", "folder": "folder", "folderExpanded": "folder-open",
  "folderNames": { "docs": "folder-docs", ".docs": "folder-docs" },
  "folderNamesExpanded": { "docs": "folder-docs-open" },
  "light": { "folderNames": { "docs": "folder-docs-light" } },
}`);

test('lists each folder icon once, with its open and light versions', () => {
  const icons = extractFolderIcons(THEME, '/theme');
  assert.deepEqual(icons.map((icon) => icon.id).sort(), ['folder', 'folder-docs', 'folder-font', 'folder-unused']);
  const docs = icons.find((icon) => icon.id === 'folder-docs');
  assert.deepEqual(docs?.usedBy, ['docs']);
  assert.deepEqual(docs?.closed, { kind: 'image', file: path.resolve('/theme/icons/folder-docs.svg') });
  assert.deepEqual(docs?.open, { kind: 'image', file: path.resolve('/theme/icons/folder-docs-open.svg') });
  assert.deepEqual(docs?.lightClosed, { kind: 'image', file: path.resolve('/theme/icons/folder-docs-light.svg') });
  const font = icons.find((icon) => icon.id === 'folder-font');
  assert.deepEqual(font?.closed, { kind: 'font', character: '\uE001', fontId: 'glyphs' });
});

test('rejects broken JSON', () => {
  assert.throws(() => parseThemeDocument('{"iconDefinitions": {'));
  assert.throws(() => parseThemeDocument(''));
});

test('labels are readable', () => {
  assert.equal(iconLabel('_fd_api_blueprint'), 'api blueprint');
  assert.equal(iconLabel('folder-src'), 'src');
  assert.equal(iconLabel('folder'), 'folder');
});

test('the managed copy adds rules without touching the original', () => {
  const before = JSON.stringify(THEME);
  const copy = buildManagedTheme(THEME, '/theme', { SRC: 'folder-docs', gone: 'missing' }, {}, (file) => `X${file}`);
  assert.equal(JSON.stringify(THEME), before);
  assert.equal(copy.folderNames?.['src'], 'folder-docs');
  assert.equal(copy.folderNamesExpanded?.['src'], 'folder-docs-open');
  assert.equal(copy.light?.folderNames?.['src'], 'folder-docs-light');
  assert.equal(copy.folderNames?.['docs'], 'folder-docs');
  assert.equal(copy.folderNames?.['gone'], undefined);
  assert.equal(copy.iconDefinitions['folder']?.iconPath, `X${path.resolve('/theme/icons/folder.svg')}`);
  assert.equal(copy.fonts?.[0]?.src[0]?.path, `X${path.resolve('/theme/glyphs.woff')}`);
});

test('merging keeps the rules of other folders', () => {
  assert.deepEqual(setInMap({ Docs: 'a', src: 'b' }, 'docs', 'c'), { src: 'b', docs: 'c' });

  const rules = [
    { icon: 'shared', extensions: ['docs', 'src'], format: 'svg' },
    { icon: 'hidden', extensions: ['docs'], disabled: true },
    { icon: 'own', extensions: ['docs'], format: 'svg' },
  ];
  assert.equal(getFromRules(rules, 'Docs'), 'own');
  assert.deepEqual(setInRules(rules, 'Docs', 'new', false), [
    { icon: 'shared', extensions: ['src'], format: 'svg' },
    { icon: 'hidden', extensions: [], disabled: true },
    { icon: 'new', extensions: ['docs'], format: 'svg' },
  ]);
  assert.equal(removeFromRules(rules, 'docs').length, 2);
  assert.equal(rules[0]?.extensions.length, 2);
});

test('recognises folder association settings and ignores the rest', () => {
  const find = (key: string, type: string, root = false) =>
    discoverFolderSetting({ properties: { [key]: { type } } }, root)?.shape;
  assert.equal(find('mytheme.folders.associations', 'object'), 'map');
  assert.equal(find('mytheme.folderAssociations', 'object'), 'map');
  assert.equal(find('forked.associations.folders', 'array'), 'rules');
  assert.equal(find('mytheme.rootFolders.associations', 'object'), undefined);
  assert.equal(find('mytheme.rootFolders.associations', 'object', true), 'map');
  assert.equal(find('symbols.subfolder.file.associations', 'object'), undefined);
  assert.equal(find('mytheme.folders.color', 'string'), undefined);
  assert.equal(find('mytheme.folders.customClones', 'array'), undefined);
});
