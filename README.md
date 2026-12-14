# Party Games

Party games played on a shared TV or laptop screen, with phones as the controllers.

## Games
- **Jeopardy**: play as individuals or as 2 or 3 teams. The VIP picks up to 5 of 20 categories, and every game draws fresh clues for them. A random player or team goes first, then turns go around: pick a clue on your phone and type the answer (teammates take turns typing and help out loud). Right wins the clue's points. Wrong gives the next player or team one chance to steal it, and nobody loses points. Answers that aren't a clear match go to a judge (the VIP, or someone not on the answering side). Betting is optional and off by default: Daily Doubles and Final Jeopardy. (1+ players)
- **Draw & Guess**: players take turns drawing a word on their phone. The drawing shows live on the TV, and everyone else types guesses. (2+ players)
- **Bluff**: the TV shows a strange but true fact with a blank. Everyone writes a fake answer, then votes for the one they think is real. Every answer is shown in capitals, so the way something was typed gives nothing away. Score for finding the truth and for every player your fake fools. (2+ players)
- **Drawing Telephone**: everyone draws a phrase, the next player guesses the drawing, the next draws that guess, and so on. The TV then replays every chain, and players ❤️ their favorite moments. (3+ players)
- **Imposter**: everyone gets the secret word except the imposter. Players take turns saying one-word clues out loud, then vote. (3+ players)
- **Word Grid**: swipe across touching letters (diagonals too) in a 4×4 grid to spell words. Only words nobody else found score. (1+ players)
- **Word Builder**: a shared crossword board on the TV. Everyone has 7 secret letter tiles on their phone and takes turns placing words that join onto the ones already there. Every word formed scores, with bonus squares and +40 for using all 7 tiles. (1+ players)
- **Deep Cut**: give the rarest correct answer to prompts like "Name a country in Africa". Rarer answers score more, and an answer nobody else gave earns +20. (1+ players)

Bluff, Deep Cut and Jeopardy remember what's been played (in `data/`), so Play again brings new prompts.

## How to run
1. Install [Node.js](https://nodejs.org) (LTS).
2. In this folder, run:
   ```
   npm install
   npm start
   ```
3. On the computer connected to the TV, open **http://localhost:3000/host**. Or double-click **play.cmd** (Windows): it starts the server and opens the TV screen full screen in Microsoft Edge, with no browser bars. Press **Alt+F4** to close it. In any other browser, the TV page goes full screen on the first click, and **F** switches it on and off.
4. On each phone (on the **same Wi-Fi**), open the address shown on the TV (for example `http://192.168.1.20:3000`) and type the 4-letter room code.

The first player to join is the **VIP** and picks games from their phone. You can also click a game on the TV screen. Most games have **settings** (rounds, timers) that the VIP or the TV picks before starting, and **Play again** at the end replays the same game with the same settings.

The VIP runs the whole show from their phone: a bar at the bottom has the TV's buttons (**Next**, **Start the vote now**, **End game**), so nobody has to go to the computer.

The first time someone plays a game, everyone sees a short **How to play** screen on the TV and their phone before it starts. It starts when everyone taps **Got it**, when the VIP taps **Start now**, or after a minute. Each phone remembers which games it has seen.

When players join for the first time, they can **draw their own face**, which shows next to their name on the TV (tap the face in the top corner to redraw it). Up to 12 people play. Anyone who joins after that is in the **audience**: they can vote along in Imposter and Bluff.

Jeopardy remembers which clues were played in `data/jeopardy-seen.json`, so clues don't repeat even after a restart. Delete that file to start over.

The TV plays sound effects (buzz-ins, right and wrong answers, a countdown in the last 5 seconds). Browsers block sound until the page is clicked, so click **Click to turn on sound** in the bottom-left corner of the TV screen once (play.cmd turns sound on by itself). Click it again to mute.

If phones can't connect, Windows Firewall is probably blocking it. When Windows asks, allow Node.js on **Private networks**.

## Desktop app (Windows)

`PartyGames.exe` is the whole game in one file: double-click it and the TV screen opens full screen. Phones on the same Wi-Fi scan the QR code to join. No Node.js needed.

- **First launch:** Windows may say "Windows protected your PC" because the app isn't code-signed. Click **More info → Run anyway**. When the firewall asks, tick **Private networks** and click **Allow**, or phones can't connect.
- **Keys:** F11 toggles full screen, Esc leaves it, Alt+F4 quits.
- The first start takes up to half a minute while it unpacks; later starts are faster.

**Mac:** download the `.dmg` for your Mac from the same Releases page (`arm64` for M1 and newer, `x64` for older Intel Macs), open it and drag Party Games into Applications. When macOS asks whether to accept incoming network connections, click **Allow**. GitHub builds both apps itself when a version tag like `v1.1.0` is pushed (see `.github/workflows/build-apps.yml`); [docs/mac-signing.md](docs/mac-signing.md) sets up signing so the Mac app opens without warnings.

To build it yourself: `npm install`, then `npm run dist`. The file appears in `dist/`. `npm run app` runs the desktop app without building.

## Play online (Render)

Host it on the web so anyone can play with no install and phones can join from any network:

1. Sign in at https://render.com with your GitHub account.
2. Choose **New → Blueprint**, pick this repo, and confirm. It reads `render.yaml` and deploys.
3. Open `https://<your-app>.onrender.com/host` on the TV. The QR code points phones at the same address.

Every push to `main` redeploys automatically. On the free plan the site sleeps after 15 minutes of no use and takes about a minute to wake. On other hosts, set the `PUBLIC_URL` environment variable to the site address so the QR code is right.

## Tests
Run `npm test` to check the game rules, the content files and the server.

## Put it on your home screen
The controller can sit on a phone's home screen like an app, with an icon, opening full-screen with no browser bars:
- **iPhone:** open the join page in Safari, tap **Share**, then **Add to Home Screen**.
- **Android:** open it in Chrome, tap the **⋮** menu, then **Add to Home screen**.

The icon points at this computer's address (for example `192.168.1.20:3000`). If the computer's address changes, the icon stops working. Delete it and add it again, or set your router to always give this computer the same address.

To change the icon, edit `public/icons/icon.svg` and `tools/make-icons.js`, then run `node tools/make-icons.js`.

## Making it yours
- **Jeopardy questions:** `content/jeopardy/`, one file per category. Each clue has a difficulty `level` from 1 ($200) to 5 ($1000), a question `q` and the right answer `a` (the judge sees `a`; the `wrong` answers are no longer shown). Each game draws one clue per level from every chosen category, avoiding clues that were already played, so the more clues a level has, the longer it stays fresh. To add a category, copy any file in that folder, give it a new file name, and change `"name"`.
- **Drawing words:** `content/drawing-words.json`
- **Imposter words:** `content/imposter-words.json` (each category needs at least 6 words)
- **Final Jeopardy:** `content/final-jeopardy.json` (category, question, answer, 3 wrong answers)
- **Bluff facts:** `content/bluff.json`. Write `____` where the answer goes, and list other accepted spellings of the real answer in `alts`.
- **Telephone phrases:** `content/telephone-prompts.json`
- **Deep Cut prompts:** `content/deepcut.json`. List each prompt's answers from most common to most obscure, because answers later in the list score more. Separate other accepted spellings with `|`.
- **Add a new game:** copy one of the files in `games/` and add it to the `GAMES` list at the top of `server.js`. The comment at the top of `games/base.js` lists the phone screen types you can use.

Restart the server (`Ctrl+C`, then `npm start`) after editing.
