import * as path from 'node:path';
import { parse, type ParseError } from 'jsonc-parser';

/** Pure helpers for VS Code file icon theme documents. No dependency on the `vscode` module. */

export interface IconDefinition {
  iconPath?: string;
  iconMaskPath?: string;
  fontCharacter?: string;
  fontColor?: string;
  fontSize?: string;
  fontId?: string;
}

export interface FontDefinition {
  id: string;
  src: { path: string; format: string }[];
  weight?: string;
  style?: string;
  size?: string;
}

export type NameMap = Record<string, string>;

export interface Associations {
  folder?: string;
  folderExpanded?: string;
  rootFolder?: string;
  rootFolderExpanded?: string;
  folderNames?: NameMap;
  folderNamesExpanded?: NameMap;
  rootFolderNames?: NameMap;
  rootFolderNamesExpanded?: NameMap;
  [key: string]: unknown;
}

export interface ThemeDocument extends Associations {
  iconDefinitions: Record<string, IconDefinition>;
  fonts?: FontDefinition[];
  light?: Associations;
  highContrast?: Associations;
}

export type Glyph =
  | { kind: 'image'; file: string }
  | { kind: 'mask'; file: string }
  | { kind: 'font'; character: string; color?: string; fontId?: string };

export interface FolderIcon {
  /** Key of the icon in `iconDefinitions`. */
  id: string;
  /** Readable name shown in the picker. */
  label: string;
  closed: Glyph;
  open?: Glyph;
  lightClosed?: Glyph;
  /** Folder names that already use this icon, so searching "tests" finds the "test" icon. */
  usedBy: string[];
}

/** Which icon ids stand for the open / light versions of a given closed icon. */
interface Variants {
  expanded: Map<string, string>;
  light: Map<string, string>;
  highContrast: Map<string, string>;
}

const FOLDER_WORD = /(^|[-_./\\])(folder|fd|dir|directory)(?=$|[-_.\s])/i;
const OPEN_SUFFIX = /[-_.]?(open(ed)?|expanded)$/i;

/** Parses comments, trailing commas, minified files and a leading BOM, like VS Code does. */
export function parseThemeDocument(text: string): ThemeDocument {
  const errors: ParseError[] = [];
  const value: unknown = parse(text.replace(/^\uFEFF/, ''), errors, { allowTrailingComma: true });
  if (errors.length > 0 || typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('The icon theme file is not valid JSON.');
  }
  const doc = value as Partial<ThemeDocument>;
  return { ...doc, iconDefinitions: doc.iconDefinitions ?? {} };
}

export function findKey(map: Record<string, unknown> | undefined, name: string): string | undefined {
  const wanted = name.toLowerCase();
  return Object.keys(map ?? {}).find((key) => key.toLowerCase() === wanted);
}

/** Icon id that the theme currently gives to a folder, or undefined when it uses the default icon. */
export function assignedIcon(doc: ThemeDocument, folderName: string, isRoot: boolean): string | undefined {
  const map = isRoot ? doc.rootFolderNames : doc.folderNames;
  const key = findKey(map, folderName);
  return key === undefined ? undefined : map?.[key];
}

export function defaultIcon(doc: ThemeDocument, isRoot: boolean): string | undefined {
  return (isRoot && doc.rootFolder) || doc.folder || undefined;
}

function pair(from: NameMap | undefined, to: NameMap | undefined, into: Map<string, string>): void {
  for (const [name, id] of Object.entries(from ?? {})) {
    const other = to?.[name];
    if (other && !into.has(id)) {
      into.set(id, other);
    }
  }
}

function pairIds(from: string | undefined, to: string | undefined, into: Map<string, string>): void {
  if (from && to && !into.has(from)) {
    into.set(from, to);
  }
}

function collectVariants(doc: ThemeDocument): Variants {
  const variants: Variants = { expanded: new Map(), light: new Map(), highContrast: new Map() };
  for (const scope of [doc, doc.light, doc.highContrast]) {
    pair(scope?.folderNames, scope?.folderNamesExpanded, variants.expanded);
    pair(scope?.rootFolderNames, scope?.rootFolderNamesExpanded, variants.expanded);
    pairIds(scope?.folder, scope?.folderExpanded, variants.expanded);
    pairIds(scope?.rootFolder, scope?.rootFolderExpanded, variants.expanded);
  }
  for (const [scope, into] of [
    [doc.light, variants.light],
    [doc.highContrast, variants.highContrast],
  ] as const) {
    pair(doc.folderNames, scope?.folderNames, into);
    pair(doc.rootFolderNames, scope?.rootFolderNames, into);
    pairIds(doc.folder, scope?.folder, into);
    pairIds(doc.rootFolder, scope?.rootFolder, into);
  }
  // Icons no folder uses yet can still follow the theme's naming: "x" + "x-open".
  for (const id of Object.keys(doc.iconDefinitions)) {
    if (OPEN_SUFFIX.test(id)) {
      pairIds(id.replace(OPEN_SUFFIX, ''), id, variants.expanded);
    }
  }
  return variants;
}

