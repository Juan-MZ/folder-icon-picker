import { isDeepStrictEqual } from 'node:util';
import * as vscode from 'vscode';
import {
  discoverFolderSetting,
  getFromMap,
  getFromRules,
  listMap,
  listRules,
  materialName,
  removeFromMap,
  removeFromRules,
  setInMap,
  setInRules,
  vsIconsName,
} from './associations';
import { MANAGED_FOLDERS, MANAGED_ROOTS, syncManagedTheme } from './managedTheme';
import { delay, MANAGED_THEME_ID, readThemeDocument, type LoadedTheme } from './themeInspector';
import { assignedIcon, foreignReference, type FolderIcon, type NameMap, type ThemeDocument } from './themeParser';

export type Scope = 'workspace' | 'user';

export interface FolderTarget {
  /** Folder name, or "parent/name" for a rule that only applies inside that parent. */
  name: string;
  /** Workspace root folders have their own rules in VS Code. */
  isRoot: boolean;
}

export interface ApplyContext {
  extensionPath: string;
  theme: LoadedTheme;
  /** True when the managed copy of `theme` is the active icon theme. */
  managed: boolean;
  target: FolderTarget;
}

/** How a theme combines the same setting when it exists in both user and workspace settings. */
type Precedence = 'user-wins' | 'workspace-wins' | 'workspace-replaces-user';

/** One place where folder rules are stored. */
interface RuleStore {
  key: string;
  precedence: Precedence;
  /** Text to store for an icon, in order of preference. Empty when the theme cannot express it. */
  names(icon: FolderIcon, current: unknown): string[];
  get(value: unknown, folder: string): string | undefined;
  set(value: unknown, folder: string, name: string, icon: FolderIcon): unknown;
  remove(value: unknown, folder: string): unknown;
  list(value: unknown): [folder: string, icon: string][];
}

interface SettingStore extends RuleStore {
  /** False when the setting was only guessed from the manifest and has to prove that it works. */
  known: boolean;
  /** Command that makes the theme rebuild its icons if it does not do it by itself. */
  refreshCommand?: string;
}

const mapStore = { get: getFromMap, set: setInMap, remove: removeFromMap, list: listMap };
const rulesStore = {
  get: getFromRules,
  set: (value: unknown, folder: string, name: string, icon: FolderIcon) =>
    setInRules(value, folder, name, icon.lightClosed !== undefined && !isDeepStrictEqual(icon.lightClosed, icon.closed)),
  remove: removeFromRules,
  list: listRules,
};

const optional = (name: string | undefined): string[] => (name === undefined ? [] : [name]);

/** Adapter for the theme's own association setting, or undefined when it has none. */
export function settingStoreFor(theme: LoadedTheme, isRoot: boolean): SettingStore | undefined {
  switch (theme.id) {
    case 'material-icon-theme':
      return {
        ...mapStore,
        key: isRoot ? 'material-icon-theme.rootFolders.associations' : 'material-icon-theme.folders.associations',
        precedence: 'user-wins',
        known: true,
        names: (icon) => optional(materialName(icon)),
      };
    case 'vscode-icons':
      // vscode-icons has one icon for all root folders, so a single root needs the managed copy.
      return isRoot
        ? undefined
        : {
            ...rulesStore,
            key: 'vsicons.associations.folders',
            precedence: 'user-wins',
            known: true,
            refreshCommand: 'vscode-icons.regenerateIcons',
            names: (icon) => optional(vsIconsName(icon)),
          };
    case 'symbols':
      return {
        ...mapStore,
        key: isRoot ? 'symbols.rootFolders.associations' : 'symbols.folders.associations',
        precedence: 'workspace-replaces-user',
        known: true,
        names: (icon) => [icon.id],
      };
    default:
      return discoveredStore(theme, isRoot);
  }
}

function discoveredStore(theme: LoadedTheme, isRoot: boolean): SettingStore | undefined {
  const setting = discoverFolderSetting(theme.extension.packageJSON?.contributes?.configuration, isRoot);
  if (!setting) {
    return undefined;
  }
  const common = { key: setting.key, precedence: 'workspace-wins', known: false } as const;
  if (setting.shape === 'rules') {
    return { ...common, ...rulesStore, names: (icon) => optional(vsIconsName(icon)) };
  }
  return {
    ...common,
    ...mapStore,
    names: (icon, current) => {
      // Themes expect either the full id ("folder-docs") or the short name ("docs").
      const names = [...new Set([icon.id, materialName(icon) || icon.id])];
      const existing = Object.values((current ?? {}) as NameMap);
      const usesShortNames = existing.length > 0 && existing.every((name) => !theme.document.iconDefinitions[name]);
      return usesShortNames ? names.reverse() : names;
    },
  };
}

