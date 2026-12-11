# Party Games: improvement plan

Where the project stands, what to do next and in what order, and ideas for new games.

## Where it stands
- 8 games: Jeopardy (typed answers and a judge), Draw & Guess, Imposter, Bluff, Drawing Telephone, Word Grid, Word Builder and Deep Cut.
- Phones join by QR code. The VIP runs everything from their phone. Players get drawn avatars, and an audience joins once the room is full.
- Each game has settings, plus Play again and a first-time "How to play" screen.
- The TV has sound effects and full-screen kiosk mode (`play.cmd`).
- A one-file Windows desktop app (`PartyGames.exe`), downloadable from the public GitHub repo's Releases page.
- 31 automated tests.
- **Biggest limit:** it needs a Windows PC, and everyone has to be on the same Wi-Fi.

---

## Phase 1: share it and smooth the rough edges (next)

| # | What | Why | Size |
|---|------|-----|------|
| 1 | **Put it online** (see "Distribution" below) | Friends can play from anywhere with no install, no shared Wi-Fi and no firewall setup | S |
| 2 | **Kick player / hide answer** buttons for the VIP | Deals with trolls and rude answers on the TV | S |
| 3 | **Relaxed timers** setting (1.5× or no timer) | Kids, slow typists and people who need longer to read | S |
| 4 | **Family-friendly** setting: a profanity filter on typed answers, plus clean-only prompts | Makes it safe for any crowd | S |
| 5 | **Volume slider** on the TV, plus optional sounds and vibration on phones ("your turn!") | Sound effects are easy to miss | S |
| 6 | **Custom question packs**: paste or upload your own Jeopardy categories and prompts from the TV screen | Inside jokes, birthday quizzes, classroom use | M |

## Phase 2: new games (ranked by fun for the effort)
Researched from popular party and board games. These are original designs that reuse the screens the phones already have. Full notes are in "New game ideas" below.

1. **Hive Mind** (S): everyone answers a prompt, and you score by matching the *most common* answer. The opposite of Deep Cut.
2. **Dial It In** (S): one player sees a secret spot on a spectrum ("underrated ↔ overrated"), gives a clue, and everyone guesses with a slider.
3. **Echo Chamber** (S): co-op one-word clues for a guesser, but duplicate clues cancel out.
4. **Most Likely To** (S): vote on which friend fits a prompt, and score by predicting the room's pick.
5. **Three Acts** (S): team charades with a deck players write themselves. Describe it, then use one word, then act it out.
6. **Ballpark** (M): number-answer trivia where you can bet on *someone else's* guess.
7. **Category Sprint** (M): one letter and 6 categories, where only unique answers score and the room votes on doubtful ones.

## Phase 3: polish
- **Accessibility:** large-text mode, colour-blind-safe player colours, and the TV reading prompts aloud (browser text-to-speech).
- **Streamer mode:** hide the room code and QR, and add an optional delay before reveals.
- **Stats:** wins per player and game history on the TV.
- **Code health:** split the TV code into one file per game, and add browser tests that play a real game end to end.

---

## Phase 4: iPhone app that hosts the game (eventually)
**Goal:** no PC at all. The iPhone app runs the game itself, shows the TV screen through AirPlay or an HDMI cable adapter, and the other phones join over the same Wi-Fi with the QR code, just as they do now. The host can play too, from the same iPhone.

**Why it's worth an App Store app:** it does things a website can't (runs the game server and drives a second screen), so it isn't the "just a website in an app" that Apple's review usually rejects.

**Do first:** Phase 1 item 1 (online version), so people can already play without a PC while this is built.

**Before starting**
- Apple Developer account: $99/year (needed for TestFlight and the App Store).
- A Mac with Xcode, or a paid cloud build service.

**Likely approach** (to confirm with a prototype)
- Embed Node.js in the app (the `nodejs-mobile` project) so `server.js` and `games/*.js` run almost unchanged, instead of rewriting everything in Swift.
- Show the TV page in a web view on the external display (AirPlay or cable); show the VIP phone screen on the iPhone itself.
- Ask for iOS's Local Network permission so other phones can reach it.