function toGlyph(definition: IconDefinition | undefined, themeDir: string): Glyph | undefined {
  if (definition?.iconPath) {
    return { kind: 'image', file: path.resolve(themeDir, definition.iconPath) };
  }
  if (definition?.iconMaskPath) {
    return { kind: 'mask', file: path.resolve(themeDir, definition.iconMaskPath) };
  }
  if (definition?.fontCharacter) {
    return {
      kind: 'font',
      character: decodeFontCharacter(definition.fontCharacter),
      ...(definition.fontColor ? { color: definition.fontColor } : {}),
      ...(definition.fontId ? { fontId: definition.fontId } : {}),
    };
  }
  return undefined;
}

/** Icon themes write font characters as CSS escapes ("\\E001"). */
function decodeFontCharacter(value: string): string {
  const match = /^\\([0-9a-f]{1,6})$/i.exec(value);
  return match?.[1] ? String.fromCodePoint(parseInt(match[1], 16)) : value;
}

export function iconLabel(id: string): string {
  const label = id
    .replace(/^_+/, '')
    .replace(/^(folder|fd|dir|directory)[-_. ]+/i, '')
    .replace(/[-_. ]+(folder|dir|directory)$/i, '')
    .replace(/[-_]+/g, ' ')
    .trim();
  return label || id;
}

/** Every distinct folder icon that the theme can draw, sorted by name. */
export function extractFolderIcons(doc: ThemeDocument, themeDir: string): FolderIcon[] {
  const variants = collectVariants(doc);
  const usedBy = new Map<string, Set<string>>();
  const ids = new Set<string>();

  const use = (id: string | undefined, name?: string): void => {
    if (!id) {
      return;
    }
    ids.add(id);
    if (name) {
      // Themes repeat each name as ".x", "_x", "__x__"; one is enough for search.
      const clean = name.toLowerCase().replace(/^[._-]+|_+$/g, '');
      usedBy.set(id, (usedBy.get(id) ?? new Set()).add(clean));
    }
  };

  use(doc.folder);
  use(doc.rootFolder);
  for (const map of [doc.folderNames, doc.rootFolderNames]) {
    for (const [name, id] of Object.entries(map ?? {})) {
      use(id, name);
    }
  }

  // Icons that only show up as somebody's open or light version are not separate choices.
  const secondary = new Set([
    ...variants.expanded.values(),
    ...variants.light.values(),
    ...variants.highContrast.values(),
    ...variantIds(doc),
  ]);
  for (const [id, definition] of Object.entries(doc.iconDefinitions)) {
    const file = path.posix.basename((definition.iconPath ?? definition.iconMaskPath ?? '').replace(/\\/g, '/'));
    if (!ids.has(id) && !secondary.has(id) && (FOLDER_WORD.test(id) || FOLDER_WORD.test(file))) {
      ids.add(id);
    }
  }

  const icons: FolderIcon[] = [];
  for (const id of ids) {
    const closed = toGlyph(doc.iconDefinitions[id], themeDir);
    if (!closed) {
      continue;
    }
    const open = toGlyph(doc.iconDefinitions[variants.expanded.get(id) ?? ''], themeDir);
    const lightClosed = toGlyph(doc.iconDefinitions[variants.light.get(id) ?? ''], themeDir);
    icons.push({
      id,
      label: iconLabel(id),
      closed,
      ...(open ? { open } : {}),
      ...(lightClosed ? { lightClosed } : {}),
      usedBy: [...(usedBy.get(id) ?? [])].sort(),
    });
  }
  return icons.sort((a, b) => a.label.localeCompare(b.label, 'en', { numeric: true }));
}

/** Ids of light-theme definitions that no folder name points to, such as `_fd_light_x`. */
function variantIds(doc: ThemeDocument): string[] {
  return Object.keys(doc.iconDefinitions).filter((id) => {
    const base = id.replace(/[-_.](light|highcontrast|hc)(?=$|[-_.])/i, '');
    return base !== id && base in doc.iconDefinitions;
  });
}

/** Separates the theme and the icon in rules that use an icon from another theme. */
const REFERENCE = '::';

export function foreignReference(themeId: string, iconId: string): string {
  return `${themeId}${REFERENCE}${iconId}`;
}

/** Splits "theme::icon". Plain ids belong to `ownThemeId`. */
export function parseReference(reference: string, ownThemeId: string): { themeId: string; iconId: string } {
  const index = reference.indexOf(REFERENCE);
  return index < 0
    ? { themeId: ownThemeId, iconId: reference }
    : { themeId: reference.slice(0, index), iconId: reference.slice(index + REFERENCE.length) };
}

/** Icon of another theme, ready to be added to a managed copy. All its paths are absolute. */
export interface ImportedIcon {
  reference: string;
  definitions: Record<string, IconDefinition>;
  fonts: FontDefinition[];
  expanded: [closed: string, open: string][];
  light?: string;
  highContrast?: string;
}

