# ♟ Chess Insight

Browser extension for **Chrome, Microsoft Edge, Opera and Opera GX** that analyses your **finished**
chess.com games locally with **Stockfish 19** (WebAssembly).
No server, no account, no tracking: everything runs in your browser.

> 🔒 **Fair play:** on chess.com every feature is locked while a game is in progress.
> Analysis only starts once chess.com itself reports the game as finished.
> Engine assistance during games violates chess.com's fair-play rules. Live engine help exists
> only in the built-in *local friend mode*, which is not a chess.com game.

## Features

**Import**
- Enter your chess.com username → games are loaded through the official public API
- Several accounts (you + friends), "new since your last visit", months selectable
- Filters: time control, colour, result, rated/unrated, period, opponent, opening, analysed
- Paste or upload PGN files (multiple games per file)

**Engine & move classification**
- Stockfish 19 (lite NNUE), runs locally; multi-threaded when the page is cross-origin isolated
- Depth presets (fast / normal / thorough), 1–5 engine lines, background queue for many games
- Classifications modelled on chess.com: Brilliant !!, Great !, Best, Excellent, Good, Book, Forced,
  Inaccuracy ?!, Mistake ?, Miss, Blunder ??. Based on loss of win probability ("expected points").
  chess.com does not publish its exact rules, so results can differ slightly. All thresholds are adjustable.
- Explanation per move: best move, engine line, "hangs material", "allows mate in N", "missed mate", …

**Per game**
- Accuracy per player (open lichess formula), estimated game rating, ACPL, chess.com accuracy for comparison
- Accuracy per phase (opening / middlegame / endgame), key moments, counts per classification
- Evaluation graph (click to jump), time-per-move chart from clocks, time-trouble hints

**Analysis board**
- Eval bar, badges on the board, best-move arrows, multi-line live engine, threats (null-move)
- Try your own moves (variations), autoplay, flip board, 5 board colour themes, 3 piece sets
- Export: annotated PGN, PGN/FEN copy, PNG of position and charts, open in lichess
- Guess mode: guess how good your move was before the answer is revealed

**chess.com integration (finished games only)**
- Detects the end of a game and analyses it right away
- Side panel with the report (drag to move, resize from the bottom-left corner); click a move to show it on chess.com
- On the chess.com board: classification icon, tinted move squares, eval bar, best move (green arrow),
  the opponent's punishing reply (red arrow) and a short explanation
- "Analyse" buttons in the game archive

**Speed**
- Several Stockfish instances analyse positions in parallel (about 4–6× faster on multi-core CPUs)
- Shallow search for book positions, second-best line only where it matters, time cap per position

