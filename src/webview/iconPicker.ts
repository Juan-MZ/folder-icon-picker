import { randomBytes } from 'node:crypto';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { Scope } from '../iconApplier';
import type { FolderIcon, FontDefinition, Glyph } from '../themeParser';

/** Whether a rule applies to every folder with the name or only inside the same parent. */
export type Reach = 'everywhere' | 'here';

export interface PickerTheme {
  id: string;
  label: string;
  /** Themes of the same extension share a tab. */
  extensionId: string;
  extensionLabel: string;
  icons: FolderIcon[];
  fonts: FontDefinition[];
  themeDir: string;
  /** Ids of the last icons picked in this theme, most recent first. */
  recent: readonly string[];
}

export interface PickerOptions {
  title: string;
  reach: Reach;
  /** Example of what each reach covers. Undefined when "here" is not possible. */
  reachLabels: Record<Reach, string> | undefined;
  active: PickerTheme;
  /** The rest of the installed themes. They appear in the picker as they finish loading. */
  others: Promise<PickerTheme | undefined>[];
  resourceRoots: vscode.Uri[];
  current: { themeId: string; iconId: string } | undefined;
  hasCustomRule: boolean;
  hasWorkspace: boolean;
  scope: Scope;
  onApply(icon: FolderIcon, themeId: string, scope: Scope, reach: Reach): Promise<void>;
  onRestore(reach: Reach): Promise<void>;
}

type Message =
  | { type: 'apply'; themeId: string; id: string; scope: Scope; reach: Reach }
  | { type: 'restore'; reach: Reach }
  | { type: 'ready' }
  | { type: 'close' };

/** Glyph as the page draws it: file paths are already webview URIs. */
type WebGlyph =
  | { kind: 'image' | 'mask'; src: string }
  | { kind: 'font'; character: string; color?: string; family?: string };

/** Shows one icon picker at a time. */
export class IconPicker implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;

  constructor(private readonly extensionUri: vscode.Uri) {}

  show(options: PickerOptions): void {
    this.dispose();
    const mediaUri = vscode.Uri.joinPath(this.extensionUri, 'media');
    const panel = vscode.window.createWebviewPanel(
      'folderIconPicker',
      vscode.l10n.t('Icon for {0}', options.title),
      vscode.ViewColumn.Active,
      { enableScripts: true, localResourceRoots: [mediaUri, ...options.resourceRoots, ...iconFolders(options.active)] },
    );
    this.panel = panel;
    const themes = new Map([[options.active.id, options.active]]);
    panel.onDidDispose(() => {
      if (this.panel === panel) {
        this.panel = undefined;
      }
    });
    panel.webview.onDidReceiveMessage((message: Message) => {
      if (message.type === 'ready') {
        for (const loading of options.others) {
          void loading.then((theme) => {
            if (theme && this.panel === panel) {
              themes.set(theme.id, theme);
              void panel.webview.postMessage({ type: 'theme', theme: toWebTheme(panel.webview, theme) });
            }
          });
        }
        return;
      }
      panel.dispose();
      if (message.type === 'close') {
        return;
      }
      const reach: Reach = message.reach === 'here' && options.reachLabels ? 'here' : 'everywhere';
      if (message.type === 'apply') {
        const icon = themes.get(message.themeId)?.icons.find((candidate) => candidate.id === message.id);
        if (icon) {
          void options.onApply(icon, message.themeId, message.scope === 'user' ? 'user' : 'workspace', reach);
        }
      } else {
        void options.onRestore(reach);
      }
    });
    panel.webview.html = renderPicker(panel.webview, mediaUri, options);
  }

  dispose(): void {
    this.panel?.dispose();
  }
}

/** Themes can point to files outside their own folder, such as the user's custom icons. */
function iconFolders(theme: PickerTheme): vscode.Uri[] {
  const folders = new Set<string>();
  for (const { closed, open, lightClosed } of theme.icons) {
    for (const glyph of [closed, open, lightClosed]) {
      if (glyph && glyph.kind !== 'font') {
        folders.add(path.dirname(glyph.file));
      }
    }
  }
  for (const font of theme.fonts) {
    for (const source of font.src) {
      folders.add(path.dirname(path.resolve(theme.themeDir, source.path)));
    }
  }
  return [...folders].map((folder) => vscode.Uri.file(folder));
}

