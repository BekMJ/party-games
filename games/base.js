// Shared helpers for every game.
//
// A game is a class with:
//   start()                  - called once when the game begins
//   hostView()               - object describing what the TV should show
//   playerView(playerId)     - object describing what that phone should show
//   onAction(playerId, data) - a phone sent {type, value}
//   onHostAction(data)       - the host screen sent {type, value}
// Optional:
//   onPlayerLeave(playerId)  - a player disconnected or left
//   syncHost()               - the TV (re)connected; resend anything it keeps locally
//   audienceView(id), onAudienceAction(id, data) - let the audience take part
//   hostControls()           - TV buttons the VIP's phone gets too: [{label, type}]
//                              (each type is sent to onHostAction, like a TV click)
//   static settings = [{key, label, default, options:[{label, value}]}]
//     The VIP picks these before the game starts; read them with this.setting(key).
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
//   {screen:'multi', title, text, action, options:[{label, value, on, disabled}], buttons:[{label, action, value, primary}]}
//   {screen:'settings', title, text, action, rows:[{key, label, options:[{label, value, on}]}], buttons:[...]}
//   {screen:'wager', title, text, action, max}   (number picker for bets)
//   {screen:'draw', submit: true, ...}           (draw, then send the picture with one button)
class BaseGame {
  constructor(room, settings = {}) {
    this.room = room;
    this.settings = settings;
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
  // A setting the VIP chose (falls back to the default declared in static settings)
  setting(key) {
    if (this.settings[key] !== undefined) return this.settings[key];
    const s = (this.constructor.settings || []).find(x => x.key === key);
    return s ? s.default : undefined;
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
    this.setTimer(30, () => this.room.endGame());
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
      view.action = 'afterGame';
      view.options = [{ label: '🔁 Play again', value: 'again' }, { label: 'Back to lobby', value: 'lobby' }];
    }
    return view;
  }

  onHostAction() {}
  hostControls() { return []; }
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
