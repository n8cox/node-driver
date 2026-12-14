# Node Driver

**An AI ensemble output manager.** Ask several AI models one question, get one agreed sentence, and keep every answer, credited to the model that gave it.

It works as an outline that you and the models share. **[Try the browser demo →](https://n8cox.github.io/node-driver-demo/)**

You write nested bullets. Put the cursor on one and press **⌘Enter**. Every model you have installed answers it. One of them drafts a single plain sentence from all the answers, and the others approve it or offer better wording. What lands under your bullet is that one sentence, with each model's own answer folded underneath it. Every line says who wrote it, so you can filter the outline by model and see who said what.

It is built for **Machine Intelligence Ensembles**: a team of models and people treated as one working group, with the disagreements kept in view.

## Quick start (browser, sample data)

```bash
git clone https://github.com/n8cox/node-driver.git
cd node-driver
npm i
npm run dev
```

Open the URL Vite prints (default `http://localhost:5173`). A sample outline and a sample ensemble load at once, with no API keys, no accounts and no network calls. The browser build is a demo, so your edits are not saved.

## The desktop app (macOS)

```bash
npm i
npm run dist:mac
```

The app lands in `release/mac-arm64/Node Driver.app` (Apple Silicon) or `release/mac/Node Driver.app` (Intel). Drag it into Applications. The build is unsigned, so the first time you open it, right-click it and choose **Open**, then **Open** again.

On the desktop the outline is **yours and it lasts**:
- It is saved on your Mac (`~/Library/Application Support/node-driver/outline.json`) and survives restarts.
- If a script or another window writes to the outline, the app picks up the change live.

The ensemble is **whoever is installed on this Mac**, found at launch:

| Member | Found when | Notes |
|---|---|---|
| Local models | [Ollama](https://ollama.com) is running | Every pulled model is a member. Two names for the same weights count once. |
| Claude | the `claude` CLI is installed and logged in | Runs on your login, isolated from your own Claude Code settings and hooks. |
| Grok | the Cursor `agent` CLI is installed and logged in | Pinned to a Grok model, so the name is a fact about who answered. |
| Image | a local image server is running | **⌘I** draws a node. |

Nothing here spends money per call, because every member is a local model or a subscription you already have. The header counts calls against a session cap, which guards against a runaway loop. If a member can't answer (an expired login, say), the others still do, and both the answer and the banner say who couldn't and why.

## Keys

| Key | Does |
|---|---|
| **Return** | New line below |
| **Tab** / **⇧Tab** | Indent / outdent |
| **Backspace** on an empty line | Delete it and go to the end of the line above |
| **↑** / **↓** | Move between lines (row by row inside a wrapped line) |
| **⌥⇧↑** / **⌥⇧↓** | Move the line up or down |
| **⌘C** / **⌘X** / **⌘V** with no text selected | Copy, cut or paste the whole line with everything under it |
| **⌘Z** / **⇧⌘Z** | Undo / redo; each pause in typing is its own step |
| **⌘Enter** | Ask the ensemble: one sentence, with the answers folded underneath |
| **⇧⌘Enter** | Ask each member separately, side by side |
| **⌥⌘Enter** | Treat the line as work: a member changes the chosen repository, and a fixed test command checks the change |
| **⌘I** | Draw the line with the image member |
| Click a bullet | Advance its status: ○ ◔ ◑ ◕ ● ✓ |
| Double-click a bullet | Zoom in to that line; **Esc** zooms out |
| Click an answer's author | Show what each member said |

The left rail lists the ensemble members. Click a member's dot to hide or show its lines.

## Settings

Put these in `.env.local` (git-ignored) before building, or set them in the environment when launching the app.

| Variable | Default | Use |
|---|---|---|
| `VITE_ENSEMBLE_NAME` | `Ensemble` | What the ensemble calls itself when it answers |
| `VITE_NOTES_AUTHORS` | none | Extra author names shown as dimmed notes, comma-separated |
| `VITE_MODEL_NAME` | every installed Ollama model | Limit the local members, e.g. `llama3.2:3b` |
| `NODE_DRIVER_MODEL_URL` | `http://127.0.0.1:11434` | Where Ollama is |
| `NODE_DRIVER_CLAUDE_MODEL` / `NODE_DRIVER_GROK_MODEL` | CLI default / a pinned Grok | Which model each CLI member runs |
| `NODE_DRIVER_USER_DATA` | the app's normal profile | Run on a separate outline, e.g. for a demo or testing |
| `NODE_DRIVER_DEVTOOLS` | off | Open the inspector in `npm run app` |

## Development

| Command | Does |
|---|---|
| `npm run dev` | Browser build with sample data |
| `npm run app` | Desktop app with hot reload |
| `npm run app:preview` | Production build in the desktop shell |
| `npm run dist:mac` | Package `Node Driver.app` |
| `npm test` | Test suite (vitest) |
| `npm run mutants` | Break the code on purpose and check that the tests notice |
| `npm run ensemble:build` | Two members build an app together, turn by turn, into the outline (`--fake` uses stub members) |
| `npm run outline:export` | Export a section of the outline as indented text with authors |

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the adapter contract and the design rules.

## License

MIT. See [LICENSE](./LICENSE).
