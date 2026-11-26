// Aircraft silhouettes (top view, nose up) chosen from the ADS-B emitter category, type code and military flag.
// Shapes are drawn for Zenith Ops; size is the overall length in CSS px.
const JET = [[0, -16], [1.6, -13], [1.9, -4.5], [14.5, 3], [14.5, 5.4], [1.9, 1.6], [1.5, 9.2], [5.8, 12.6], [5.8, 14.2], [0.9, 13.2], [0, 15.6], [-0.9, 13.2], [-5.8, 14.2], [-5.8, 12.6], [-1.5, 9.2], [-1.9, 1.6], [-14.5, 5.4], [-14.5, 3], [-1.9, -4.5], [-1.6, -13]];
const HEAVY = [[0, -16], [2.2, -13], [2.5, -5], [16, 4], [16, 6.5], [2.5, 2], [2, 9.5], [7, 13], [7, 14.8], [1.2, 13.6], [0, 16], [-1.2, 13.6], [-7, 14.8], [-7, 13], [-2, 9.5], [-2.5, 2], [-16, 6.5], [-16, 4], [-2.5, -5], [-2.2, -13]];
const PROP = [[0, -13], [1.4, -11.5], [1.4, -5], [13.5, -4.2], [13.5, -1.4], [1.3, -0.8], [1, 8.5], [5.2, 9.6], [5.2, 11.6], [0.7, 11], [0, 12.4], [-0.7, 11], [-5.2, 11.6], [-5.2, 9.6], [-1, 8.5], [-1.3, -0.8], [-13.5, -1.4], [-13.5, -4.2], [-1.4, -5], [-1.4, -11.5]];
const FIGHTER = [[0, -16], [1.3, -10], [2.2, -5], [11.5, 6.5], [11.5, 8.8], [2.4, 6], [3.4, 11.6], [3.4, 13], [0.9, 12], [0, 13.6], [-0.9, 12], [-3.4, 13], [-3.4, 11.6], [-2.4, 6], [-11.5, 8.8], [-11.5, 6.5], [-2.2, -5], [-1.3, -10]];
const HELI_TYPES = /^(H\d|EC\d|AS\d|R22|R44|R66|B06|B407|B412|B429|S76|S92|A109|A119|A139|A169|A189|EH10|NH90|UH|AH|CH|MI\d|KA\d|H500|MD\d0|EXPL|BK17|B505|AW)/i;
const FIGHTER_TYPES = /^(F\d|FA18|EF2K|EUFI|RFAL|GRIF|SU\d|MIG|J\d\d|JF17|T38|T7|HAWK|M346|L39|A10|TOR|HAR|F35|F22|F16|F15)/i;

export function planeKind(a) {
  const c = (a.category || '').toUpperCase(), t = (a.type || '').toUpperCase();
  if (c === 'A7' || HELI_TYPES.test(t)) return 'heli';
  if (c === 'B2') return 'balloon';
  if (c === 'A6' || (a.military && FIGHTER_TYPES.test(t))) return 'fighter';
  if (c === 'A5' || /^(B74|B77|B78|A33|A34|A35|A38|A124|AN22|AN12|IL76|B52|K35|KC10|E3[TC]F|MD11|DC10)/.test(t) || /^(C5M?|C17|E6)$/.test(t)) return 'heavy';
  if (c === 'A1' || c === 'A2' || c === 'B1' || c === 'B4' || /^(C1\d\d|C2\d\d|PA\d|SR2|DA4|BE\d|P28|C82|DHC|PC12|PC6|TBM|AT7|AT4|DH8|B190|C208|C30)/.test(t)) return 'prop';
  return 'jet';
}

function poly(ctx, pts, s) { ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo(x * s, y * s) : ctx.moveTo(x * s, y * s))); ctx.closePath(); }

export function drawAircraftIcon(ctx, x, y, headingDeg, a, color, size = 16, alpha = 1) {
  const kind = planeKind(a), s = size / 32;
  ctx.save(); ctx.translate(x, y); ctx.rotate(((headingDeg || 0) * Math.PI) / 180); ctx.globalAlpha = alpha;
  ctx.fillStyle = color; ctx.strokeStyle = 'rgba(0,0,0,0.75)'; ctx.lineWidth = 1;
  if (kind === 'heli') {
    ctx.beginPath(); ctx.arc(0, -2 * s, 13 * s, 0, Math.PI * 2); ctx.strokeStyle = color; ctx.globalAlpha = alpha * 0.45; ctx.stroke(); ctx.globalAlpha = alpha;
    ctx.beginPath(); ctx.ellipse(0, -2 * s, 3.6 * s, 6.5 * s, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillRect(-0.9 * s, 3 * s, 1.8 * s, 12 * s); ctx.fillRect(-3.5 * s, 13.5 * s, 7 * s, 1.6 * s);
  } else if (kind === 'balloon') {
    ctx.beginPath(); ctx.arc(0, 0, 6 * s + 2, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  } else {
    poly(ctx, kind === 'heavy' ? HEAVY : kind === 'prop' ? PROP : kind === 'fighter' ? FIGHTER : JET, s); ctx.fill(); ctx.stroke();
    if (kind === 'heavy') { ctx.fillStyle = 'rgba(0,0,0,0.55)'; for (const ex of [-10, -6, 6, 10]) ctx.fillRect(ex * s - 0.8 * s, 1.6 * s, 1.6 * s, 3 * s); }
  }
  ctx.restore();
}
