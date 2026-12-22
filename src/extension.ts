import * as path from 'node:path';
import * as vscode from 'vscode';
import {
  applyIcon,
  canApply,
  currentIcon,
  hasCustomRule,
  hasWorkspace,
  removeRules,
  restoreDefaultIcon,
  savedRules,
  type ApplyContext,
  type FolderTarget,
  type Scope,
} from './iconApplier';
import { syncManagedTheme } from './managedTheme';
import {
  inspectActiveTheme,
  installedIconThemes,
  loadOtherTheme,
  type Inspection,
  type LoadedTheme,
} from './themeInspector';
import { defaultIcon, iconLabel, parseReference } from './themeParser';
import { IconPicker, type PickerTheme, type Reach } from './webview/iconPicker';

const RECENT_LIMIT = 8;

export function activate(context: vscode.ExtensionContext): void {
  const picker = new IconPicker(context.extensionUri);

  const sync = (): void => {
    syncManagedTheme(context.extensionPath).catch((error: unknown) => {
      console.error('[Folder Icon Picker] Could not rebuild the managed theme.', error);
    });
  };

  context.subscriptions.push(
    picker,
    vscode.commands.registerCommand('folderIconPicker.changeIcon', (clicked?: vscode.Uri, selected?: vscode.Uri[]) =>
      reportErrors(() => changeIcon(context, picker, clicked, selected)),
    ),
    vscode.commands.registerCommand('folderIconPicker.manageIcons', () => reportErrors(() => manageIcons(context))),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('folderIconPicker.managed') || event.affectsConfiguration('workbench.iconTheme')) {
        sync();
      }
    }),
    // The base theme moves to a new folder when it updates.
    vscode.extensions.onDidChange(sync),
    // All windows share one copy, so each window brings back its own workspace's icons.
    vscode.window.onDidChangeWindowState((state) => {
      if (state.focused) {
        sync();
      }
    }),
  );
  sync();
}

export function deactivate(): void {
  // Everything is disposed through the extension context.
}

async function changeIcon(
  context: vscode.ExtensionContext,
  picker: IconPicker,
  clicked?: vscode.Uri,
  selected?: vscode.Uri[],
): Promise<void> {
  if (!clicked) {
    void vscode.window.showInformationMessage(vscode.l10n.t('Right-click a folder in the Explorer to change its icon.'));
    return;
  }
  const inspection = await inspectActiveTheme();
  if (inspection.status !== 'ok') {
    await explain(inspection);
    return;
  }

  const { theme, managed } = inspection;
  const folders = await onlyFolders(clicked, selected);
  const first = folders[0] ?? clicked;
  const base = { extensionPath: context.extensionPath, theme, managed };
  const contextFor = (folder: vscode.Uri, reach: Reach): ApplyContext => ({ ...base, target: targetFor(folder, reach) });
  const everywhere = contextFor(first, 'everywhere');
  const here = contextFor(first, 'here');
  // Folders at the top of the drive and workspace roots have no parent to refer to.
  const hasParent = folders.every((folder) => targetFor(folder, 'here').name.includes('/'));
  const hasRuleHere = hasParent && hasCustomRule(here);
  const recentIcons = (themeId: string): string[] => context.globalState.get<string[]>(`recent:${themeId}`, []);
  const toPickerTheme = (loaded: LoadedTheme): PickerTheme => ({
    id: loaded.id,
    label: loaded.label,
    extensionId: loaded.extension.id,
    extensionLabel: extensionLabel(loaded),
    icons: loaded.id === theme.id ? loaded.icons.filter((icon) => canApply(everywhere, icon)) : loaded.icons,
    fonts: loaded.document.fonts ?? [],
    themeDir: path.dirname(loaded.file),
    recent: recentIcons(loaded.id),
  });

  const otherThemes = installedIconThemes().filter((other) => other.id !== theme.id);
  const loadingOthers = otherThemes.map(loadOtherTheme);
  if (theme.icons.length === 0 && !(await Promise.all(loadingOthers)).some(Boolean)) {
    await offerThemes(vscode.l10n.t('"{0}" has no folder icons. Choose a theme that includes them.', theme.label));
    return;
  }

  const currentRule =
    (hasParent ? currentIcon(here) : undefined) ??
    currentIcon(everywhere) ??
    defaultIcon(theme.document, everywhere.target.isRoot);

  picker.show({
    title: folders.length === 1 ? everywhere.target.name : vscode.l10n.t('{0} folders', folders.length),
    active: toPickerTheme(theme),
    others: loadingOthers.map(async (loading) => {
      const loaded = await loading;
      return loaded && toPickerTheme(loaded);
    }),
    resourceRoots: [theme, ...otherThemes].map((candidate) => candidate.extension.extensionUri),
    current: currentRule === undefined ? undefined : parseReference(currentRule, theme.id),
    reach: hasRuleHere ? 'here' : 'everywhere',
    reachLabels: hasParent
      ? {
          everywhere:
            folders.length === 1
              ? vscode.l10n.t('All "{0}" folders', everywhere.target.name)
              : vscode.l10n.t('All folders with these names'),
          here: folders.length === 1 ? vscode.l10n.t('Only {0}', here.target.name) : vscode.l10n.t('Only these folders'),
        }
      : undefined,
    hasCustomRule: folders.some(
      (folder) =>
        hasCustomRule(contextFor(folder, 'everywhere')) || (hasParent && hasCustomRule(contextFor(folder, 'here'))),
    ),
    hasWorkspace: hasWorkspace(),
    scope: defaultScope(),
    onApply: (icon, sourceThemeId, scope, reach) =>
      reportErrors(() =>
        withProgress(async () => {
          let usesCopy = managed;
          for (const folder of folders) {
            const result = await applyIcon({ ...contextFor(folder, reach), managed: usesCopy }, icon, scope, sourceThemeId);
            if (result === 'cancelled') {
              return;
            }
            usesCopy ||= result === 'managed-copy';
          }
          const previous = recentIcons(sourceThemeId).filter((id) => id !== icon.id);
          await context.globalState.update(`recent:${sourceThemeId}`, [icon.id, ...previous].slice(0, RECENT_LIMIT));
        }),
      ),
    onRestore: (reach) =>
      reportErrors(() =>
        withProgress(async () => {
          for (const folder of folders) {
            const other: Reach = reach === 'here' ? 'everywhere' : 'here';
            const chosen = contextFor(folder, reach);
            // The only rule may be the other kind; restoring should not look like it did nothing.
            await restoreDefaultIcon(hasCustomRule(chosen) ? chosen : contextFor(folder, other));
          }
        }),
      ),
  });
}

