// AlfaX TecH bot for battle.training Armor Season 3.
// BFS distance fields to objectives (precomputed in hello), focus fire on the
// weakest contact, lead aiming, range keeping, scouts cap flanks.
const FP = 65536, FULL = 4096;
let rules, map, side, fields = [], objectives0 = [], lastSeen = new Map(), spawn = null;

function dist(ax, ay, bx, by) { return Math.hypot(bx - ax, by - ay); }
function angleTo(ax, ay, bx, by) { return Math.round((Math.atan2(by - ay, bx - ax) / (2 * Math.PI)) * FULL) & (FULL - 1); }
function angDiff(a, b) { let d = (b - a) & (FULL - 1); return d > FULL / 2 ? d - FULL : d; }
function tilePass(tx, ty) {
  if (tx < 0 || ty < 0 || tx >= map.width || ty >= map.height) return false;
  return (rules.terrainSpeed[map.terrain[ty * map.width + tx]] ?? 0) > 0;
}
function bfsField(gx, gy) {
  const W = map.width, H = map.height, f = new Float32Array(W * H).fill(1e9);
  const q = [];
  // seed goal tile; if impassable, seed nearest passable ring
  for (let r = 0; r < 6 && q.length === 0; r++)
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++)
      if (tilePass(gx + dx, gy + dy)) { const i = (gy + dy) * W + gx + dx; if (f[i] > 0) { f[i] = 0; q.push(i); } }
  for (let head = 0; head < q.length; head++) {
    const i = q[head], x = i % W, y = (i / W) | 0, d = f[i] + 1;
    if (x + 1 < W && f[i + 1] > d && tilePass(x + 1, y)) { f[i + 1] = d; q.push(i + 1); }
    if (x > 0 && f[i - 1] > d && tilePass(x - 1, y)) { f[i - 1] = d; q.push(i - 1); }
    if (y + 1 < H && f[i + W] > d && tilePass(x, y + 1)) { f[i + W] = d; q.push(i + W); }
    if (y > 0 && f[i - W] > d && tilePass(x, y - 1)) { f[i - W] = d; q.push(i - W); }
  }
  return f;
}
// heading (angle units) to follow field downhill from (x,y), lookahead tiles
function fieldHeading(f, x, y) {
  const W = map.width, tx = Math.floor(x / FP), ty = Math.floor(y / FP);
  let best = null, bv = 1e18;
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
    if (!dx && !dy) continue;
    const nx = tx + dx, ny = ty + dy;
    if (!tilePass(nx, ny)) continue;
    // straight line to candidate must stay passable (no corner cutting)
    let clear = true;
    const steps = Math.max(Math.abs(dx), Math.abs(dy)) * 2;
    for (let s = 1; s <= steps; s++)
      if (!tilePass(Math.round(tx + dx * s / steps), Math.round(ty + dy * s / steps))) { clear = false; break; }
    if (!clear) continue;
    const v = f[ny * W + nx] + Math.hypot(dx, dy) * 0.9;
    if (v < bv) { bv = v; best = [nx, ny]; }
  }
  if (!best) return null;
  return angleTo(x, y, best[0] * FP + FP / 2, best[1] * FP + FP / 2);
}
function steerTo(order, u, want, spec, throttle) {
  const d = angDiff(u.heading, want);
  order.steer = Math.max(-FP, Math.min(FP, Math.round((d / spec.turnRate) * FP)));
  order.throttle = Math.abs(d) > 700 ? Math.round(FP * 0.25) : throttle;
  if (u.blocked) { order.throttle = -Math.round(FP * 0.6); order.steer = FP; }
}

