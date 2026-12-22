import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { extractFolderIcons, parseThemeDocument, type FolderIcon, type ThemeDocument } from './themeParser';

export const MANAGED_THEME_ID = 'folder-icon-picker-managed';

export interface IconTheme {
  id: string;
  label: string;
  extension: vscode.Extension<unknown>;
  /** Absolute path of the theme's JSON file. */
  file: string;
}

export interface LoadedTheme extends IconTheme {
  document: ThemeDocument;
  icons: FolderIcon[];
}

export type Inspection =
  | { status: 'ok'; theme: LoadedTheme; managed: boolean }
  | { status: 'no-theme' }
  | { status: 'not-found'; id: string }
  | { status: 'unreadable'; theme: IconTheme; reason: string };

export function activeThemeId(): string | undefined {
  return vscode.workspace.getConfiguration('workbench').get<string | null>('iconTheme') || undefined;
}

export function managedBaseThemeId(): string | undefined {
  return vscode.workspace.getConfiguration('folderIconPicker').get<string>('managed.baseTheme') || undefined;
}

/** Every icon theme contributed by the enabled extensions, except our own copy. */
export function installedIconThemes(): IconTheme[] {
  const themes: IconTheme[] = [];
  for (const extension of vscode.extensions.all) {
    const contributed: unknown = extension.packageJSON?.contributes?.iconThemes;
    if (!Array.isArray(contributed)) {
      continue;
    }
    for (const entry of contributed as { id?: unknown; label?: unknown; path?: unknown }[]) {
      if (typeof entry?.id === 'string' && typeof entry.path === 'string' && entry.id !== MANAGED_THEME_ID) {
        themes.push({
          id: entry.id,
          label: typeof entry.label === 'string' && !entry.label.startsWith('%') ? entry.label : entry.id,
          extension,
          file: path.join(extension.extensionPath, entry.path),
        });
      }
    }
  }
  return themes;
}

export function findIconTheme(id: string): IconTheme | undefined {
  return installedIconThemes().find((theme) => theme.id === id);
}

/** Loads a theme that is not in use. Returns undefined when it has nothing to offer. */
export async function loadOtherTheme(theme: IconTheme): Promise<LoadedTheme | undefined> {
  try {
    const loaded = await loadTheme(theme, false);
    return loaded.icons.length > 0 ? loaded : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Reads the theme's JSON. Some themes rewrite it while running, so a missing file gets a chance
 * after the extension starts, and a half-written one is read again.
 */
export async function readThemeDocument(theme: IconTheme, mayActivate = true): Promise<ThemeDocument> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt > 0) {
      await delay(150);
    }
    try {
      return parseThemeDocument(await readFile(theme.file, 'utf8'));
    } catch (error) {
      lastError = error;
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        if (!mayActivate || theme.extension.isActive) {
          continue;
        }
        // Symbols, for example, creates its theme file the first time it runs.
        await theme.extension.activate();
      }
    }
  }
  throw lastError;
}

export async function loadTheme(theme: IconTheme, mayActivate = true): Promise<LoadedTheme> {
  const document = await readThemeDocument(theme, mayActivate);
  return { ...theme, document, icons: extractFolderIcons(document, path.dirname(theme.file)) };
}

/** Resolves the active theme. For the managed copy, it returns the theme that the copy comes from. */
export async function inspectActiveTheme(): Promise<Inspection> {
  const activeId = activeThemeId();
  const managed = activeId === MANAGED_THEME_ID;
  const id = managed ? managedBaseThemeId() : activeId;
  if (!id) {
    return { status: 'no-theme' };
  }
  const theme = findIconTheme(id);
  if (!theme) {
    return { status: 'not-found', id };
  }
  try {
    // The list of icons may be empty: some themes only cover files.
    return { status: 'ok', theme: await loadTheme(theme), managed };
  } catch (error) {
    return { status: 'unreadable', theme, reason: error instanceof Error ? error.message : String(error) };
  }
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
