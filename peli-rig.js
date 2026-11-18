
/* Peli 骨架运行时 · peli-rig.js
 *
 * 一只 Peli = rig.py 生成的分层 SVG + 本文件。所有动作都由 pose(state, t) 这一个纯函数给出目标姿态：
 *   - 导出 SVG / Petdex 精灵图时：直接按时间采样 pose（确定性，循环首尾相接）。
 *   - 桌面实时运行时：每帧把当前姿态按「临界阻尼」平滑地追向目标姿态，状态之间自动过渡，不会跳帧；
 *     曲柄角按角速度积分，所以加速 / 刹车 / 换状态时腿和轮子都是连续的。
 * 眼睛：空闲（以及菜单打开）时追踪鼠标；换眼形时先闭眼再睁开，不会生硬切换。
 */
(function (root) {
  'use strict';
  const TAU = Math.PI * 2;
  const THETA0 = 35 * Math.PI / 180;
  const GEAR = 2;                 // 轮子转速 = 曲柄 × 2（导出循环里轮子正好转整数圈）
  const LOOK_MAX = 2.6;           // 视线最大偏移（角色坐标单位）
  const YELLOW = '#F5B841', VIOLET = '#7C6CFF';

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const smooth = x => x * x * (3 - 2 * x);
  const f2 = v => (Math.round(v * 100) / 100);
  /* 关键帧插值：keys = [[u, v], ...]，段内 smoothstep，首尾切线为 0 —— 每段都是「缓入缓出」 */
  function kf(u, keys) {
    if (u <= keys[0][0]) return keys[0][1];
    for (let i = 1; i < keys.length; i++) {
      if (u <= keys[i][0]) {
        const [u0, v0] = keys[i - 1], [u1, v1] = keys[i];
        return v0 + (v1 - v0) * smooth((u - u0) / (u1 - u0));
      }
    }
    return keys[keys.length - 1][1];
  }
  const pulse = x => { x = ((x % 1) + 1) % 1; return Math.sin(Math.PI * x) ** 2; };

  /* ------------------------------------------------------------------ 状态定义
   * D：Petdex 规定的一轮时长（秒）；loop：导出预览 SVG 的循环长度（D 的整数倍）。 */
  const STATES = {
    idle:            { D: 1.10, loop: 3.30 },
    'running-right': { D: 1.06, loop: 2.12 },
    'running-left':  { D: 1.06, loop: 2.12 },
    waving:          { D: 0.70, loop: 1.40 },
    jumping:         { D: 0.84, loop: 1.68 },
    failed:          { D: 1.22, loop: 2.44 },
    waiting:         { D: 1.01, loop: 2.02 },
    running:         { D: 0.82, loop: 2.46 },
    review:          { D: 1.03, loop: 2.06 },
    listening:       { D: 1.20, loop: 2.40 },
  };

  function base() {
    return {
      omega: 0, thetaOsc: 0, bobAmp: 0, lift: 0, sy: 1, rot: 0, flip: 1, lean: 0, breath: 1,
      wing: 0, tuft: 0, pouch: 0, puff: 1, beak: 0, lookX: 0, lookY: 0, eyeOpen: 1, eye: 'open',
      specs: 0, sweat: 0, sweatY: 0, tear: 0, tearY: 0, card: 0, line: -1, dots: [0, 0, 0],
      waves: [0, 0, 0], sparks: 0, speed: 0, speedX: 0, shadow: 1, track: false,
    };
  }

  /* 纯函数：state 在第 t 秒的目标姿态。ctx.live 为真时用于实时运行（事件类状态播放一次后保持末态）。 */
  function pose(state, t, ctx) {
    ctx = ctx || {};
    const p = base();
    const S = STATES[state] || STATES.idle;
    const D = S.D;
    const ph = t / D;                       // 以 D 为一圈的相位
    switch (state) {
      case 'idle': {
        const P = ctx.idlePeriod || S.loop;
        p.breath = 1 + 0.018 * Math.sin(TAU * t / P);
        p.tuft = 4 * Math.sin(TAU * t / P);
        p.lean = 0.8 * Math.sin(TAU * t / P + 1);
        p.track = true;
        if (!ctx.live) {                    // 导出：眨一次眼；长循环里再左右瞟一眼
          const b = (t % P) / P, bc = (ctx.idlePeriod ? 0.6 : 0.48);
          p.eyeOpen = 1 - 0.92 * Math.max(0, 1 - Math.abs(b - bc) / 0.05);
          if (!ctx.idlePeriod) {
            p.lookX = kf(b, [[0, 0], [0.12, 0], [0.22, -2.2], [0.36, -2.2], [0.44, 0], [0.62, 0], [0.72, 2.2], [0.86, 2.2], [0.96, 0]]);
            p.lookY = kf(b, [[0, 0], [0.22, -0.8], [0.36, -0.8], [0.44, 0], [1, 0]]);
          }
        }
        break;
      }
      case 'running-right':
      case 'running-left': {
        p.omega = 1 / D;
        p.bobAmp = 1.6;
        p.lean = 3;
        p.tuft = -6 - 3 * Math.sin(TAU * ph);
        p.pouch = 3 + 2.5 * Math.sin(2 * TAU * ph + 0.9);      // 喉囊比身体晚半拍晃动（跟随动作）
        p.lookX = 1.6;
        p.speed = 1; p.speedX = -6 * ((2 * ph) % 1);
        p.flip = state === 'running-left' ? -1 : 1;
        break;
      }
      case 'running': {
        p.omega = 1 / D;
        p.bobAmp = 2.2;
        p.lean = 6;
        p.tuft = -10 - 2 * Math.sin(TAU * ph);
        p.eye = 'focus';
        p.pouch = 2 + 3 * Math.sin(2 * TAU * ph + 0.9);
        const s = (t % (3 * D)) / (3 * D);                    // 每 3 圈滴一滴汗
        p.sweat = kf(s, [[0, 0], [0.08, 1], [0.5, 1], [0.62, 0], [1, 0]]);
        p.sweatY = kf(s, [[0, 0], [0.62, 9], [1, 9]]);
        p.speed = 1; p.speedX = -6 * ((3 * ph) % 1);
        break;
      }
      case 'waving': {
        const w = Math.sin(TAU * ph);
        p.wing = 62 + 15 * w;
        p.eye = 'happy';
        p.pouch = 11 + 8 * Math.sin(TAU * ph + 0.7);
        p.beak = p.pouch / 4;
        p.tuft = 6 * w;
        p.lean = -2 + 1.6 * w;
        p.breath = 1 + 0.02 * Math.sin(2 * TAU * ph);
        break;
      }
      case 'jumping': {
        const u = ctx.live && t > 2 * D ? 1 : (ph % 1);
        p.lift = u > 0.2 && u < 0.82 ? -36 * (1 - ((u - 0.51) / 0.31) ** 2) : 0;
        p.sy = kf(u, [[0, 1], [0.2, 0.87], [0.3, 1.1], [0.5, 1.0], [0.8, 1.0], [0.88, 0.89], [1, 1]]);
        p.wing = kf(u, [[0, 0], [0.22, 0], [0.4, 62], [0.66, 62], [0.86, 0], [1, 0]]);
        p.eye = u < 0.16 ? 'open' : (u > 0.4 && u < 0.62 ? 'sparkle' : 'happy');
        p.pouch = kf(u, [[0, 0], [0.3, 14], [0.7, 14], [1, 6]]);
        p.sparks = kf(u, [[0, 0], [0.38, 0], [0.5, 1], [0.7, 1], [0.84, 0], [1, 0]]);
        p.shadow = 1 + p.lift / 70;
        p.tuft = kf(u, [[0, 0], [0.3, -10], [0.6, 8], [0.9, -4], [1, 0]]);
        break;
      }
      case 'failed': {
        let u = ph;
        if (ctx.live || ctx.hold) u = Math.min(u, 1); else u = u % 1;
        p.rot = kf(u, [[0, 0], [0.12, 11], [0.28, 16], [0.46, -4], [0.58, 1.2], [0.66, 0], [1, 0]]);
        p.eye = u < 0.14 ? 'wide' : (u < 0.56 ? 'x' : 'sad');
        p.pouch = kf(u, [[0, 0], [0.12, 18], [0.4, 18], [0.6, -3], [1, -3]]);
        p.lean = kf(u, [[0, 0], [0.56, 0], [0.72, -5], [1, -4]]);
        p.breath = kf(u, [[0, 1], [0.56, 1], [0.7, 0.93], [1, 0.95]]);
        p.lookY = kf(u, [[0, 0], [0.6, 0], [0.8, 1.2], [1, 1.2]]);
        const tc = ctx.live ? ((t - 0.75 * D) % 1.6) / 1.6 : clamp((u - 0.6) / 0.4, 0, 1);
        p.tear = t > 0.7 * D ? kf(tc, [[0, 0], [0.12, 1], [0.7, 1], [1, 0]]) : 0;
        p.tearY = kf(tc, [[0, 0], [1, 9]]);
        break;
      }
      case 'waiting': {
        p.thetaOsc = 0.38 * Math.sin(TAU * ph);                 // 脚尖轻点踏板
        p.lean = -2 + 2.4 * Math.sin(TAU * ph);
        p.tuft = 5 * Math.sin(TAU * ph + 0.6);
        p.lookX = -1.2; p.lookY = -2.2; p.track = true;
        p.pouch = 4;
        p.dots = [0, 1, 2].map(i => 0.25 + 0.75 * pulse(ph - i * 0.2));
        break;
      }
      case 'review': {
        const u = ph % 1;
        p.specs = 1; p.card = 1;
        p.lookX = 1.8;
        p.lookY = kf(u, [[0, -2.2], [0.78, 1.4], [0.92, 1.4], [1, -2.2]]);
        p.line = Math.min(3, Math.floor(u * 4.6));
        p.lean = 4 + kf(u, [[0, 0], [0.78, 0], [0.86, 3], [0.96, 0], [1, 0]]);
        p.tuft = 3;
        break;
      }
      case 'listening': {
        const lv = 0.5 + 0.5 * Math.sin(TAU * ph * 2) * Math.sin(TAU * ph * 0.5 + 0.7);
        p.puff = 1 + 0.16 * lv;
        p.lookX = 0.8; p.lookY = -2.4;
        p.lean = -2;
        p.tuft = 4 * Math.sin(TAU * ph);
        p.waves = [0, 1, 2].map(i => pulse(ph * 2 - i * 0.22));
        break;
      }
    }
    // 导出时由时间直接给出曲柄角；实时运行时由积分给出（见 update）
    p.theta = THETA0 + TAU * p.omega * t + p.thetaOsc;
    p.wheel = GEAR * TAU * p.omega * t;
    return p;
  }

  /* ------------------------------------------------------------------ 渲染 */
  function legIK(hip, foot, l1, l2) {
    const dx = foot[0] - hip[0], dy = foot[1] - hip[1];
    const d0 = Math.hypot(dx, dy), d = Math.min(d0, l1 + l2 - 1e-6);
    const a = (l1 * l1 - l2 * l2 + d * d) / (2 * d), h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
    const ux = dx / d0, uy = dy / d0, mx = hip[0] + a * ux, my = hip[1] + a * uy;
    const k1 = [mx - h * uy, my + h * ux], k2 = [mx + h * uy, my - h * ux];
    return k1[0] >= k2[0] ? k1 : k2;
  }

  class PeliRig {
    constructor(svg, geo, opts) {
      this.svg = svg; this.G = geo; this.opts = opts || {};
      const q = s => svg.querySelector(s), qa = s => Array.from(svg.querySelectorAll(s));
      this.el = {
        shadow: q('.pr-shadow'), flip: q('.pr-flip'), root: q('.pr-root'), upper: q('.pr-upper'),
        legF: q('.pr-legF'), legN: q('.pr-legN'), crank: q('.pr-crank'), wR: q('.pr-wR'), wF: q('.pr-wF'),
        hubs: qa('.pr-hub'), tuft: q('.pr-tuft'), wing: q('.pr-wing'), pouch: q('.pr-pouch'), beak: q('.pr-beak'),
        eyes: q('.pr-eyes'), eyeAnchor: q('.pr-eyeAnchor'), eyeKinds: qa('.pr-eyes [data-eye]'),
        specs: q('.pr-specs'), sweat: q('.pr-sweat'), tear: q('.pr-tear'), card: q('.pr-card'), lines: qa('.pr-line'),
        dots: qa('.pr-dot'), waves: qa('.pr-wave'), sparks: q('.pr-sparks'), speed: q('.pr-speed'),
      };
      this.state = 'idle'; this.t = 0;
      this.cur = pose('idle', 0, { live: true });
      this.thetaInt = 0; this.wheelInt = 0;
      this.eyeShown = 'open'; this.swap = 0;
      this.blinkAt = 2.5; this.blinkT = -1;
      this.pointer = null; this.pointerT = -99; this.now = 0;
      this.reduce = !!this.opts.reducedMotion;
      this.apply(this.cur, THETA0, 0);
    }

    setState(s) { if (STATES[s] && s !== this.state) { this.state = s; this.t = 0; } else if (STATES[s]) { this.t = 0; } }
    lookAt(x, y) { this.pointer = [x, y]; this.pointerT = this.now; }
    clearLook() { this.pointer = null; }

    /* 导出用：确定性采样 */
    sample(state, t, ctx) {
      const p = pose(state, t, ctx);
      this.eyeShown = p.eye;
      this.apply(p, p.theta, p.wheel);
    }

    /* 实时：dt 秒 */
    update(dt) {
      dt = Math.min(dt, 1 / 20);
      this.now += dt; this.t += dt;
      const tgt = pose(this.state, this.reduce ? 0 : this.t, { live: true });
      const cur = this.cur;

      // 视线：空闲 / 等待 / 菜单打开时追踪鼠标
      const tracking = !this.opts.noTrack && (tgt.track || this.opts.forceTrack) && this.pointer && this.now - this.pointerT < 4;
      if (tracking) {
        const r = this.el.eyeAnchor.getBoundingClientRect();
        const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        let dx = this.pointer[0] - cx, dy = this.pointer[1] - cy;
        const dist = Math.hypot(dx, dy) || 1, m = Math.min(1, dist / 140);
        let lx = dx / dist * m * LOOK_MAX, ly = dy / dist * m * LOOK_MAX;
        if (cur.flip < 0) lx = -lx;
        tgt.lookX = lx; tgt.lookY = ly;
        tgt.lean += clamp(dy / 60, -3, 3) * (this.state === 'idle' ? 1 : 0.4);
      } else if (this.state === 'idle' && !this.reduce) {
        // 鼠标不动时，偶尔自己四处看看
        const w = this.now * 0.35;
        tgt.lookX = 1.4 * Math.sin(w * 1.3) * Math.max(0, Math.sin(w * 0.7));
        tgt.lookY = -0.6 * Math.max(0, Math.sin(w * 0.9 + 1));
      }

      // 空闲随机眨眼
      if (this.state === 'idle' || this.state === 'waiting' || this.state === 'listening') {
        if (this.now > this.blinkAt) { this.blinkT = 0; this.blinkAt = this.now + 2.2 + Math.random() * 3.2; }
      }
      if (this.blinkT >= 0) {
        this.blinkT += dt;
        const b = this.blinkT / 0.17;
        tgt.eyeOpen = Math.min(tgt.eyeOpen, b < 1 ? 1 - 0.92 * Math.sin(Math.PI * b) : 1);
        if (b >= 1) this.blinkT = -1;
      }

      // 换眼形：先闭、换、再睁（总 0.14s）
      if (tgt.eye !== this.eyeShown && this.swap <= 0) this.swap = 0.14;
      let eyeScale = tgt.eyeOpen;
      if (this.swap > 0) {
        this.swap -= dt;
        const k = 1 - this.swap / 0.14;
        if (k >= 0.5) this.eyeShown = tgt.eye;
        eyeScale = Math.min(eyeScale, 0.15 + 0.85 * Math.abs(1 - 2 * k));
      }

      // 临界阻尼追踪：rate 越大越跟手
      const k = (rate) => this.reduce ? 1 : 1 - Math.exp(-rate * dt);
      const fast = k(22), mid = k(14), slow = k(8);
      const mix = (name, a) => { cur[name] += (tgt[name] - cur[name]) * a; };
      ['lift', 'sy', 'rot', 'wing', 'pouch', 'puff', 'beak'].forEach(n => mix(n, fast));
      ['lean', 'breath', 'tuft', 'lookX', 'lookY', 'bobAmp', 'thetaOsc', 'speedX', 'sweatY', 'tearY', 'shadow'].forEach(n => mix(n, mid));
      ['specs', 'sweat', 'tear', 'card', 'sparks', 'speed'].forEach(n => mix(n, mid));
      mix('omega', slow);
      mix('flip', k(11));
      for (let i = 0; i < 3; i++) {
        cur.dots[i] += (tgt.dots[i] - cur.dots[i]) * mid;
        cur.waves[i] += (tgt.waves[i] - cur.waves[i]) * mid;
      }
      cur.line = tgt.line; cur.eyeOpen = eyeScale;

      // 曲柄 / 轮子：角速度积分
      this.thetaInt += TAU * cur.omega * dt;
      this.wheelInt += GEAR * TAU * cur.omega * dt;
      this.apply(cur, THETA0 + this.thetaInt + cur.thetaOsc, this.wheelInt);
    }

    apply(p, theta, wheel) {
      const G = this.G, E = this.el, at = (el, v) => el && el.setAttribute('transform', v);
      const [hx0, hy0] = G.HIP, [cx, cy] = G.CRANK, R = G.CRANK_R;
      const bob = p.bobAmp * (1 - Math.cos(2 * theta)) / 2;
      const ped = a => [cx + R * Math.cos(a), cy + R * Math.sin(a)];
      const leg = (hip, foot) => {
        const kn = legIK(hip, foot, G.THIGH, G.SHIN);
        return `M${f2(hip[0])} ${f2(hip[1])} L${f2(kn[0])} ${f2(kn[1])} L${f2(foot[0])} ${f2(foot[1])} h${G.FOOT}`;
      };
      const pN = ped(theta), pF = ped(theta + Math.PI);
      E.legN.setAttribute('d', leg([hx0, hy0 + bob], pN));
      E.legF.setAttribute('d', leg([hx0 - 4, hy0 + bob], pF));
      E.crank.setAttribute('d', `M${f2(pF[0])} ${f2(pF[1])} L${f2(pN[0])} ${f2(pN[1])}`);
      const wd = f2(wheel * 180 / Math.PI);
      at(E.wR, `rotate(${wd} ${G.REAR[0]} ${G.REAR[1]})`);
      at(E.wF, `rotate(${wd} ${G.FRONT[0]} ${G.FRONT[1]})`);
      const hubOp = f2(clamp(Math.abs(p.omega) * 1.4, 0, 1));
      E.hubs.forEach(h => h.setAttribute('opacity', hubOp));

      const fl = Math.abs(p.flip) < 0.05 ? (p.flip < 0 ? -0.05 : 0.05) : p.flip;
      at(E.flip, `translate(81 0) scale(${f2(fl)} 1) translate(-81 0)`);
      const sy = p.sy, sx = 2 - sy;
      at(E.root, `translate(${f2(-0.9 * Math.max(0, p.rot))} ${f2(p.lift)}) rotate(${f2(p.rot)} 138 121) translate(80 121) scale(${f2(sx)} ${f2(sy)}) translate(-80 -121)`);
      at(E.shadow, `translate(81 122.6) scale(${f2(p.shadow * sx)} 1) translate(-81 -122.6)`);
      E.shadow.setAttribute('opacity', f2(0.18 * p.shadow));
      const by = G.BODY[1] + G.BODY_R, bx = G.BODY[0];
      at(E.upper, `translate(0 ${f2(bob)}) rotate(${f2(p.lean)} ${bx} ${by}) translate(${bx} ${by}) scale(${f2(2 - p.breath)} ${f2(p.breath)}) translate(${-bx} ${-by})`);
      if (E.tuft) at(E.tuft, `rotate(${f2(p.tuft)} 68 27)`);
      at(E.wing, `rotate(${f2(p.wing)} 66 60)`);
      E.wing.setAttribute('opacity', f2(clamp((Math.abs(p.wing) - 4) / 22, 0, 1)));   // 静止时藏起，抬到 ~26° 时完全显现
      const [hx, hy] = G.HINGE;
      const puy = 1 + (p.puff - 1) * 0.8;
      at(E.pouch, `rotate(${f2(p.pouch)} ${hx} ${hy}) translate(${hx} ${hy}) scale(${f2(p.puff)} ${f2(puy)}) translate(${-hx} ${-hy})`);
      at(E.beak, `rotate(${f2(-p.beak)} ${hx} ${hy})`);
      const [ex, ey] = G.EYE;
      at(E.eyes, `translate(${f2(p.lookX)} ${f2(p.lookY)}) translate(${ex} ${ey}) scale(1 ${f2(clamp(p.eyeOpen, 0.08, 1))}) translate(${-ex} ${-ey})`);
      const shown = this.eyeShown;
      E.eyeKinds.forEach(g => { g.style.display = g.dataset.eye === shown ? '' : 'none'; });
      E.specs.setAttribute('opacity', f2(p.specs));
      E.sweat.setAttribute('opacity', f2(p.sweat)); at(E.sweat, `translate(0 ${f2(p.sweatY)})`);
      E.tear.setAttribute('opacity', f2(p.tear)); at(E.tear, `translate(0 ${f2(p.tearY)})`);
      E.card.setAttribute('opacity', f2(p.card));
      E.lines.forEach((l, i) => l.setAttribute('fill', i === p.line ? YELLOW : VIOLET));
      E.dots.forEach((d, i) => { d.setAttribute('opacity', f2(p.dots[i])); at(d, `translate(0 ${f2(-2 * p.dots[i])})`); });
      E.waves.forEach((w, i) => w.setAttribute('opacity', f2(p.waves[i])));
      E.sparks.setAttribute('opacity', f2(p.sparks));
      at(E.sparks, `translate(81 30) scale(${f2(0.6 + 0.4 * p.sparks)}) translate(-81 -30)`);
      E.speed.setAttribute('opacity', f2(p.speed)); at(E.speed, `translate(${f2(p.speedX)} 0)`);
    }

    /* 导出：当前画面的精简 SVG 片段（去掉隐藏的眼形和透明图层） */
    snapshot() {
      const g = this.svg.querySelector('.peli-rig').cloneNode(true);
      g.querySelectorAll('[style]').forEach(n => {
        if (n.style.display === 'none') n.remove(); else n.removeAttribute('style');
      });
      g.querySelectorAll('[opacity="0"]').forEach(n => n.remove());
      g.querySelectorAll('[class]').forEach(n => n.removeAttribute('class'));
      g.querySelectorAll('[data-eye],[data-i]').forEach(n => { n.removeAttribute('data-eye'); n.removeAttribute('data-i'); });
      g.removeAttribute('class');
      return g.outerHTML;
    }
  }

  PeliRig.STATES = STATES;
  PeliRig.pose = pose;
  root.PeliRig = PeliRig;
})(typeof window !== 'undefined' ? window : globalThis);