function managedStore(themeId: string, isRoot: boolean): RuleStore {
  const own = (value: unknown): NameMap => (value as Record<string, NameMap> | undefined)?.[themeId] ?? {};
  const withOwn = (value: unknown, rules: NameMap): unknown => {
    const { [themeId]: _previous, ...others } = (value ?? {}) as Record<string, NameMap>;
    return Object.keys(rules).length > 0 ? { ...others, [themeId]: rules } : others;
  };
  return {
    key: `folderIconPicker.${isRoot ? MANAGED_ROOTS : MANAGED_FOLDERS}`,
    precedence: 'workspace-wins',
    names: (icon) => [icon.id],
    get: (value, folder) => getFromMap(own(value), folder),
    set: (value, folder, name) => withOwn(value, setInMap(own(value), folder, name)),
    remove: (value, folder) => withOwn(value, removeFromMap(own(value), folder)),
    list: (value) => listMap(own(value)),
  };
}

function storeFor(context: Pick<ApplyContext, 'managed' | 'theme' | 'target'>): RuleStore | undefined {
  return context.managed
    ? managedStore(context.theme.id, context.target.isRoot)
    : settingStoreFor(context.theme, context.target.isRoot);
}

export function hasWorkspace(): boolean {
  return (vscode.workspace.workspaceFolders?.length ?? 0) > 0;
}

/** Whether the theme can assign this icon to a folder. */
export function canApply(context: ApplyContext, icon: FolderIcon): boolean {
  const store = storeFor(context);
  // Guessed settings may still end up in the managed copy, which accepts every icon.
  return !store || ('known' in store && !store.known) || store.names(icon, undefined).length > 0;
}

export function hasCustomRule(context: ApplyContext): boolean {
  const store = storeFor(context);
  return store !== undefined && scopesWithRule(store, context.target.name).length > 0;
}

/** Icon that the theme gives to this exact name, if any. The managed copy keeps its rules in our own settings. */
export function currentIcon({ theme, managed, target }: ApplyContext): string | undefined {
  const store = managedStore(theme.id, target.isRoot);
  const custom = managed
    ? (store.get(readSetting(store.key, 'workspace'), target.name) ?? store.get(readSetting(store.key, 'user'), target.name))
    : undefined;
  return custom ?? assignedIcon(theme.document, target.name, target.isRoot);
}

export type ApplyResult = 'theme-setting' | 'managed-copy' | 'cancelled';

/** Applies an icon and reports where the rule was saved. */
export async function applyIcon(
  context: ApplyContext,
  icon: FolderIcon,
  requested: Scope,
  sourceThemeId = context.theme.id,
): Promise<ApplyResult> {
  const scope: Scope = hasWorkspace() ? requested : 'user';
  const isForeign = sourceThemeId !== context.theme.id;
  // A theme's own setting only knows its own icons.
  if (!context.managed && !isForeign) {
    const store = settingStoreFor(context.theme, context.target.isRoot);
    if (store) {
      const outcome = await applyWithSetting(context, store, icon, scope);
      if (outcome !== 'ignored-by-theme') {
        return outcome === 'done' ? 'theme-setting' : 'cancelled';
      }
    }
  }
  return (await applyWithManagedCopy(context, isForeign ? foreignReference(sourceThemeId, icon.id) : icon.id, icon, scope)) ? 'managed-copy' : 'cancelled';
}

async function applyWithSetting(
  { theme, target }: ApplyContext,
  store: SettingStore,
  icon: FolderIcon,
  scope: Scope,
): Promise<'done' | 'cancelled' | 'ignored-by-theme'> {
  const scopes = await resolveScopes(store, target.name, scope);
  if (!scopes) {
    return 'cancelled';
  }
  const before = scopes.map((s) => ({ scope: s, value: readSetting(store.key, s) }));
  const isApplied = (document: ThemeDocument): boolean =>
    assignedIcon(document, target.name, target.isRoot) === icon.id;

  for (const name of store.names(icon, readSetting(store.key, scope))) {
    for (const { scope: s, value } of before) {
      await writeSetting(store.key, s, store.set(startingValue(store, s, value), target.name, name, icon));
    }
    if (await themeReacts(theme, store, isApplied)) {
      return 'done';
    }
  }

  if (store.known) {
    void offerReload();
    return 'done';
  }
  // The theme declares the setting but does nothing with it: leave the settings as they were.
  for (const { scope: s, value } of before) {
    await writeSetting(store.key, s, value);
  }
  return 'ignored-by-theme';
}

