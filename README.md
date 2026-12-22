# Folder Icon Picker

Give any folder its own icon in two clicks. Right-click it, pick an icon from a visual grid, done. You can use the icons of **every icon theme you have installed**, without changing the theme you work with.

![The icon picker open for a folder, with a tab for each installed icon theme](images/picker.png)

[Manual en español](#manual-en-español)

## Quick start

1. Right-click a folder in the Explorer and select **Change Folder Icon...**
2. Search or browse, then click an icon.

That's it. To undo it, open the picker again and select **Restore Default Icon**.

## Features

- **All your icon themes in one place.** One tab per installed icon extension. Mix them freely.
- **Real previews.** You see each theme's own icons, open and closed.
- **Search that understands folder names.** `tests` also finds the `test` icon.
- **One folder or all of them.** Change every `api` folder, or only `src/api`.
- **Several at once.** Select multiple folders and change them together.
- **Project or personal.** Save in the workspace to share with your team, or in your user settings.
- **English and Spanish.**

## Manual

### Options in the picker

| Option | What it does |
| --- | --- |
| Tabs | Show the icons of each installed icon extension. The active theme comes first. |
| Variant | Appears when an extension includes several themes. |
| Apply to | Every folder with that name, or only the one inside that parent folder. |
| Save in | **Workspace**: only this project, in `.vscode/settings.json`. **User**: all your projects. |
| Restore Default Icon | Removes your icon from that folder. |

**Keyboard:** type to search, move with the arrow keys, press `Enter` to apply and `Escape` to close.

### Review or remove your icons

Open the Command Palette (`Ctrl+Shift+P`, or `Cmd+Shift+P` on Mac) and run **Folder Icon Picker: Manage Folder Icons...** Select the folders that should get their default icon back.

### Setting

| Setting | Default | Purpose |
| --- | --- | --- |
| `folderIconPicker.defaultScope` | `workspace` | Option preselected in **Save in**: `workspace` or `user` |

### How it works with your theme

Material Icon Theme, vscode-icons and Symbols have their own setting for folder icons, and the extension uses it.

For other themes, and for icons that come from a theme you are not using, it activates a copy of your theme that includes your icons. That is why the theme selector may show **Folder Icon Picker (copy of your theme)**. It looks the same, the original is never modified, and restoring your last icon switches you back.

### Good to know

- VS Code matches folders by name, not by full path. **Only `parent/folder`** also applies to another folder with the same name and the same parent name.
- If you uninstall an icon extension, folders that use its icons go back to their default icon.
- If you share workspace settings, your team needs this extension to see icons that use the copy.

---

## Manual en español

Dale a cualquier carpeta su propio icono en dos clics, con los iconos de **todos los temas que tengas instalados** y sin cambiar el tema que usas.

### Uso rápido

1. Haz clic derecho en una carpeta del Explorador y elige **Cambiar icono de la carpeta...**
2. Busca o explora, y haz clic en un icono.

Para deshacerlo, abre el selector otra vez y pulsa **Restaurar icono por defecto**.

### Opciones del selector

| Opción | Qué hace |
| --- | --- |
| Pestañas | Muestran los iconos de cada extensión instalada. Primero, el tema activo. |
| Variante | Aparece cuando una extensión incluye varios temas. |
| Aplicar a | Todas las carpetas con ese nombre, o solo la que está dentro de esa carpeta padre. |
| Guardar en | **Workspace**: solo este proyecto. **Usuario**: todos tus proyectos. |
| Restaurar icono por defecto | Quita tu icono de esa carpeta. |

También puedes seleccionar varias carpetas y cambiarlas a la vez.

**Revisar o quitar iconos:** abre la paleta de comandos (`Ctrl+Shift+P`) y ejecuta **Folder Icon Picker: Administrar iconos de carpetas...**

**Copia del tema:** si tu tema no permite cambiar carpetas, o si eliges un icono de otro tema, la extensión activa una copia del tuyo que se ve igual. El original no se modifica, y al restaurar el último icono vuelves a él.