**Calibration against chess.com** (chess.com's exact formulas are not public; everything here is fitted)
- Move classes fitted to 190 moves from real chess.com Game Reviews: 60–62 % identical class,
  ~89 % at most one class off (almost all remaining differences are Best ↔ Excellent). Rules learned:
  "Best" only for the engine's move, allowing a forced mate is at least a Mistake, missing a mate in 1–2
  is a Miss even if you still win, failing to punish the opponent's error is a Miss.
- Accuracy fitted to 44 chess.com accuracies: mean absolute difference ~6 points (was 9.7), no bias.
- Game Rating: chess.com's depends strongly on the result. Model: rating + a·(accuracy − 75) + W on a
  win − L on a loss. **Auto-calibration:** whenever you open a chess.com Game Review of a finished game,
  the extension reads its accuracy and game rating, shows them next to its own numbers and refits a, W, L.
- Calibrated on games rated 100–400 (the author's range); other rating ranges may differ more.
- Data: `tools/calibration/reviews.json`.

**Statistics**
- Rating history per time control, accuracy over time (rolling average)
- Openings as White/Black with score and accuracy, opening tree
- Where you lose (phase of the decisive error), how you win/lose (mate, resign, time, …)
- Score by weekday and hour, head-to-head per opponent
- Typical error patterns (hanging pieces, missed mates, time trouble, moving too fast, …)
- Thinking time vs. error rate, records (win streak, top accuracy, most brilliants, biggest upset, fastest win)

**Training**
- Puzzles generated from your own mistakes, spaced repetition (Leitner boxes)
- Opening trainer: replay your own main lines against moves your real opponents played

**Friends**
- Leaderboard of saved accounts, side-by-side comparison, mutual games

**Local friend mode**
- Two players on one device with optional clock; live eval bar, live classifications, best-move arrow,
  live accuracy and rating estimate — or "reveal only after the game"

**Other**
- German and English, light/dark theme, keyboard shortcuts (← → ↑ ↓ F Space B T G ?)
- Backup export/import (JSON), CSV export of games

## Install (developer mode)

The same package works in every Chromium browser (Chrome 110+, Edge, Opera, Opera GX, Brave).

1. Download `chess-insight-vX.Y.Z.zip` from the [latest release](../../releases/latest) and unzip it
   (or clone this repository). You get a folder `chess-insight` containing `manifest.json`.
2. Open the extensions page and switch on developer mode:

   | Browser | Extensions page | Developer mode switch |
   |---|---|---|
   | Chrome | `chrome://extensions` | top right |
   | Microsoft Edge | `edge://extensions` | left sidebar, bottom |
   | Opera / Opera GX | `opera://extensions` | top right |

3. Click **Load unpacked** (Edge: *Load unpacked*, Opera: *Load unpacked extension*) and select the
   `chess-insight` folder.
4. Pin the ♟ icon (puzzle icon / Opera: cube icon in the sidebar or toolbar) and enter your chess.com username.

**Several browsers:** load the *same* folder in each browser, then one update covers all of them.
Games, analyses and settings are stored per browser; move them with *Settings → Data → Export/Import backup*.

**Browser tips**
- **Opera GX:** the CPU and RAM limiters in GX Control throttle Stockfish. Turn the CPU limiter off
  (or raise it) for fast analysis.
- **Edge:** sleeping tabs / efficiency mode pause background tabs, including a long analysis queue in the
  dashboard. Keep the dashboard in front or exclude it under *Settings → System and performance*.

### Add-on stores

`webstore-chess-insight-vX.Y.Z.zip` from the release has `manifest.json` at the root and can be uploaded
as-is to the Chrome Web Store, [Microsoft Edge Add-ons](https://partner.microsoft.com/dashboard/microsoftedge)
or [Opera add-ons](https://addons.opera.com/developer/). Publishing needs your own developer account there;
store installs update through the store, so the update script is not needed then.
Build both packages yourself with `tools/build-release.ps1`.

### Automatic updates

Browsers do not let an extension outside an add-on store replace its own files, so updates work in two parts:

- The extension checks GitHub every few hours, shows "↑" on its icon when a new release exists,
  and reloads itself as soon as newer files are in its folder.
- `tools/update.ps1` downloads the latest release into the folder. Set it up once as a scheduled task
  (at logon + daily 12:00):

```powershell
powershell -ExecutionPolicy Bypass -File "<extension folder>\tools\install-autoupdate.ps1"
```

Remove it again with `... install-autoupdate.ps1 -Uninstall`. For a private repository the script uses the
GitHub CLI (`gh`) login; the extension's own version check only works when the repository is public.

## Privacy

- Only public chess.com data is read (`api.chess.com` and, for finished games you open, chess.com's own game data).
- Everything is stored locally in your browser (IndexedDB / extension storage). Nothing is sent anywhere else.

## Licence & credits

GPL-3.0 (see `LICENSE`).
- [Stockfish](https://stockfishchess.org/) via [stockfish.js](https://github.com/nmrugg/stockfish.js) — GPL-3.0
- [chessground](https://github.com/lichess-org/chessground) — GPL-3.0
- [chess.js](https://github.com/jhlywa/chess.js) — BSD-2-Clause
- Opening names: [lichess-org/chess-openings](https://github.com/lichess-org/chess-openings) — CC0
- Piece sets: cburnett (CC BY-SA 3.0, via chessground), merida (GPL-2.0+), cardinal (CC BY-SA 4.0) from lichess
- Accuracy formula after lichess (open source). Not affiliated with chess.com.