async function applyWithManagedCopy(
  context: ApplyContext,
  reference: string,
  icon: FolderIcon,
  scope: Scope,
): Promise<boolean> {
  const { theme, target, extensionPath } = context;
  const store = managedStore(theme.id, target.isRoot);
  const scopes = await resolveScopes(store, target.name, scope);
  if (!scopes) {
    return false;
  }
  for (const s of scopes) {
    await writeSetting(store.key, s, store.set(readSetting(store.key, s), target.name, reference, icon));
  }
  await writeWhereEffective('folderIconPicker.managed.baseTheme', theme.id, scope);
  await syncManagedTheme(extensionPath, true);
  if (!context.managed) {
    await writeWhereEffective('workbench.iconTheme', MANAGED_THEME_ID, scope);
  }
  return true;
}

/** Removes the custom rule of a folder. Returns false when there was none or the user cancelled. */
export async function restoreDefaultIcon(context: ApplyContext): Promise<boolean> {
  const { target } = context;
  const store = storeFor(context);
  let scopes = store ? scopesWithRule(store, target.name) : [];
  if (!store || scopes.length === 0) {
    return false;
  }
  if (scopes.length > 1) {
    const both = vscode.l10n.t('Remove Both');
    const workspaceOnly = vscode.l10n.t('Workspace Only');
    const answer = await vscode.window.showInformationMessage(
      vscode.l10n.t('"{0}" has an icon in both your workspace and user settings.', target.name),
      { modal: true },
      both,
      workspaceOnly,
    );
    if (!answer) {
      return false;
    }
    scopes = answer === both ? scopes : ['workspace'];
  }

  await removeRules(context, scopes.map((scope) => ({ ...target, scope })));
  return true;
}

export interface SavedRule extends FolderTarget {
  scope: Scope;
  icon: string;
}

/** Every folder rule that applies to the active theme, whoever created it. */
export function savedRules(context: Omit<ApplyContext, 'target'>): SavedRule[] {
  const rules: SavedRule[] = [];
  for (const isRoot of [false, true]) {
    const store = storeFor({ ...context, target: { name: '', isRoot } });
    for (const scope of ['workspace', 'user'] as const) {
      for (const [name, icon] of store?.list(readSetting(store.key, scope)) ?? []) {
        rules.push({ name, icon, isRoot, scope });
      }
    }
  }
  return rules.sort((a, b) => a.name.localeCompare(b.name));
}

export async function removeRules(
  context: Omit<ApplyContext, 'target'>,
  rules: readonly Omit<SavedRule, 'icon'>[],
): Promise<void> {
  const { theme, managed, extensionPath } = context;
  const before = JSON.stringify(await readThemeDocument(theme));
  let refresh: SettingStore | undefined;
  for (const isRoot of [false, true]) {
    const store = storeFor({ ...context, target: { name: '', isRoot } });
    for (const scope of ['workspace', 'user'] as const) {
      const names = rules.filter((rule) => rule.isRoot === isRoot && rule.scope === scope).map((rule) => rule.name);
      if (!store || names.length === 0) {
        continue;
      }
      let value = names.reduce((current, name) => store.remove(current, name), readSetting(store.key, scope));
      const isEmpty = Object.keys(value as object).length === 0;
      const onlyRepeatsUser =
        scope === 'workspace' &&
        store.precedence === 'workspace-replaces-user' &&
        isDeepStrictEqual(value, readSetting(store.key, 'user'));
      if (isEmpty || onlyRepeatsUser) {
        value = undefined;
      }
      await writeSetting(store.key, scope, value);
      if (!managed) {
        refresh = store as SettingStore;
      }
    }
  }

  if (refresh) {
    await themeReacts(theme, refresh, (document) => JSON.stringify(document) !== before);
  } else if (managed) {
    if (hasManagedRules(theme.id)) {
      await syncManagedTheme(extensionPath);
    } else {
      await leaveManagedCopy(theme.id);
    }
  }
}

function hasManagedRules(themeId: string): boolean {
  return [MANAGED_FOLDERS, MANAGED_ROOTS].some((key) =>
    (['workspace', 'user'] as const).some((scope) => {
      const value = readSetting(`folderIconPicker.${key}`, scope) as Record<string, NameMap> | undefined;
      return Object.keys(value?.[themeId] ?? {}).length > 0;
    }),
  );
}

