/** In-memory stand-in for the parts of the VS Code API that the extension uses. */
import { EventEmitter } from 'node:events';
import { pathToFileURL } from 'node:url';

type Settings = Record<string, unknown>;

export const state = {
  user: {} as Settings,
  workspace: {} as Settings,
  extensions: [] as unknown[],
  folders: undefined as { uri: unknown }[] | undefined,
  /** Button chosen in the next dialogs: index in the list, or undefined to dismiss. */
  answers: [] as (number | undefined)[],
  dialogs: [] as string[],
  commands: [] as string[],
  onCommand: undefined as ((command: string) => void) | undefined,
};
export const changes = new EventEmitter();

export function reset(): void {
  Object.assign(state, {
    user: {}, workspace: {}, extensions: [], folders: [{}], answers: [], dialogs: [], commands: [], onCommand: undefined,
  });
  changes.removeAllListeners();
}

const clone = (value: unknown): unknown => (value === undefined ? undefined : structuredClone(value));

export const ConfigurationTarget = { Global: 1, Workspace: 2 };
export const workspace = {
  get workspaceFolders() {
    return state.folders;
  },
  getConfiguration(section?: string) {
    const full = (key: string): string => (section ? `${section}.${key}` : key);
    return {
      get: (key: string) => clone(state.workspace[full(key)] ?? state.user[full(key)]),
      inspect: (key: string) => ({
        globalValue: clone(state.user[full(key)]),
        workspaceValue: clone(state.workspace[full(key)]),
      }),
      update: async (key: string, value: unknown, target: number) => {
        const settings = target === ConfigurationTarget.Workspace ? state.workspace : state.user;
        if (value === undefined) {
          delete settings[full(key)];
        } else {
          settings[full(key)] = clone(value);
        }
        changes.emit('change', full(key));
      },
    };
  },
};

export const extensions = {
  get all() {
    return state.extensions;
  },
};

async function dialog(message: string, ...rest: unknown[]): Promise<unknown> {
  state.dialogs.push(message);
  const items = rest.filter((item) => typeof item === 'string');
  const answer = state.answers.shift();
  return answer === undefined ? undefined : items[answer];
}
export const window = { showInformationMessage: dialog, showWarningMessage: dialog, showErrorMessage: dialog };
export const commands = {
  executeCommand: async (command: string) => {
    state.commands.push(command);
    state.onCommand?.(command);
  },
};
export const env = { language: 'en' };
export const l10n = {
  t: (message: string, ...values: unknown[]) =>
    message.replace(/\{(\d+)\}/g, (_match, index: string) => String(values[Number(index)])),
};
export const Uri = {
  file: (file: string) => ({ fsPath: file, toString: () => pathToFileURL(file).toString() }),
  joinPath: (base: { fsPath: string }, ...parts: string[]) => Uri.file([base.fsPath, ...parts].join('/')),
};