globalThis.controller = {
  draft(h) {
    const d = h.draft; if (!d) return undefined;
    const pick = ["mbt", "mbt", "artillery"];
    const cost = pick.reduce((c, k) => c + (d.costs[k] ?? 99), 0);
    return cost <= d.budget && pick.every(k => d.roster.includes(k)) ? pick : undefined;
  },
  hello(h) {
    rules = h.rules; map = h.map; side = h.side;
    objectives0 = h.objectives || [];
    fields = objectives0.map(o => bfsField(Math.floor(o.x / FP), Math.floor(o.y / FP)));
    spawn = map.spawns ? map.spawns[side] : null;
    lastSeen = new Map();
  },
  tick(o) {
    for (const c of o.contacts) lastSeen.set(c.id, { x: c.x, y: c.y, tick: o.tick, kind: c.kind });
    // focus target: weakest contact, prefer ones our mbts can reach
    let focus = null, fs = 1e18;
    for (const c of o.contacts) {
      const s = c.hpFrac / FP * 100 + (c.kind === "drone" ? 40 : 0);
      if (s < fs) { fs = s; focus = c; }
    }
    const units = [];
    let scoutIdx = 0, mbtIdx = 0;
    const behind = o.score && o.score[side] < o.score[1 - side];
    for (const u of o.units) {
      if (!u.alive) continue;
      const spec = rules.units[u.kind];
      const order = { id: u.id };
      const isScout = u.kind === "scout";
      if (isScout) scoutIdx++;
      // nearest enemy to this unit
      let near = null, nd = Infinity;
      for (const c of o.contacts) { const d = dist(u.x, u.y, c.x, c.y); if (d < nd) { nd = d; near = c; } }
      const target = focus || near;
      const td = target ? dist(u.x, u.y, target.x, target.y) : Infinity;

      // --- movement goal ---
      let want = null, throttle = FP;
      const dodge = (o.incoming || []).find(s => dist(u.x, u.y, s.x, s.y) < 3.2 * FP && s.ticks < 30);
      if (dodge && o.canMove) {
        want = angleTo(dodge.x, dodge.y, u.x, u.y) + 1024; // perpendicular-ish away
      } else if (isScout) {
        // flee stronger enemy close by
        if (near && nd < 11 * FP && near.kind !== "scout" && near.kind !== "drone") {
          want = angleTo(near.x, near.y, u.x, u.y);
        } else {
          // cap: nearest objective not held by us; second scout takes next
          const cands = (o.objectives || []).map((ob, i) => ({ ob, i, d: dist(u.x, u.y, ob.x, ob.y) }))
            .filter(e => !(e.ob.owner === side && e.ob.state === "held"))
            .sort((a, b) => a.d - b.d);
          const pick = cands[Math.min(scoutIdx - 1, Math.max(0, cands.length - 1))];
          if (pick && pick.d > (pick.ob.radius || 3 * FP) * 0.7) want = fieldHeading(fields[pick.i], u.x, u.y);
          else if (target && td > 15 * FP) want = angleTo(u.x, u.y, target.x, target.y);
          else if (target && td < 11 * FP) want = angleTo(target.x, target.y, u.x, u.y);
        }
      } else if (u.kind === "artillery" || u.kind === "missile") {
        if (near && nd < 16 * FP) want = angleTo(near.x, near.y, u.x, u.y);
        else if (target && td > 42 * FP) want = angleTo(u.x, u.y, target.x, target.y);
        else if (!target) {
          const cands = (o.objectives || []).map((ob, i) => ({ ob, i })).sort((a, b) => b.ob.weight - a.ob.weight);
          if (cands.length && dist(u.x, u.y, cands[0].ob.x, cands[0].ob.y) > 26 * FP)
            want = fieldHeading(fields[cands[0].i], u.x, u.y);
        }
      } else {
        mbtIdx++;
        // first mbt caps: sit inside the best objective radius and fight from there;
        // both cap when behind on score. Second mbt engages at range.
        const capper = mbtIdx === 1 || behind;
        const objs = (o.objectives || []).map((ob, i) => ({ ob, i, d: dist(u.x, u.y, ob.x, ob.y) }))
          .sort((a, b) => (b.ob.weight / (1 + b.d / FP)) - (a.ob.weight / (1 + a.d / FP)));
        if (capper && objs.length && objs[0].d > (objs[0].ob.radius || 3 * FP) * 0.55 &&
            (behind || !target || td > 20 * FP || !(objs[0].ob.owner === side))) {
          want = fieldHeading(fields[objs[0].i], u.x, u.y);
        } else if (target && td < 34 * FP) {
          if (td > 24 * FP) want = angleTo(u.x, u.y, target.x, target.y);
          else if (td < 13 * FP) want = angleTo(target.x, target.y, u.x, u.y);
          else if (u.reload > 12) { // reposition slowly toward objective while reloading
            const cands = (o.objectives || []).map((ob, i) => ({ ob, i })).sort((a, b) => b.ob.weight - a.ob.weight);
            if (cands.length) want = fieldHeading(fields[cands[0].i], u.x, u.y);
            throttle = Math.round(FP * 0.5);
          } // else hold still: zero dispersion when gun ready
        } else {
          const cands = (o.objectives || []).map((ob, i) => ({ ob, i, d: dist(u.x, u.y, ob.x, ob.y) }))
            .filter(e => !(e.ob.owner === side && e.ob.state === "held"))
            .sort((a, b) => (b.ob.weight / (1 + b.d / FP)) - (a.ob.weight / (1 + a.d / FP)));
          if (cands.length && cands[0].d > (cands[0].ob.radius || 3 * FP) * 0.7)
            want = fieldHeading(fields[cands[0].i], u.x, u.y);
          else if (!cands.length) {
            // all held: hunt last seen
            let ls = null;
            for (const v of lastSeen.values()) if (o.tick - v.tick < 400) ls = v;
            if (ls && dist(u.x, u.y, ls.x, ls.y) > 8 * FP) want = angleTo(u.x, u.y, ls.x, ls.y);
          }
        }
      }
      if (want !== null && o.canMove) steerTo(order, u, want & (FULL - 1), spec, throttle);

      // --- weapons: lead aim at focus (or nearest in range) ---
      let shoot = null;
      if (target && td <= spec.gun.maxRange) shoot = target;
      else if (near && nd <= spec.gun.maxRange) shoot = near;
      if (shoot && spec.gun.mode === "direct") {
        const sd = dist(u.x, u.y, shoot.x, shoot.y);
        const shell = spec.gun.shellSpeed || FP * 2;
        const tFly = sd / Math.max(1, shell);
        const rad = (shoot.heading / FULL) * 2 * Math.PI;
        const px = Math.round(shoot.x + Math.cos(rad) * shoot.speed * tFly);
        const py = Math.round(shoot.y + Math.sin(rad) * shoot.speed * tFly);
        order.aimAt = [px, py];
        const aimed = Math.abs(angDiff(u.turret, angleTo(u.x, u.y, px, py))) <= spec.gun.aimTolerance;
        // friendly lane check (s3 friendly fire)
        let laneClear = true;
        for (const a of o.units) {
          if (!a.alive || a.id === u.id || a.kind === "drone") continue;
          const vx = px - u.x, vy = py - u.y, L2 = vx * vx + vy * vy || 1;
          let t = ((a.x - u.x) * vx + (a.y - u.y) * vy) / L2;
          if (t > 0.05 && t < 0.95) {
            const cx = u.x + vx * t, cy = u.y + vy * t;
            if (dist(a.x, a.y, cx, cy) < 1.3 * FP) { laneClear = false; break; }
          }
        }
        if (u.reload === 0 && aimed && laneClear && (u.ammo === -1 || u.ammo > 0)) order.fire = true;
      } else if (shoot && spec.gun.mode === "indirect") {
        const sd = dist(u.x, u.y, shoot.x, shoot.y);
        const tFly = 40 + sd / FP; // 2s + 0.05s/tile, in ticks
        const rad = (shoot.heading / FULL) * 2 * Math.PI;
        const px = Math.round(shoot.x + Math.cos(rad) * shoot.speed * tFly);
        const py = Math.round(shoot.y + Math.sin(rad) * shoot.speed * tFly);
        let splashClear = true;
        for (const a of o.units) if (a.alive && a.kind !== "drone" && dist(a.x, a.y, px, py) < 4.5 * FP) splashClear = false;
        if (u.reload === 0 && splashClear && sd >= spec.gun.minRange && sd <= spec.gun.maxRange && u.ammo > 0)
          order.fire = [px, py];
      } else if (target && spec.gun.mode === "lock") {
        order.target = target.id;
        if (u.reload === 0 && td >= spec.gun.minRange && td <= spec.gun.maxRange && u.ammo > 0 &&
            (u.lockTicks || 0) >= (spec.gun.lockTicks || 40)) order.fire = true;
      }
      units.push(order);
    }
    return { units };
  },
};
