import { findKey, type FolderIcon, type NameMap } from './themeParser';

/** Pure merge logic for the association settings of each theme. Inputs are never modified. */

/** `{ "folder": "icon" }`, used by Material Icon Theme, Symbols and most themes. */
export type MapValue = NameMap;

/** One rule of `vsicons.associations.folders`. */
export interface VsIconsRule {
  icon?: string;
  extensions?: string[];
  format?: string;
  light?: boolean;
  [key: string]: unknown;
}

export function setInMap(current: unknown, folder: string, icon: string): MapValue {
  return { ...removeFromMap(current, folder), [folder.toLowerCase()]: icon };
}

export function removeFromMap(current: unknown, folder: string): MapValue {
  const wanted = folder.toLowerCase();
  return Object.fromEntries(Object.entries(asMap(current)).filter(([key]) => key.toLowerCase() !== wanted));
}

export function getFromMap(current: unknown, folder: string): string | undefined {
  const map = asMap(current);
  const key = findKey(map, folder);
  return key === undefined ? undefined : map[key];
}

function asMap(value: unknown): MapValue {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as MapValue) : {};
}

/** Every folder in the setting with the name of its icon. */
export function listMap(current: unknown): [folder: string, icon: string][] {
  return Object.entries(asMap(current)).filter(([, icon]) => typeof icon === 'string');
}

export function listRules(current: unknown): [folder: string, icon: string][] {
  const icons = new Map<string, string>();
  for (const { icon, extensions, disabled } of asRules(current)) {
    if (icon && disabled !== true) {
      extensions?.forEach((folder) => icons.set(folder, icon));
    }
  }
  return [...icons];
}

export function setInRules(current: unknown, folder: string, icon: string, light: boolean): VsIconsRule[] {
  return [
    ...removeFromRules(current, folder),
    { icon, extensions: [folder.toLowerCase()], format: 'svg', ...(light ? { light: true } : {}) },
  ];
}

export function removeFromRules(current: unknown, folder: string): VsIconsRule[] {
  const wanted = folder.toLowerCase();
  return asRules(current).flatMap((rule) => {
    if (!rule.extensions?.some((name) => name.toLowerCase() === wanted)) {
      return [rule];
    }
    const extensions = rule.extensions.filter((name) => name.toLowerCase() !== wanted);
    // A rule can also disable, extend or override an icon; only drop it when nothing else is left.
    const hasOtherPurpose = 'disabled' in rule || 'extends' in rule || 'overrides' in rule;
    return extensions.length > 0 || hasOtherPurpose ? [{ ...rule, extensions }] : [];
  });
}

export function getFromRules(current: unknown, folder: string): string | undefined {
  const wanted = folder.toLowerCase();
  // The last matching rule wins in vscode-icons.
  return asRules(current)
    .filter((rule) => rule.extensions?.some((name) => name.toLowerCase() === wanted))
    .at(-1)?.icon;
}

function asRules(value: unknown): VsIconsRule[] {
  return Array.isArray(value) ? (value as VsIconsRule[]).filter((rule) => typeof rule === 'object' && rule !== null) : [];
}

/** Name that vscode-icons expects: `_fd_docs` or `folder_type_docs.svg` become `docs`. */
export function vsIconsName(icon: FolderIcon): string | undefined {
  const byId = /^_fd_(.+)$/.exec(icon.id)?.[1];
  if (byId) {
    return byId;
  }
  const file = icon.closed.kind === 'font' ? '' : icon.closed.file;
  return /folder_type_(?:light_)?(.+)\.\w+$/.exec(file)?.[1];
}

/** Material Icon Theme adds the `folder-` prefix itself, and reads an empty name as the plain folder. */
export function materialName(icon: FolderIcon): string | undefined {
  if (icon.id === 'folder') {
    return '';
  }
  return /^folder-(.+)$/.exec(icon.id)?.[1];
}

export interface DiscoveredSetting {
  key: string;
  shape: 'map' | 'rules';
}

const FOLDER_SETTING =
  /(^|[._-])(custom|root|workspace)?folders?[._-]?(icons?|names?)?[._-]?(associations?|mappings?|overrides?)$|(^|[._-])associations?[._-]folders?$/i;

/** Looks for a folder association setting in a theme's `contributes.configuration`. */
export function discoverFolderSetting(configuration: unknown, root: boolean): DiscoveredSetting | undefined {
  const sections = Array.isArray(configuration) ? configuration : [configuration];
  for (const section of sections as { properties?: Record<string, { type?: unknown }> }[]) {
    for (const [key, schema] of Object.entries(section?.properties ?? {})) {
      // The first segment is the extension's own prefix and says nothing about the setting.
      const name = key.split('.').slice(1).join('.');
      if (!FOLDER_SETTING.test(name) || /file/i.test(name) || /root/i.test(name) !== root) {
        continue;
      }
      if (schema?.type === 'object') {
        return { key, shape: 'map' };
      }
      if (schema?.type === 'array' && /associations?[._-]folders?$/i.test(name)) {
        return { key, shape: 'rules' };
      }
    }
  }
  return undefined;
}
