# Synthwave IDE

A neon, VS Code–style desktop IDE for Python, themed after **Synthwave '84 (blues)**.

![icon](build/icon.png)

## Features

- **Python editor** – syntax highlighting (keywords, f-strings, decorators, builtins, classes…), neon glow, auto-indent, bracket/quote auto-close, autocomplete with snippets (`ifmain`, `def`, `class`, `try`…), find & replace, bracket matching, indent guides, comment toggle, move/duplicate lines.
- **Live syntax checking** – errors are underlined as you type and listed in the Problems panel. Install `pyflakes` (Settings → *Install pyflakes*) for extra warnings such as unused imports and undefined names.
- **Run & compile** – `F5` runs the file, `Shift+Enter` runs the selection, `Ctrl+Shift+B` compiles to `.pyc`, and *Run → Build Standalone .exe* packages your script with PyInstaller. Tracebacks are clickable.
- **Integrated terminal** – PowerShell, Command Prompt or Git Bash, multiple terminals, history, Tab path completion, program input (`input()` works), Ctrl+C to stop.
- **AI Agents sidebar** – Chat, Bug Fixer, Explainer, Test Writer, Refactorer and Doc Writer. Each reply's code blocks can be copied, inserted, applied to the file, or run. A failed run offers **Fix this error with AI**.
- **Free AI providers** – Google Gemini, Groq, OpenRouter (free models), Mistral, Cerebras, GitHub Models, Hugging Face, or local Ollama (no key). Paste a key and go; keys are encrypted with Windows DPAPI via Electron `safeStorage`.
- **Git & GitHub** – stage/unstage/discard, commit, diff view, push/pull/sync, branches, merge, stash; clone your GitHub repos from a list; publish a folder to a new GitHub repo in one step.
- Explorer with git decorations, project-wide search, command palette (`Ctrl+Shift+P`), quick open (`Ctrl+P`), resizable panels, frameless window.

## Getting the .exe

### Option A – let GitHub build it (no tools needed)
1. Create a new GitHub repository and upload this folder (or `git push` it).
2. Open the **Actions** tab → **Build Windows .exe** → **Run workflow**.
3. When it finishes (~5 min), download the **SynthwaveIDE-windows** artifact. It contains:
   - `SynthwaveIDE-Setup-1.0.0.exe` – installer with Start-menu & desktop shortcuts
   - `SynthwaveIDE-Portable-1.0.0.exe` – single file, no install

Pushing a tag like `v1.0.0` also attaches both `.exe` files to a GitHub Release.

### Option B – build on your PC
1. Install [Node.js LTS](https://nodejs.org).
2. Double-click **`build-windows.bat`**. The `.exe` files appear in `dist\`.

To run without building: `npm install` then `npm start`.

> Windows SmartScreen may warn about an unsigned app the first time — click **More info → Run anyway**.

## Requirements at runtime
- **Python 3** on PATH (python.org installer → tick *Add python.exe to PATH*), or set the interpreter path in Settings.
- **Git for Windows** for source-control features.
- For GitHub: a personal access token (classic) with `repo` scope – Settings → GitHub.

## Free AI keys
| Provider | Where to get a key |
|---|---|
| Google Gemini | https://aistudio.google.com/apikey |
| Groq | https://console.groq.com/keys |
| OpenRouter | https://openrouter.ai/keys (use models ending in `:free`) |
| Mistral | https://console.mistral.ai/api-keys |
| Cerebras | https://cloud.cerebras.ai |
| GitHub Models | Fine-grained token with *Models: read* |
| Hugging Face | https://huggingface.co/settings/tokens |
| Ollama | Local – install from https://ollama.com, no key |

Click ⟳ beside the model picker to load the models your key can use. Free tiers have rate limits; switch provider if you hit one.

## Project layout
```
main.js        Electron main process (files, processes, git, GitHub API, AI streaming, key storage)
preload.js     Secure bridge exposed to the UI as window.api
src/           UI: editor, lexer, terminal, git view, AI panel, theme
build/icon.png App icon
```
