# Party Games

Party games played on a shared TV or laptop screen, with phones as the controllers.

## Games
- **Jeopardy**: the VIP picks up to 5 of 20 categories, and every game draws fresh clues for them. One player picks a clue on their phone, everyone races to buzz in, and whoever buzzes first answers from 4 choices. (1+ players)
- **Draw & Guess**: players take turns drawing a word on their phone. The drawing shows live on the TV, and everyone else types guesses. (2+ players)
- **Imposter**: everyone gets the secret word except the imposter. Players take turns saying one-word clues out loud, then vote. (3+ players)
- **Word Grid**: find words by chaining touching letters in a 4×4 grid. Only words nobody else found score. (1+ players)
- **Word Builder**: everyone gets the same 7 letter tiles and has 60 seconds to build the highest-scoring word. Using all 7 earns +50. (1+ players)
- **Deep Cut**: give the rarest correct answer to prompts like "Name a country in Africa". Rarer answers score more, and an answer nobody else gave earns +20. (1+ players)

## How to run
1. Install [Node.js](https://nodejs.org) (LTS).
2. In this folder, run:
   ```
   npm install
   npm start
   ```
3. On the computer connected to the TV, open **http://localhost:3000/host**.
4. On each phone (on the **same Wi-Fi**), open the address shown on the TV (for example `http://192.168.1.20:3000`) and type the 4-letter room code.

The first player to join is the **VIP** and picks games from their phone. You can also click a game on the TV screen.

The TV plays sound effects (buzz-ins, right and wrong answers, a countdown in the last 5 seconds). Browsers block sound until the page is clicked, so click **Click to turn on sound** in the bottom-left corner of the TV screen once. Click it again to mute.

If phones can't connect, Windows Firewall is probably blocking it. When Windows asks, allow Node.js on **Private networks**.

## Put it on your home screen
The controller can sit on a phone's home screen like an app, with an icon, opening full-screen with no browser bars:
- **iPhone:** open the join page in Safari, tap **Share**, then **Add to Home Screen**.
- **Android:** open it in Chrome, tap the **⋮** menu, then **Add to Home screen**.

The icon points at this computer's address (for example `192.168.1.20:3000`). If the computer's address changes, the icon stops working. Delete it and add it again, or set your router to always give this computer the same address.

To change the icon, edit `public/icons/icon.svg` and `tools/make-icons.js`, then run `node tools/make-icons.js`.

## Making it yours
- **Jeopardy questions:** `content/jeopardy/`, one file per category. Each clue has a difficulty `level` from 1 ($200) to 5 ($1000), a question `q`, the right answer `a`, and 3 `wrong` answers. Each game draws one clue per level from every chosen category, avoiding clues the room has already seen, so the more clues a level has, the longer it stays fresh. To add a category, copy any file in that folder, give it a new file name, and change `"name"`.
- **Drawing words:** `content/drawing-words.json`
- **Imposter words:** `content/imposter-words.json` (each category needs at least 6 words)
- **Deep Cut prompts:** `content/deepcut.json`. List each prompt's answers from most common to most obscure, because answers later in the list score more. Separate other accepted spellings with `|`.
- **Add a new game:** copy one of the files in `games/` and add it to the `GAMES` list at the top of `server.js`. The comment at the top of `games/base.js` lists the phone screen types you can use.

Restart the server (`Ctrl+C`, then `npm start`) after editing.
