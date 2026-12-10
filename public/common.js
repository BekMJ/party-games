// Helpers shared by the host screen and the phone controller.
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// stroke = [x0, y0, x1, y1, color, width] with coordinates and width as fractions of canvas size
function drawStroke(ctx, s) {
  const W = ctx.canvas.width, H = ctx.canvas.height;
  if (s[0] === s[2] && s[1] === s[3]) { // a single tap: draw a dot
    ctx.fillStyle = s[4];
    ctx.beginPath();
    ctx.arc(s[0] * W, s[1] * H, (s[5] * W) / 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  ctx.strokeStyle = s[4];
  ctx.lineWidth = s[5] * W;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(s[0] * W, s[1] * H);
  ctx.lineTo(s[2] * W, s[3] * H);
  ctx.stroke();
}

function clearCanvas(ctx) {
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
}

// Countdown: any element with class "timer" shows the seconds left.
let timerEnd = 0;
function setTimer(ms) {
  timerEnd = ms > 0 ? Date.now() + ms : 0;
  tick();
}
function tick() {
  const left = timerEnd ? Math.max(0, Math.ceil((timerEnd - Date.now()) / 1000)) : null;
  document.querySelectorAll('.timer').forEach(el => {
    el.textContent = left === null ? '' : left;
    el.classList.toggle('hidden', left === null);
    el.classList.toggle('urgent', left !== null && left <= 5);
  });
}
setInterval(tick, 250);