/** Goes back to the original theme once no folder needs the copy. */
async function leaveManagedCopy(baseId: string): Promise<void> {
  if (readSetting('workbench.iconTheme', 'user') === MANAGED_THEME_ID) {
    await writeSetting('workbench.iconTheme', 'user', baseId);
  }
  if (readSetting('workbench.iconTheme', 'workspace') === MANAGED_THEME_ID) {
    const inherited = readSetting('workbench.iconTheme', 'user');
    await writeSetting('workbench.iconTheme', 'workspace', inherited === baseId ? undefined : baseId);
  }
  for (const scope of ['workspace', 'user'] as const) {
    if (readSetting('folderIconPicker.managed.baseTheme', scope) !== undefined) {
      await writeSetting('folderIconPicker.managed.baseTheme', scope, undefined);
    }
  }
}

function scopesWithRule(store: RuleStore, folder: string): Scope[] {
  return (['workspace', 'user'] as const).filter(
    (scope) => store.get(readSetting(store.key, scope), folder) !== undefined,
  );
}

/**
 * Scopes to write so that the change is visible. When the other scope would hide it, asks
 * whether to update both. Returns undefined when the user cancels.
 */
async function resolveScopes(store: RuleStore, folder: string, scope: Scope): Promise<Scope[] | undefined> {
  const other: Scope = scope === 'workspace' ? 'user' : 'workspace';
  const otherValue = readSetting(store.key, other);
  const otherHasRule = store.get(otherValue, folder) !== undefined;
  const hidden =
    store.precedence === 'user-wins'
      ? other === 'user' && otherHasRule
      : other === 'workspace' &&
        (store.precedence === 'workspace-replaces-user' ? otherValue !== undefined : otherHasRule);
  if (!hidden) {
    return [scope];
  }
  const updateBoth = vscode.l10n.t('Update Both');
  const answer = await vscode.window.showWarningMessage(
    other === 'user'
      ? vscode.l10n.t('Your user settings would hide this change for "{0}".', folder)
      : vscode.l10n.t('This workspace\'s settings would hide this change for "{0}".', folder),
    { modal: true, detail: vscode.l10n.t('Save the icon in both places so that it shows here?') },
    updateBoth,
  );
  return answer === updateBoth ? [scope, other] : undefined;
}

/** Keeps the user's rules visible in themes where any workspace value replaces all of them. */
function startingValue(store: RuleStore, scope: Scope, value: unknown): unknown {
  return value === undefined && scope === 'workspace' && store.precedence === 'workspace-replaces-user'
    ? readSetting(store.key, 'user')
    : value;
}

async function themeReacts(
  theme: LoadedTheme,
  store: SettingStore,
  done: (document: ThemeDocument) => boolean,
): Promise<boolean> {
  if (await waitForDocument(theme, done, 4000)) {
    return true;
  }
  if (!store.refreshCommand) {
    return false;
  }
  try {
    await vscode.commands.executeCommand(store.refreshCommand);
  } catch {
    return false;
  }
  return waitForDocument(theme, done, 2000);
}

async function waitForDocument(
  theme: LoadedTheme,
  done: (document: ThemeDocument) => boolean,
  timeout: number,
): Promise<boolean> {
  const deadline = Date.now() + timeout;
  do {
    try {
      if (done(await readThemeDocument(theme))) {
        return true;
      }
    } catch {
      // The theme may be rewriting the file right now; try again until the deadline.
    }
    await delay(200);
  } while (Date.now() < deadline);
  return false;
}

async function offerReload(): Promise<void> {
  const reload = vscode.l10n.t('Reload Window');
  const answer = await vscode.window.showInformationMessage(
    vscode.l10n.t('The icon was saved, but the theme has not refreshed yet. Reload the window to see it.'),
    reload,
  );
  if (answer === reload) {
    await vscode.commands.executeCommand('workbench.action.reloadWindow');
  }
}

function readSetting(key: string, scope: Scope): unknown {
  const inspected = vscode.workspace.getConfiguration().inspect(key);
  const value = scope === 'workspace' ? inspected?.workspaceValue : inspected?.globalValue;
  // VS Code returns read-only proxies.
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

async function writeSetting(key: string, scope: Scope, value: unknown): Promise<void> {
  const target = scope === 'workspace' ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
  await vscode.workspace.getConfiguration().update(key, value, target);
}

/** Writes to the workspace even for a user-level change if a workspace value would hide it. */
async function writeWhereEffective(key: string, value: unknown, scope: Scope): Promise<void> {
  await writeSetting(key, readSetting(key, 'workspace') !== undefined ? 'workspace' : scope, value);
}