function extensionLabel({ extension, label }: LoadedTheme): string {
  const name: unknown = extension.packageJSON?.displayName;
  return typeof name === 'string' && name && !name.startsWith('%') ? name : label;
}

/** The Explorer can have files selected along with the clicked folder. */
async function onlyFolders(clicked: vscode.Uri, selected: vscode.Uri[] | undefined): Promise<vscode.Uri[]> {
  if (!selected || selected.length < 2) {
    return [clicked];
  }
  const checks = await Promise.all(
    selected.map(async (uri) => {
      try {
        return ((await vscode.workspace.fs.stat(uri)).type & vscode.FileType.Directory) !== 0;
      } catch {
        return false;
      }
    }),
  );
  const folders = selected.filter((_uri, index) => checks[index]);
  return folders.length > 0 ? folders : [clicked];
}

export function targetFor(folder: vscode.Uri, reach: Reach): FolderTarget {
  const name = path.posix.basename(folder.path);
  const isRoot = (vscode.workspace.workspaceFolders ?? []).some((root) => root.uri.toString() === folder.toString());
  const parent = path.posix.basename(path.posix.dirname(folder.path));
  return { name: reach === 'here' && parent && !isRoot ? `${parent}/${name}` : name, isRoot };
}

/** Lists the saved folder icons and restores the ones that the user selects. */
async function manageIcons(context: vscode.ExtensionContext): Promise<void> {
  const inspection = await inspectActiveTheme();
  if (inspection.status !== 'ok') {
    await explain(inspection);
    return;
  }
  const { theme, managed } = inspection;
  const base = { extensionPath: context.extensionPath, theme, managed };
  const rules = savedRules(base);
  if (rules.length === 0) {
    void vscode.window.showInformationMessage(
      vscode.l10n.t('You have no custom folder icons in "{0}". Right-click a folder to choose one.', theme.label),
    );
    return;
  }
  const picked = await vscode.window.showQuickPick(
    rules.map((rule) => ({
      label: `$(folder) ${rule.name}`,
      description: iconLabel(parseReference(rule.icon, theme.id).iconId) || vscode.l10n.t('default folder'),
      detail: rule.scope === 'workspace' ? vscode.l10n.t('Workspace') : vscode.l10n.t('User'),
      rule,
    })),
    {
      canPickMany: true,
      matchOnDescription: true,
      title: vscode.l10n.t('Custom Folder Icons'),
      placeHolder: vscode.l10n.t('Select the folders that should get their default icon back'),
    },
  );
  if (picked && picked.length > 0) {
    await withProgress(() => removeRules(base, picked.map((item) => item.rule)));
  }
}

function defaultScope(): Scope {
  if (!hasWorkspace()) {
    return 'user';
  }
  return vscode.workspace.getConfiguration('folderIconPicker').get<Scope>('defaultScope') === 'user'
    ? 'user'
    : 'workspace';
}

function explain(problem: Exclude<Inspection, { status: 'ok' }>): Promise<void> {
  return offerThemes(problemMessage(problem));
}

async function offerThemes(message: string): Promise<void> {
  const choose = vscode.l10n.t('Choose Icon Theme');
  const answer = await vscode.window.showWarningMessage(message, choose);
  if (answer === choose) {
    await vscode.commands.executeCommand('workbench.action.selectIconTheme');
  }
}

function problemMessage(problem: Exclude<Inspection, { status: 'ok' }>): string {
  switch (problem.status) {
    case 'no-theme':
      return vscode.l10n.t('There is no file icon theme active, so there are no folder icons to choose from.');
    case 'not-found':
      return vscode.l10n.t('The icon theme "{0}" is not installed or is disabled.', problem.id);
    case 'unreadable':
      return vscode.l10n.t('The icons of "{0}" could not be read: {1}', problem.theme.label, problem.reason);
  }
}

function withProgress(task: () => Promise<void>): Thenable<void> {
  return vscode.window.withProgress(
    { location: vscode.ProgressLocation.Window, title: vscode.l10n.t('Updating folder icon') },
    task,
  );
}

async function reportErrors(task: () => Thenable<void>): Promise<void> {
  try {
    await task();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    void vscode.window.showErrorMessage(vscode.l10n.t('The folder icon could not be changed: {0}', reason));
  }
}
