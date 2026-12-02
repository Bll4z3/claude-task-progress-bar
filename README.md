# Task Progress Bar for Claude Code

A slim, live progress bar that sits just above the prompt and follows **Claude's own task list**. When Claude breaks a job into steps, you see which step it's on, what it's doing right now, how far along it is and roughly how long is left. Everything updates the moment a task changes.

![Working: task 3 of 5, 40%](docs/working.svg)

It reads Claude's task tools directly (`TaskCreate` / `TaskUpdate`, `TodoWrite`, and the desktop app's checklist), never the chat text, so the numbers are always exact.

## What it shows

| | |
|---|---|
| **Current task** | The task in progress, in its present tense ("Running tests"). Before anything starts it shows the next task, dimmed. |
| **What Claude is doing** | Small grey text taken from the tool calls ("Editing App.xaml", "Searching files"), throttled so it never flickers. |
| **Pixel track** | A lavender dot-matrix fill with a bright leading edge and a few gently twinkling pixels while work is happening. |
| **Tasks X/Y pill** | X is the task in progress, Y the total. It rides beside the leading edge, so the edge is never hidden. |
| **Timer and estimate** | Time spent on the current task (it ticks live), plus "~N min left" once a task has finished. |
| **Percentage** | Completed tasks ÷ total. You can count the in-progress task as half done if you like. |

It also handles what happens mid-run:

- **Tasks added partway:** a "+1" badge appears beside the pill, so you know why the % dropped.
- **Stalls:** after 3 minutes with no activity (you can change this), the dot pulses amber and says "Stalled?".

  ![Stalled](docs/stalled.svg)

- **Failed or cancelled tasks:** these never count as done, and the pill turns amber.
- **Completion:** one shimmer, a green crossfade and an optional soft chime.

  ![Done](docs/done.svg)

- **Finish summary:** a dimmed line stays until your next prompt.

  ![Summary](docs/summary.svg)

Hover the bar, or click **▾** beside it, to see the full checklist with each task's time.

## Install

You need [Claude Code](https://claude.com/claude-code). Pick whichever way you use it.

**In a Claude Code terminal session**, type this at the prompt:

```
/plugin install task-progress-bar --marketplace Bll4z3/claude-task-progress-bar
```

Answer `y` to "Add marketplace?", then press Enter to install it for your user (every session). A settings screen follows, where the defaults are fine. You'll see `Installed task-progress-bar. Plugin is now active.`, and the bar works straight away.

**From PowerShell, Command Prompt or any shell** (macOS steps are below):

```
claude plugin install task-progress-bar --marketplace Bll4z3/claude-task-progress-bar
```

**In the Claude desktop app** (where `/plugin` isn't available): click **+** next to the prompt box, choose **Plugins**, then **Add marketplace** and enter `Bll4z3/claude-task-progress-bar`. Then choose **Add plugin** and pick **task-progress-bar**.

Once it's installed for your user, it loads in the desktop app's Code tab too.

### macOS

The plugin works the same on a Mac: there's nothing extra to install, and the bar uses the system font (San Francisco).

1. If you don't have Claude Code yet, open **Terminal** and install it:

   ```bash
   curl -fsSL https://claude.ai/install.sh | bash
   ```

2. Install the plugin. Either run this in Terminal:

   ```bash
   claude plugin install task-progress-bar --marketplace Bll4z3/claude-task-progress-bar
   ```

   …or start `claude` and type this at its prompt:

   ```
   /plugin install task-progress-bar --marketplace Bll4z3/claude-task-progress-bar
   ```

   Answer `y` to "Add marketplace?", then press Return to install it for your user.

3. **In the Claude desktop app for Mac**, click **+** next to the prompt box, choose **Plugins**, then **Add marketplace** and enter `Bll4z3/claude-task-progress-bar`. Then choose **Add plugin** and pick **task-progress-bar**.

Run `/taskbar demo` to check it's working. In a Mac terminal session, a finished list may show a macOS notification instead of playing the chime.

### Try it

Run `/taskbar demo` to watch a 15-second scripted run. Or give Claude a real multi-step job:

> Make a task list with 5 steps and work through them one at a time: create a folder called demo, write demo/a.txt with a haiku, write demo/b.txt with a limerick, list the folder, then delete it. After step 2, add a step to write demo/c.txt with a riddle.

## Commands

| Command | What it does |
|---|---|
| `/taskbar` | Show or hide the bar |
| `/taskbar compact on` / `off` | Compact mode: just the dot, the pill and the % |
| `/taskbar half on` / `off` | Count the in-progress task as half done |
| `/taskbar alert on` / `off` | Soft chime when the whole list finishes |
| `/taskbar demo` | Scripted run (`demo fail` and `demo stall` show those states) |

When the bar is focused (click it, or press Ctrl+X then Tab), `e` expands or collapses the checklist and `h` hides the bar.

## Settings

These are in the plugin's settings (the `/config` menu, or the screen shown at install):

| Setting | Default | |
|---|---|---|
| `halfCredit` | off | In-progress task counts as half done |
| `stallMinutes` | 3 | Minutes without activity before "Stalled?" |
| `doneAlert` | on | Chime when the list finishes |
| `compact` | off | Pill and % only |

## Good to know

- The bar lives in the band just above the prompt. Plugins can't draw into the footer row next to the model picker.
- The done chime plays whether or not the window is focused, because plugins can't see window focus. Turn it off with `/taskbar alert off`.
- The rich pixel bar is drawn in the desktop app. In a terminal you get a compact text version.
- It respects "reduce motion": the twinkle, shimmer, shake and pulse are switched off.
- For troubleshooting, create an empty `.debug/enabled` file in the plugin folder and it logs every change to `.debug/trace.jsonl`.

## Uninstall

```
claude plugin uninstall task-progress-bar
```

## License

MIT