function toWebTheme(webview: vscode.Webview, theme: PickerTheme) {
  const toUri = (file: string): string => webview.asWebviewUri(vscode.Uri.file(file)).toString();
  const family = (fontId: string): string => `${theme.id} ${fontId}`;
  const toWeb = (glyph: Glyph | undefined): WebGlyph | undefined => {
    if (!glyph) {
      return undefined;
    }
    if (glyph.kind !== 'font') {
      return { kind: glyph.kind, src: toUri(glyph.file) };
    }
    const fontId = glyph.fontId ?? theme.fonts[0]?.id;
    return {
      kind: 'font',
      character: glyph.character,
      ...(glyph.color ? { color: glyph.color } : {}),
      ...(fontId ? { family: family(fontId) } : {}),
    };
  };
  return {
    id: theme.id,
    label: theme.label,
    extensionId: theme.extensionId,
    extensionLabel: theme.extensionLabel,
    recent: theme.recent,
    fonts: theme.icons.some((icon) => icon.closed.kind === 'font')
      ? theme.fonts.map((font) => ({
          family: family(font.id),
          source: font.src
            .map((file) => `url(${JSON.stringify(toUri(path.resolve(theme.themeDir, file.path)))}) format(${JSON.stringify(file.format)})`)
            .join(', '),
        }))
      : [],
    icons: theme.icons.map((icon) => ({
      id: icon.id,
      label: icon.label,
      usedBy: icon.usedBy,
      closed: toWeb(icon.closed),
      open: toWeb(icon.open),
      light: toWeb(icon.lightClosed),
    })),
  };
}

export function renderPicker(webview: vscode.Webview, mediaUri: vscode.Uri, options: PickerOptions): string {
  const t = vscode.l10n.t;
  const nonce = randomBytes(16).toString('base64');
  const data = {
    current: options.current,
    active: toWebTheme(webview, options.active),
    strings: {
      count: t('{0} icons', '{0}'),
      matches: t('{0} of {1} icons', '{0}', '{1}'),
      current: t('current icon'),
      recent: t('Recent'),
      all: t('All icons'),
    },
  };

  const csp = [
    `default-src 'none'`,
    `img-src ${webview.cspSource}`,
    `font-src ${webview.cspSource}`,
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `script-src 'nonce-${nonce}'`,
  ].join('; ');
  const css = webview.asWebviewUri(vscode.Uri.joinPath(mediaUri, 'picker.css')).toString();
  const js = webview.asWebviewUri(vscode.Uri.joinPath(mediaUri, 'picker.js')).toString();
  const radio = (group: string, value: string, checked: boolean, label: string, hint: string, disabled = false): string =>
    `<label title="${escapeHtml(hint)}"><input type="radio" name="${group}" value="${value}"${checked ? ' checked' : ''}${
      disabled ? ' disabled' : ''
    }><span>${escapeHtml(label)}</span></label>`;
  const reach = options.reachLabels
    ? `<fieldset>
        <legend>${escapeHtml(t('Apply to'))}</legend>
        ${radio('reach', 'everywhere', options.reach === 'everywhere', options.reachLabels.everywhere, t('Every folder with this name'))}
        ${radio('reach', 'here', options.reach === 'here', options.reachLabels.here, t('Only when it is inside this parent folder'))}
      </fieldset>`
    : '';

  return `<!DOCTYPE html>
<html lang="${escapeHtml(vscode.env.language)}">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${escapeHtml(csp)}">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="stylesheet" href="${escapeHtml(css)}">
  <title>${escapeHtml(options.title)}</title>
</head>
<body>
  <header>
    <div class="heading">
      <h1><span id="preview" class="glyph" aria-hidden="true"></span><span>${escapeHtml(options.title)}</span></h1>
    </div>
    <div class="controls">
      <input id="search" type="search" autocomplete="off" spellcheck="false"
        placeholder="${escapeHtml(t('Search icons'))}" aria-label="${escapeHtml(t('Search icons'))}">
      ${reach}
      <fieldset>
        <legend>${escapeHtml(t('Save in'))}</legend>
        ${radio('scope', 'workspace', options.scope === 'workspace', t('Workspace'), t('Only this project (.vscode/settings.json)'), !options.hasWorkspace)}
        ${radio('scope', 'user', options.scope === 'user', t('User'), t('All your projects (user settings)'))}
      </fieldset>
      <button id="restore" type="button"${options.hasCustomRule ? '' : ' disabled'}>${escapeHtml(t('Restore Default Icon'))}</button>
    </div>
    <div id="tabs" role="tablist" aria-label="${escapeHtml(t('Icon themes'))}" hidden></div>
    <div class="summary">
      <p id="count" role="status"></p>
      <label id="variant" hidden>${escapeHtml(t('Variant'))} <select></select></label>
    </div>
  </header>
  <main id="grid" role="listbox" aria-label="${escapeHtml(t('Folder icons'))}"></main>
  <p id="empty" hidden>${escapeHtml(t('No icon matches your search. Try a folder name such as "test" or "docs".'))}</p>
  <script id="data" type="application/json" nonce="${nonce}">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>
  <script nonce="${nonce}" src="${escapeHtml(js)}"></script>
</body>
</html>`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}
