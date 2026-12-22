import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { activeThemeId, findIconTheme, managedBaseThemeId, MANAGED_THEME_ID, readThemeDocument } from './themeInspector';
import { buildManagedTheme, importIcon, parseReference, type ImportedIcon, type NameMap } from './themeParser';

/**
 * Themes without a folder association setting are handled with a copy of their JSON that this
 * extension contributes as an icon theme. The original theme's files are never touched.
 */

export const MANAGED_FOLDERS = 'managed.associations';
export const MANAGED_ROOTS = 'managed.rootAssociations';

let pending: Promise<void> = Promise.resolve();

/** Rebuilds the copy if it is in use. Calls run one after another. */
export function syncManagedTheme(extensionPath: string, force = false): Promise<void> {
  const run = async (): Promise<void> => {
    if (force || activeThemeId() === MANAGED_THEME_ID) {
      await writeManagedTheme(extensionPath);
    }
  };
  const result = pending.then(run);
  pending = result.catch(() => undefined);
  return result;
}

async function writeManagedTheme(extensionPath: string): Promise<void> {
  const baseId = managedBaseThemeId();
  const theme = baseId ? findIconTheme(baseId) : undefined;
  if (!baseId || !theme) {
    return;
  }
  const outputDir = path.join(extensionPath, 'theme');
  const copies = new Map<string, string>();
  const folders = managedRules(MANAGED_FOLDERS, baseId);
  const roots = managedRules(MANAGED_ROOTS, baseId);
  const imported = await importIcons(baseId, [...Object.values(folders), ...Object.values(roots)]);
  const document = buildManagedTheme(
    await readThemeDocument(theme),
    path.dirname(theme.file),
    folders,
    roots,
    (file) => relativeFrom(outputDir, file, copies),
    imported,
  );
  for (const [source, destination] of copies) {
    await mkdir(path.dirname(destination), { recursive: true });
    await copyFile(source, destination);
  }

  const output = path.join(outputDir, 'managed-icon-theme.json');
  const content = JSON.stringify(document);
  const previous = await readFile(output, 'utf8').catch(() => '');
  if (previous !== content) {
    await mkdir(outputDir, { recursive: true });
    await writeFile(output, content, 'utf8');
  }
}

/** Reads the icons that come from other installed themes. Missing themes are skipped. */
async function importIcons(baseId: string, references: string[]): Promise<ImportedIcon[]> {
  const iconsByTheme = new Map<string, Set<string>>();
  for (const reference of references) {
    const { themeId, iconId } = parseReference(reference, baseId);
    if (themeId !== baseId) {
      iconsByTheme.set(themeId, (iconsByTheme.get(themeId) ?? new Set()).add(iconId));
    }
  }
  const imported: ImportedIcon[] = [];
  for (const [themeId, iconIds] of iconsByTheme) {
    const theme = findIconTheme(themeId);
    const document = theme && (await readThemeDocument(theme).catch(() => undefined));
    if (!theme || !document) {
      continue;
    }
    for (const iconId of iconIds) {
      const icon = importIcon(document, path.dirname(theme.file), themeId, iconId);
      if (icon) {
        imported.push(icon);
      }
    }
  }
  return imported;
}

/** Workspace rules win over user rules, as with any VS Code setting. */
function managedRules(key: string, themeId: string): NameMap {
  const inspected = vscode.workspace.getConfiguration('folderIconPicker').inspect<Record<string, NameMap>>(key);
  return { ...inspected?.globalValue?.[themeId], ...inspected?.workspaceValue?.[themeId] };
}

/** Icon themes only accept relative paths, so files on another Windows drive have to be copied. */
function relativeFrom(outputDir: string, file: string, copies: Map<string, string>): string {
  let target = file;
  if (path.parse(file).root.toLowerCase() !== path.parse(outputDir).root.toLowerCase()) {
    const folder = createHash('sha1').update(path.dirname(file)).digest('hex').slice(0, 12);
    target = path.join(outputDir, 'assets', folder, path.basename(file));
    copies.set(file, target);
  }
  return path.relative(outputDir, target).split(path.sep).join('/');
}