**Risks to check early**
- iOS pauses apps in the background, so the host iPhone must stay on the game screen. Locking it or switching apps would freeze the room.
- How well embedded Node.js performs on iOS, and whether it passes App Review.
- AirPlay lag on the TV, which matters most for buzz-in games.
- No Wi-Fi: other phones could join the host's Personal Hotspot.

**Steps**
1. **Prototype (about 2 weeks):** the iPhone runs the server, and a second phone joins and plays one game.
2. **TV output (about 2 weeks):** the TV page on AirPlay and an HDMI adapter; the host controls on the iPhone.
3. **Polish (about 3–4 weeks):** app icon, the permission prompts, reconnecting after a call or the screen dimming, and settings.
4. **TestFlight beta (2–4 weeks):** friends test it on real parties.
5. **App Store:** listing, screenshots, privacy details, review.

**Rough total:** 2–3 months part-time.

---

## Distribution

GitHub can **store** the code, but **GitHub Pages can't run it**: Pages only serves static files, and this game needs a live server to pass messages between the phones and the TV in real time. The options:

| Option | How people play | Cost | Effort |
|--------|-----------------|------|--------|
| **A. Host it online** (Render, Railway or Fly.io, auto-deployed from your GitHub repo) | Open `https://your-game.onrender.com/host` on any TV or computer; phones scan the QR code from anywhere | Free tier (sleeps after 15 min idle, about 1 min to wake) or about $7/month always-on | Small code change (use the public web address in the QR code), then connect the repo in the host's dashboard |
| **B. Public GitHub repo + download** | A friend downloads the code, installs Node.js and double-clicks `play.cmd` | Free | **Done**: the repo is public |
| **C. One-file Windows app** (`.exe` on GitHub Releases) | Download, double-click, done; no Node.js needed | Free | **Done** (v1.0.0 on GitHub Releases); Windows shows SmartScreen warnings because it is unsigned |

**Recommended: A, keeping B for playing offline at home.** Online hosting is the Jackbox model: one person opens the site on the TV and everyone else just uses their phones. Each push to GitHub updates the live site automatically.

---

## New game ideas (from research)

Five things that keep coming up across well-loved party games:
- guessing what the *group* thinks;
- estimation instead of recall (you can play without knowing the answer);
- losing that's funny;
- short rules;
- talking out loud in the room, with the phone as a quiet input device.

| Game | Core loop | Players | Content needed |
|------|-----------|---------|----------------|
| Hive Mind | Type an answer to "Name a breakfast food" → the TV groups matching answers → the biggest group scores, and the loner gets a "lonely" marker | 3–12 | About 250 prompts; answer grouping plus a "merge" button for the judge |
| Dial It In | The reader's phone shows the target; everyone else drags a slider → the TV reveals the guesses against the target | 2–12, co-op or competitive | About 150 spectrum pairs |
| Echo Chamber | Clue-givers type one word each → duplicates are blurred → the guesser guesses | 3–10, co-op | About 300 words |
| Most Likely To | Vote for a friend and predict the winner → the TV counts down to a podium | 4–12 | About 200 prompts (with a family-friendly set) |
| Three Acts | Players write the deck → teams take 3 passes: describe, one word, act it out | 4–12, 2 teams | A backup deck of about 400 |
| Ballpark | Number guesses are sorted on the TV → everyone bets chips on the closest guess | 3–12 | About 150 fact-checked numeric questions |
| Category Sprint | 6 text boxes, 90 seconds → reveal one category at a time with challenge votes | 2–12 | About 300 categories |
| Snap Decision | Reflex rounds timed on each phone (so it's fair despite Wi-Fi lag) | 1–12 | Generated by code, no writing |
| Inside Job | Hidden traitors; vote on teams, then secretly play Succeed or Sabotage | 5–10 | Rules table only |
| Lowball Auction | Bid how many you can name, then prove it while others challenge | 3–10 | About 150 categories |
| Sort It Out | Put 5 items in order (by year, size and so on), solo or co-op | 1–12 | About 100 sets |
| Brand New Brand | Draw a logo and slogan for an absurd brief, pitch it out loud, vote | 3–10 | About 150 briefs |

Sources: Jackbox's accessibility, streaming and moderation feature pages; TechCrunch on Netflix's TV party games; fan rankings of Jackbox packs; board-game roundups (GamesRadar, Destructoid).