export function importIcon(source: ThemeDocument, themeDir: string, themeId: string, iconId: string): ImportedIcon | undefined {
  const variants = collectVariants(source);
  const definitions: Record<string, IconDefinition> = {};
  const absolute = (file: string): string => path.resolve(themeDir, file);

  const add = (id: string | undefined): string | undefined => {
    const definition = id === undefined ? undefined : source.iconDefinitions[id];
    if (id === undefined || !definition) {
      return undefined;
    }
    const reference = foreignReference(themeId, id);
    const copy = { ...definition };
    if (copy.iconPath) {
      copy.iconPath = absolute(copy.iconPath);
    }
    if (copy.iconMaskPath) {
      copy.iconMaskPath = absolute(copy.iconMaskPath);
    }
    const fontId = copy.fontId ?? source.fonts?.[0]?.id;
    if (copy.fontCharacter && fontId) {
      copy.fontId = foreignReference(themeId, fontId).replace(REFERENCE, '-');
    }
    definitions[reference] = copy;
    return reference;
  };

  const reference = add(iconId);
  if (!reference) {
    return undefined;
  }
  const lightId = variants.light.get(iconId);
  const highContrastId = variants.highContrast.get(iconId);
  const expanded: [string, string][] = [];
  for (const id of new Set([iconId, lightId, highContrastId])) {
    const closed = add(id);
    const open = add(id === undefined ? undefined : variants.expanded.get(id));
    if (closed && open) {
      expanded.push([closed, open]);
    }
  }
  const light = add(lightId);
  const highContrast = add(highContrastId);
  const usesFonts = Object.values(definitions).some((definition) => definition.fontCharacter);
  return {
    reference,
    definitions,
    fonts: usesFonts
      ? (source.fonts ?? []).map((font) => ({
          ...font,
          id: foreignReference(themeId, font.id).replace(REFERENCE, '-'),
          src: font.src.map((file) => ({ ...file, path: absolute(file.path) })),
        }))
      : [],
    expanded,
    ...(light ? { light } : {}),
    ...(highContrast ? { highContrast } : {}),
  };
}

/**
 * Copy of `doc` with extra folder rules. `rewritePath` receives an absolute file path and
 * returns the path to store, because the copy lives in a different folder than the original.
 */
export function buildManagedTheme(
  doc: ThemeDocument,
  themeDir: string,
  folders: NameMap,
  roots: NameMap,
  rewritePath: (absolutePath: string) => string,
  imported: readonly ImportedIcon[] = [],
): ThemeDocument {
  const result = structuredClone(doc);
  const variants = collectVariants(doc);
  for (const icon of imported) {
    Object.assign(result.iconDefinitions, icon.definitions);
    for (const font of icon.fonts) {
      if (!result.fonts?.some((existing) => existing.id === font.id)) {
        (result.fonts ??= []).push(structuredClone(font));
      }
    }
    icon.expanded.forEach(([closed, open]) => variants.expanded.set(closed, open));
    if (icon.light) {
      variants.light.set(icon.reference, icon.light);
    }
    if (icon.highContrast) {
      variants.highContrast.set(icon.reference, icon.highContrast);
    }
  }
  const move = (relative: string): string => rewritePath(path.resolve(themeDir, relative));

  for (const [id, original] of Object.entries(result.iconDefinitions)) {
    const definition = { ...original };
    result.iconDefinitions[id] = definition;
    if (definition.iconPath) {
      definition.iconPath = move(definition.iconPath);
    }
    if (definition.iconMaskPath) {
      definition.iconMaskPath = move(definition.iconMaskPath);
    }
  }
  for (const font of result.fonts ?? []) {
    for (const source of font.src) {
      source.path = move(source.path);
    }
  }

  const assign = (scope: Associations, key: 'folderNames' | 'rootFolderNames', name: string, id: string): void => {
    const expandedKey = `${key}Expanded` as const;
    for (const [mapKey, value] of [
      [key, id],
      // Always set: without it VS Code would show the theme's default open folder instead.
      [expandedKey, variants.expanded.get(id) ?? id],
    ] as const) {
      const map = (scope[mapKey] ??= {});
      const existing = findKey(map, name);
      if (existing !== undefined) {
        delete map[existing];
      }
      map[name.toLowerCase()] = value;
    }
  };

  for (const [key, rules] of [
    ['folderNames', folders],
    ['rootFolderNames', roots],
  ] as const) {
    for (const [name, id] of Object.entries(rules)) {
      if (!result.iconDefinitions[id]) {
        continue;
      }
      assign(result, key, name, id);
      // Light and high contrast rules win over the general ones, so they need the rule too.
      if (result.light || variants.light.has(id)) {
        assign((result.light ??= {}), key, name, variants.light.get(id) ?? id);
      }
      if (result.highContrast || variants.highContrast.has(id)) {
        assign((result.highContrast ??= {}), key, name, variants.highContrast.get(id) ?? id);
      }
    }
  }
  return result;
}
