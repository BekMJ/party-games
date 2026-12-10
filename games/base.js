// Shared helpers for every game.
//
// A game is a class with:
//   start()                  - called once when the game begins
//   hostView()               - object describing what the TV should show
//   playerView(playerId)     - object describing what that phone should show
//   onAction(playerId, data) - a phone sent {type, value}
//   onHostAction(data)       - the host screen sent {type, value}
// Call this.update() after changing state so every screen refreshes.
//
// Phone screens are generic (see public/phone.js):
//   {screen:'msg', title, text}
//   {screen:'choice', title, text, action, options:[{label, sub, value, disabled}]}
//   {screen:'buzz', title, action}
//   {screen:'text', title, text, action, placeholder}
//   {screen:'draw', title, text}            (drawing canvas)
//   {screen:'board', title, action, board}  (Jeopardy board)
//   {screen:'role', title, secret, button, action, done}
class BaseGame {
  constructor(room) {
    this.room = room;
    this.timer = null;
    this.deadline = 0;
    this.phase = 'start';
  }

  // ---- timers ----
  setTimer(seconds, fn) {
    this.clearTimer();
    seconds *= Number(process.env.TIME_SCALE) || 1; // e.g. TIME_SCALE=0.1 for fast testing
    this.deadline = Date.now() + seconds * 1000;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.deadline = 0;
      try {
        fn();
        this.update();
      } catch (err) {
        console.error('Error in game timer:', err); // never take the whole server down
      }
    }, seconds * 1000);
  }
  clearTimer() {
    clearTimeout(this.timer);
    this.timer = null;
    this.deadline = 0;
  }
  timeLeft() {
    return this.deadline ? Math.max(0, this.deadline - Date.now()) : 0;
  }

  // ---- players ----
  get players() { return this.room.players; }
  get connectedIds() { return this.room.connectedPlayers.map(p => p.id); }
  name(id) { const p = this.room.player(id); return p ? p.name : '???'; }
  addScore(id, n) { const p = this.room.player(id); if (p) p.score += n; }

  update() { this.room.broadcast(); }

  // ---- game over ----
  finish() {
    this.phase = 'over';
    this.setTimer(20, () => this.room.endGame());
  }
  ranking() {
    return [...this.players].sort((a, b) => b.score - a.score);
  }
  overPlayerView(id) {
    const ranked = this.ranking();
    const place = ranked.findIndex(p => p.id === id) + 1;
    const isVip = this.room.vip && this.room.vip.id === id;
    const view = {
      screen: isVip ? 'choice' : 'msg',
      title: 'Game over!',
      text: place ? `You finished #${place} with ${this.room.player(id).score} points.` : '',
    };
    if (isVip) {
      view.action = 'backToLobby';
      view.options = [{ label: 'Back to lobby', value: 1 }];
    }
    return view;
  }

  onHostAction() {}
  destroy() { this.clearTimer(); }
}

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

module.exports = { BaseGame, shuffle, pick };
