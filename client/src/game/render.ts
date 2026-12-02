/**
 * Draws a GameEngine frame. World coordinates throughout; the caller sets the
 * world→backing-store transform (HiDPI) before calling.
 */
import { BackgroundScroller } from "@/lib/BackgroundScroller";
import { HazeLayer } from "@/lib/HazeLayer";
import { drawEarthBackground } from "@/lib/drawEarthBackground";
import { SpriteCache, blit, drawCarrotFace, drawRabbit, type PowerupType } from "./art";
import { ATTRACT_FADE_THRESHOLD, COUNTDOWN_MS, type GameEngine } from "./engine";
import { BOSS_SURVIVE_S, type ParticleKind, type TierTheme } from "./tiers";

/** The giant carrot's bottom edge (#EA580C under its 18% bottom shade). */
export const CARROT_BOTTOM_COLOR = "#C0480A";

const CROSSFADE_S = 2;

type Ambient = { x: number; y: number; vx: number; vy: number; size: number; phase: number; spin: number; hue: number };

/** Theme particles drifting over the background (leaves, snow, rain, stars and fireflies). Visual only. */
class AmbientParticles {
  kind: ParticleKind = "none";
  private items: Ambient[] = [];
  private seed = 1;
  private rand() {
    this.seed = (this.seed * 16807) % 2147483647;
    return this.seed / 2147483647;
  }
  reset(kind: ParticleKind, W: number, H: number, quality: number) {
    this.kind = kind;
    const base = { none: 0, leaves: 18, snow: 55, rain: 70, stars: 70 }[kind];
    const n = quality === 2 ? Math.round(base / 2) : base;
    this.items = Array.from({ length: n }, () => this.spawn(W, H, true));
  }
  private spawn(W: number, H: number, anywhere: boolean): Ambient {
    const r = () => this.rand();
    const y = anywhere ? r() * H : -10;
    switch (this.kind) {
      case "leaves":
        return { x: r() * W, y, vx: 20 + r() * 40, vy: 40 + r() * 40, size: 4 + r() * 4, phase: r() * 6, spin: 1 + r() * 2, hue: 18 + r() * 30 };
      case "snow":
        return { x: r() * W, y, vx: 0, vy: 30 + r() * 50, size: 1.2 + r() * 2.2, phase: r() * 6, spin: 0.6 + r(), hue: 0 };
      case "rain":
        return { x: r() * W, y, vx: -90, vy: 700 + r() * 300, size: 10 + r() * 10, phase: 0, spin: 0, hue: 0 };
      default: // stars (first 60 are fixed twinkles; the rest fireflies)
        return { x: r() * W, y: r() * H, vx: (r() - 0.5) * 20, vy: (r() - 0.5) * 20, size: 0.8 + r() * 1.6, phase: r() * 6, spin: 1 + r() * 2, hue: r() };
    }
  }
  update(dt: number, W: number, H: number, windVx: number) {
    if (this.kind === "none") return;
    this.items.forEach((a, i) => {
      if (this.kind === "stars") {
        if (a.hue > 0.85) {
          a.x += (a.vx + Math.sin(a.phase + a.y * 0.02) * 10) * dt;
          a.y += a.vy * dt;
          if (a.x < 0 || a.x > W) a.vx = -a.vx;
          if (a.y < 0 || a.y > H) a.vy = -a.vy;
        }
        return;
      }
      a.phase += a.spin * dt;
      a.x += (a.vx + windVx + (this.kind === "snow" ? Math.sin(a.phase) * 18 : 0)) * dt;
      a.y += a.vy * dt;
      if (a.y > H + 20 || a.x < -40 || a.x > W + 40) this.items[i] = { ...this.spawn(W, H, false), x: this.rand() * (W + 80) - 40 };
    });
  }
  draw(ctx: CanvasRenderingContext2D, time: number) {
    switch (this.kind) {
      case "leaves":
        for (const a of this.items) {
          ctx.save();
          ctx.translate(a.x, a.y);
          ctx.rotate(a.phase);
          ctx.fillStyle = `hsla(${a.hue}, 80%, 45%, 0.85)`;
          ctx.beginPath();
          ctx.ellipse(0, 0, a.size, a.size * 0.5, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
        break;
      case "snow":
        ctx.fillStyle = "rgba(255,255,255,0.85)";
        for (const a of this.items) {
          ctx.beginPath();
          ctx.arc(a.x, a.y, a.size, 0, Math.PI * 2);
          ctx.fill();
        }
        break;
      case "rain":
        ctx.strokeStyle = "rgba(200,215,235,0.35)";
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        for (const a of this.items) {
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(a.x - a.vx * 0.02, a.y - a.size);
        }
        ctx.stroke();
        break;
      case "stars":
        for (const a of this.items) {
          const tw = 0.5 + 0.5 * Math.sin(time / 400 * a.spin + a.phase);
          if (a.hue > 0.85) {
            ctx.fillStyle = `rgba(253, 230, 138, ${0.35 + 0.5 * tw})`;
            ctx.beginPath();
            ctx.arc(a.x, a.y, 2.2, 0, Math.PI * 2);
            ctx.fill();
          } else {
            ctx.fillStyle = `rgba(255,255,255,${0.25 + 0.6 * tw})`;
            ctx.fillRect(a.x, a.y, a.size, a.size);
          }
        }
        break;
    }
  }
}

const RIPPLE_PERIOD_MS = 900;
const RIPPLE_MAX_RADIUS_FACTOR = 1.5;
const MAX_HEARTS_BLAST_MS = 1200;

/** 0 = full, 1 = medium (lower DPR), 2 = low (no shimmer, fewer sparkles). */
export type Quality = 0 | 1 | 2;

export class Renderer {
  sprites: SpriteCache;
  scroller: BackgroundScroller | null = null;
  /** Previous tier's background while it crossfades out (elapsed s). */
  private fading: { scroller: BackgroundScroller; t: number } | null = null;
  haze: HazeLayer;
  private ambient = new AmbientParticles();
  private theme: TierTheme | null = null;
  private quality: Quality = 0;
  private carrotBody: { canvas: HTMLCanvasElement; w: number; scale: number } | null = null;
  private W: number;
  private H: number;

  constructor(scale: number, w: number, h: number) {
    this.sprites = new SpriteCache(scale);
    this.haze = new HazeLayer(w, h);
    this.W = w;
    this.H = h;
  }

  setScale(scale: number) {
    if (Math.abs(scale - this.sprites.scale) < 0.01) return;
    this.sprites.dispose();
    this.sprites = new SpriteCache(scale);
    this.carrotBody = null;
  }

  setWorldSize(w: number, h: number) {
    if (w === this.W && h === this.H) return;
    this.W = w;
    this.H = h;
    this.haze.resize(w, h);
    this.scroller?.resize(w, h);
    this.fading?.scroller.resize(w, h);
    this.carrotBody = null;
    if (this.theme) this.ambient.reset(this.theme.particles, w, h, this.quality);
  }

  setScroller(s: BackgroundScroller) {
    s.resize(this.W, this.H);
    this.scroller = s;
  }

  /** Switch to a tier's look. With `crossfade`, the old background fades out over 2 s. */
  setTheme(theme: TierTheme, scroller: BackgroundScroller | null, crossfade: boolean) {
    this.theme = theme;
    this.haze.setTheme(theme.haze.color, theme.haze.far, theme.haze.near, theme.vignette);
    this.ambient.reset(theme.particles, this.W, this.H, this.quality);
    if (!scroller) return;
    scroller.resize(this.W, this.H);
    if (crossfade && this.scroller && this.scroller !== scroller) this.fading = { scroller: this.scroller, t: 0 };
    this.scroller = scroller;
  }

  setQuality(q: Quality) {
    if (q === this.quality) return;
    this.quality = q;
    if (this.theme) this.ambient.reset(this.theme.particles, this.W, this.H, q);
  }

  /** Background, haze and water shimmer. `dtS` drives scrolling (real time; pass 0 to freeze). */
  renderBackground(ctx: CanvasRenderingContext2D, dtS: number, timeMs: number, quality: Quality, windVx = 0) {
    this.setQuality(quality);
    const s = this.scroller;
    const f = this.fading;
    if (f) {
      f.t += dtS;
      f.scroller.update(dtS);
      f.scroller.render(ctx);
      if (f.t >= CROSSFADE_S) this.fading = null;
    }
    if (s) {
      s.update(dtS);
      if (f) ctx.globalAlpha = Math.min(1, f.t / CROSSFADE_S);
      s.render(ctx);
      ctx.globalAlpha = 1;
    } else if (!f) {
      drawEarthBackground(ctx, this.W, this.H, timeMs);
    }
    this.haze.render(ctx, timeMs / 1000);
    if (s && quality < 2) s.renderWaterShimmer(ctx);
    this.ambient.update(dtS, this.W, this.H, windVx);
    this.ambient.draw(ctx, timeMs);
  }

  private getCarrotBody(scale: number) {
    const w = this.W + 40;
    if (this.carrotBody && this.carrotBody.w === w && this.carrotBody.scale === scale) return this.carrotBody.canvas;
    const c = document.createElement("canvas");
    c.width = Math.ceil(w * scale);
    c.height = Math.ceil(120 * scale);
    const g = c.getContext("2d");
    if (g) {
      g.scale(scale, scale);
      const grad = g.createLinearGradient(0, 0, 0, 120);
      grad.addColorStop(0, "#EA580C");
      grad.addColorStop(0.5, "#F97316");
      grad.addColorStop(1, "#EA580C");
      g.fillStyle = grad;
      g.beginPath();
      g.roundRect(0, 0, w, 120, 20);
      g.fill();
      // Soft top highlight + bottom shade for a rounder log
      const shade = g.createLinearGradient(0, 0, 0, 120);
      shade.addColorStop(0, "rgba(255,255,255,0.18)");
      shade.addColorStop(0.25, "rgba(255,255,255,0)");
      shade.addColorStop(0.8, "rgba(0,0,0,0)");
      shade.addColorStop(1, "rgba(0,0,0,0.18)");
      g.fillStyle = shade;
      g.fill();
    }
    this.carrotBody = { canvas: c, w, scale };
    return c;
  }

  renderGame(ctx: CanvasRenderingContext2D, e: GameEngine, quality: Quality) {
    const W = e.W;
    const time = e.time;
    const S = this.sprites;
    const p = e.player;

    // --- Giant carrot (cached body; ridges without shadowBlur) ---
    ctx.save();
    ctx.translate(W / 2, e.giantCarrot.y + 60);
    ctx.drawImage(this.getCarrotBody(S.scale), -W / 2 - 20, -60, W + 40, 120);
    // When it bobs up, carry its bottom edge down to the screen's edge (no strip of ground under it)
    const below = e.H - (e.giantCarrot.y + 120);
    if (below > 0) {
      ctx.fillStyle = CARROT_BOTTOM_COLOR;
      ctx.fillRect(-W / 2 - 20, 58, W + 40, below + 4);
    }
    const rollOffset = (60 - ((time / 5) % 60)) % 60;
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(-W / 2 - 20, -60, W + 40, 120, 20);
    ctx.clip();
    for (let i = -120; i < 120; i += 60) {
      const y = i + rollOffset - 60;
      if (y <= -66 || y >= 66) continue;
      ctx.strokeStyle = "rgba(0,0,0,0.05)";
      ctx.lineWidth = 18;
      ctx.beginPath();
      ctx.moveTo(-W / 2 - 20, y);
      ctx.lineTo(W / 2 + 20, y);
      ctx.stroke();
      ctx.strokeStyle = "rgba(0,0,0,0.08)";
      ctx.lineWidth = 8;
      ctx.stroke();
    }
    ctx.restore();
    // Boss: the carrot flashes red when hit
    if (e.boss && time - e.boss.hitAt < 120) {
      ctx.fillStyle = "rgba(239, 68, 68, 0.45)";
      ctx.beginPath();
      ctx.roundRect(-W / 2 - 20, -60, W + 40, 120, 20);
      ctx.fill();
    }
    drawCarrotFace(ctx, e.giantCarrot.face ?? 0, 0, 0, 58);
    ctx.restore();

    // Boss health bar and survival countdown, just above the carrot
    if (e.boss) {
      const b = e.boss;
      const bw = Math.min(W * 0.7, 420);
      const bx = (W - bw) / 2;
      const by = e.giantCarrot.y - 34;
      ctx.fillStyle = "rgba(17, 24, 39, 0.75)";
      ctx.beginPath();
      ctx.roundRect(bx - 4, by - 18, bw + 8, 34, 8);
      ctx.fill();
      ctx.fillStyle = "rgba(255,255,255,0.15)";
      ctx.fillRect(bx, by, bw, 10);
      const k = b.hp / b.def.hp;
      ctx.fillStyle = k > 0.5 ? "#22c55e" : k > 0.25 ? "#f59e0b" : "#ef4444";
      ctx.fillRect(bx, by, bw * k, 10);
      ctx.font = "13px Bangers, system-ui, sans-serif";
      ctx.textBaseline = "alphabetic";
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "left";
      ctx.fillText(b.def.name.toUpperCase(), bx + 2, by - 4);
      const left = Math.max(0, BOSS_SURVIVE_S - (time - b.start) / 1000);
      ctx.textAlign = "right";
      ctx.fillText(`SURVIVE ${Math.ceil(left)}s`, bx + bw - 2, by - 4);
    }

    // --- Column warnings and lightning ---
    for (const st of e.strikes) {
      const x0 = st.x - st.w / 2;
      if (time < st.warnUntil) {
        const k = 1 - (st.warnUntil - time) / (st.kind === "icicle" ? 900 : 1000);
        const flick = st.kind === "lightning" ? 0.6 + 0.4 * Math.sin(time / 35) : 1;
        ctx.fillStyle = st.kind === "icicle" ? `rgba(165, 243, 252, ${(0.12 + 0.22 * k) * flick})` : `rgba(253, 224, 71, ${(0.1 + 0.25 * k) * flick})`;
        ctx.fillRect(x0, 0, st.w, e.H);
        ctx.strokeStyle = st.kind === "icicle" ? `rgba(14, 116, 144, ${0.4 + 0.4 * k})` : `rgba(202, 138, 4, ${0.4 + 0.4 * k})`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        for (let c = 0; c < 3; c++) {
          const cy = 14 + c * 12 + ((time / 8) % 12);
          ctx.moveTo(st.x - 7, cy);
          ctx.lineTo(st.x, cy + 7);
          ctx.lineTo(st.x + 7, cy);
        }
        ctx.stroke();
      } else if (st.kind === "lightning") {
        // The strike: a jagged bolt with a glow, plus a flash of the column
        const k = Math.min(1, (time - st.warnUntil) / (st.endAt + 250 - st.warnUntil));
        ctx.fillStyle = `rgba(254, 249, 195, ${0.45 * (1 - k)})`;
        ctx.fillRect(x0, 0, st.w, e.H);
        const pts: [number, number][] = [];
        for (let y = 0, i = 0; y <= e.H; y += e.H / 12, i++) pts.push([st.x + Math.sin(i * 2.7 + st.x) * st.w * 0.3, y]);
        for (const [w, c] of [[10, "rgba(253, 224, 71, 0.55)"], [3, "rgba(255, 255, 255, 0.95)"]] as const) {
          ctx.strokeStyle = c;
          ctx.lineWidth = w;
          ctx.lineJoin = "round";
          ctx.beginPath();
          pts.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)));
          ctx.stroke();
        }
      }
    }
    if (e.wind) {
      // Gust streaks: faint during the warning, strong while blowing
      const blowing = time >= e.wind.start;
      ctx.strokeStyle = `rgba(255,255,255,${blowing ? 0.45 : 0.2})`;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let i = 0; i < 16; i++) {
        const y = ((i * 97) % e.H) + Math.sin(time / 300 + i) * 8;
        const len = 40 + (i % 4) * 15;
        const x = (((time / 1000) * 520 * e.wind.dir + i * 131) % (W + len) + W + len) % (W + len) - len / 2;
        ctx.moveTo(x, y);
        ctx.lineTo(x + len * e.wind.dir, y);
      }
      ctx.stroke();
    }

    // --- Collectibles ---
    for (const o of e.collectibles) {
      const cx = o.x + o.width / 2;
      const cy = o.y + o.height / 2;
      if (o.type === "carrot_golden") {
        const spr = S.goldenCarrots[o.face ?? 0];
        const pulse = 1 + Math.sin(time / 120) * 0.06;
        ctx.globalAlpha = 0.35 + 0.2 * Math.sin(time / 90);
        ctx.fillStyle = "#fde047";
        ctx.beginPath();
        ctx.arc(cx, cy, 26 * pulse, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
        if (spr) blit(ctx, spr, cx, cy, pulse);
        continue;
      }
      if (o.type === "carrot_rotten") {
        if (S.rottenCarrot) blit(ctx, S.rottenCarrot, cx, cy, o.width / 40);
        // Two little flies circling it
        ctx.fillStyle = "#1f2937";
        for (let k = 0; k < 2; k++) {
          const a = time / (k ? 140 : 190) + k * 2.4;
          ctx.beginPath();
          ctx.arc(cx + Math.cos(a) * 16, cy - 14 + Math.sin(a * 1.7) * 6, 1.8, 0, Math.PI * 2);
          ctx.fill();
        }
        continue;
      }
      if (o.type === "carrot") {
        const spr = S.carrots[o.face ?? 0];
        if (spr) blit(ctx, spr, cx, cy, o.width / 40);
        else {
          ctx.fillStyle = "#F97316";
          ctx.beginPath();
          ctx.arc(cx, cy, o.width / 2.5, 0, Math.PI * 2);
          ctx.fill();
        }
      } else {
        const spr = S.powerups[o.type as PowerupType];
        if (spr) blit(ctx, spr, cx, cy, o.width / 30);
      }
    }

    // --- Projectiles ---
    for (const o of e.projectiles) {
      const cx = o.x + o.width / 2;
      const cy = o.y + o.height / 2;
      if (o.type === "player_laser") {
        const h = o.height;
        ctx.lineCap = "round";
        ctx.strokeStyle = e.combos.magnet ? "rgba(244, 114, 182, 0.45)" : "rgba(103, 232, 249, 0.35)";
        ctx.lineWidth = 7;
        ctx.beginPath();
        ctx.moveTo(cx, cy - h / 2);
        ctx.lineTo(cx, cy + h / 2);
        ctx.stroke();
        ctx.strokeStyle = "rgba(236, 254, 255, 1)";
        ctx.lineWidth = 2;
        ctx.stroke();
        continue;
      }
      if (o.reflected) {
        ctx.fillStyle = "rgba(110, 231, 183, 0.45)";
        ctx.beginPath();
        ctx.arc(cx, cy, o.width * 0.62, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(o.angle ?? 0);
      if (o.type === "sprout" || o.type === "sprout_small") {
        blit(ctx, S.sprout, 0, 0, o.width / 26);
      } else if (o.type === "cauliflower") {
        blit(ctx, S.cauliflower, 0, 0, o.width / 56);
        if (o.hp === 1) {
          // Cracked after one blaster hit
          ctx.strokeStyle = "rgba(68,64,60,0.85)";
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(-14, -18);
          ctx.lineTo(-3, -4);
          ctx.lineTo(-9, 6);
          ctx.lineTo(4, 18);
          ctx.moveTo(-3, -4);
          ctx.lineTo(12, -8);
          ctx.stroke();
        }
      } else if (S.broccoli) {
        blit(ctx, S.broccoli, 0, 0, o.width / 40);
      } else {
        ctx.fillStyle = "#22c55e";
        ctx.beginPath();
        ctx.arc(0, 0, o.width / 3, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // --- Spiky balls (+ entry warning while still above the screen) ---
    const fall = e.fallSpeed;
    for (const o of e.obstacles) {
      const cx = o.x + o.width / 2;
      const cy = o.y + o.height / 2;
      // Still above the screen: a red warning marker where it will enter
      if (o.y + o.height < 0 && o.vy > 0) {
        const secondsAway = -(o.y + o.height) / Math.max(o.vy, fall * 0.5);
        const a = Math.max(0, Math.min(1, 1 - secondsAway / 0.7));
        const pulse = 0.75 + 0.25 * Math.sin(time / 60);
        const ex = cx + o.vx * secondsAway;
        ctx.fillStyle = o.type === "meteor" ? `rgba(219, 39, 119, ${0.7 * a * pulse})` : `rgba(220, 38, 38, ${0.55 * a * pulse})`;
        ctx.beginPath();
        ctx.moveTo(ex - 9, 3);
        ctx.lineTo(ex + 9, 3);
        ctx.lineTo(ex, 15);
        ctx.closePath();
        ctx.fill();
        continue;
      }
      if (o.type === "icicle") {
        blit(ctx, S.icicle, cx, cy);
        continue;
      }
      if (o.type === "meteor") {
        const ang = Math.atan2(o.vy, o.vx);
        // Flaming trail behind it
        const tx = -Math.cos(ang);
        const ty = -Math.sin(ang);
        const g = ctx.createLinearGradient(cx, cy, cx + tx * 70, cy + ty * 70);
        g.addColorStop(0, "rgba(251, 146, 60, 0.8)");
        g.addColorStop(0.5, "rgba(244, 63, 94, 0.35)");
        g.addColorStop(1, "rgba(244, 63, 94, 0)");
        ctx.strokeStyle = g;
        ctx.lineCap = "round";
        ctx.lineWidth = 12;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + tx * 70, cy + ty * 70);
        ctx.stroke();
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(ang);
        blit(ctx, S.radish, 0, 0);
        ctx.restore();
        continue;
      }
      if (o.type === "beet") {
        ctx.globalAlpha = 0.25 + 0.15 * Math.sin(time / 120);
        ctx.fillStyle = "#f472b6";
        ctx.beginPath();
        ctx.arc(cx, cy, 22, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
        blit(ctx, S.beet, cx, cy);
        continue;
      }
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(time / 200);
      const spr = o.type === "burr" || o.type === "burr_small" ? S.burr ?? S.ball : S.ball;
      if (spr) blit(ctx, spr, 0, 0, o.width / 40);
      else {
        ctx.fillStyle = "#1F2937";
        ctx.beginPath();
        ctx.arc(0, 0, o.width / 2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // --- Explosions (one cached radial sprite, scaled + faded) ---
    for (const ex of e.explosions) {
      const k = (time - ex.start) / ex.dur;
      if (k >= 1) continue;
      const radius = 15 + k * 45;
      ctx.globalAlpha = 1 - k;
      blit(ctx, S.explosion, ex.x, ex.y, radius / 60);
    }
    ctx.globalAlpha = 1;

    // --- Particles ---
    for (const pt of e.particles) {
      const k = pt.life / pt.max;
      ctx.globalAlpha = 1 - k * k;
      ctx.fillStyle = pt.color;
      const sz = pt.size * (1 - k * 0.5);
      ctx.fillRect(pt.x - sz / 2, pt.y - sz / 2, sz, sz);
    }
    ctx.globalAlpha = 1;

    // --- Decoy Doe (cardboard bunny on a stake) ---
    if (e.decoy) {
      const left = e.decoy.until - time;
      ctx.globalAlpha = left < 1000 ? Math.max(0, left / 1000) * (0.6 + 0.4 * Math.sin(time / 60)) : 1;
      const dx = e.decoy.x;
      const dy = e.decoy.y + Math.sin(time / 200) * 2;
      ctx.fillStyle = "#92400E";
      ctx.fillRect(dx - 2, dy + 10, 4, 22);
      ctx.fillStyle = "#D6A15E";
      ctx.strokeStyle = "#78350F";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(dx - 9, dy - 18, 5, 13, 0, 0, Math.PI * 2);
      ctx.ellipse(dx + 9, dy - 18, 5, 13, 0, 0, Math.PI * 2);
      ctx.moveTo(dx + 17, dy);
      ctx.ellipse(dx, dy, 17, 15, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      // Target rings painted on
      ctx.strokeStyle = "rgba(220, 38, 38, 0.8)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(dx, dy, 9, 0, Math.PI * 2);
      ctx.moveTo(dx + 3.5, dy);
      ctx.arc(dx, dy, 3.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // --- Player ---
    const pw = p.width;
    const ph = p.height;
    const cx = p.x + pw / 2;
    const cy = p.y + ph / 2;

    if (e.maxHeartsBlastStart != null) {
      const elapsed = time - e.maxHeartsBlastStart;
      if (elapsed >= MAX_HEARTS_BLAST_MS) e.maxHeartsBlastStart = null;
      else this.drawMaxHeartsBlast(ctx, cx, cy, elapsed);
    }

    const invincibleFromHit = p.invincible && p.invincibilityTimer > 0;
    const hasShield = p.shieldTimer > 0;
    const isMax = e.lives === 10;

    if (isMax) {
      const last = e.sparkleTrail[e.sparkleTrail.length - 1];
      if (!last || time - last.start > (quality === 2 ? 80 : 40)) e.sparkleTrail.push({ x: cx, y: cy, start: time });
      let j = 0;
      for (const sp of e.sparkleTrail) if (time - sp.start < 1400) e.sparkleTrail[j++] = sp;
      e.sparkleTrail.length = j;
    }
    e.sparkleTrail.forEach((sp, i) => {
      const age = time - sp.start;
      const life = 1 - age / 1400;
      if (life <= 0) return;
      const twinkle = 0.6 + 0.4 * Math.sin(age / 80 + i * 2.1);
      ctx.save();
      ctx.translate(sp.x, sp.y);
      ctx.rotate((age / 60 + i * 0.5) % (Math.PI * 2));
      drawGlitter(ctx, 2.5 + (1 - life) * 1.5, 0.4, life * twinkle * 0.95, life * twinkle * 0.8, 0.8);
      ctx.restore();
    });

    if (invincibleFromHit && p.invincibilityTimer <= 1.5) ctx.globalAlpha = 0.5 + Math.sin(time / 50) * 0.5;

    if (isMax && !hasShield) {
      const pulse = 1 + Math.sin(time / 90) * 0.12;
      const breath = 1 + Math.sin(time / 180) * 0.08;
      blit(ctx, S.aura, cx, cy, pulse * (0.94 + breath * 0.06));
    }

    const shieldFlicker = hasShield && p.shieldTimer < 1.5;
    if (hasShield && (!shieldFlicker || Math.floor(time / 80) % 2 === 0)) {
      const prevA = ctx.globalAlpha;
      if (shieldFlicker) ctx.globalAlpha = prevA * (0.5 + Math.sin(time / 70) * 0.5);
      const bubblePulse = 1 + Math.sin(time / 120) * 0.04;
      blit(ctx, S.shield, cx, cy, 0.92 * bubblePulse);
      if (e.combos.turbo) {
        ctx.strokeStyle = "rgba(250, 204, 21, 0.9)";
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(cx, cy, 44 + Math.sin(time / 60) * 3, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.globalAlpha = prevA;
    }

    const isAttract = p.attractTimer > 0;
    if (isAttract) {
      const a = p.attractTimer < ATTRACT_FADE_THRESHOLD ? (p.attractTimer / ATTRACT_FADE_THRESHOLD) * 0.35 : 0.35;
      ctx.strokeStyle = `rgba(220, 38, 38, ${a})`;
      ctx.lineWidth = 2;
      const Rmax = Math.max(pw, ph) * RIPPLE_MAX_RADIUS_FACTOR;
      for (let ring = 0; ring < 5; ring++) {
        const phase = (time + (ring * RIPPLE_PERIOD_MS) / 5) % RIPPLE_PERIOD_MS;
        const r = Rmax * (1 - phase / RIPPLE_PERIOD_MS);
        if (r <= 0) continue;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    const speedFlicker = p.speedBoostTimer > 0 && p.speedBoostTimer < 1.5;
    const isSpeed = p.speedBoostTimer > 0 && (!speedFlicker || Math.floor(time / 80) % 2 === 0);
    // Alpha handling as in the original: the speed-expiry flicker replaces the hit blink, and the
    // attract-expiry fade applies to the shadow and body only (not the sparkle overlays).
    let overlayAlpha = ctx.globalAlpha;
    if (isSpeed && speedFlicker) overlayAlpha = 0.5 + Math.sin(time / 70) * 0.5;
    ctx.globalAlpha = isAttract && p.attractTimer < ATTRACT_FADE_THRESHOLD ? p.attractTimer / ATTRACT_FADE_THRESHOLD : overlayAlpha;

    const k = pw / 40; // Shrinking Violet draws the bunny smaller
    // Double Trouble: a translucent ghost mirrored across the playfield
    const ghost = e.ghost;
    if (ghost) {
      const prev = ctx.globalAlpha;
      ctx.globalAlpha = prev * (p.doubleTimer < 1.5 ? 0.25 + 0.2 * Math.sin(time / 70) : 0.45);
      const gspr = S.rabbits.normal;
      if (gspr) blit(ctx, gspr, ghost.x + ghost.width / 2, ghost.y + ghost.height / 2, k);
      ctx.globalAlpha = prev;
    }
    blit(ctx, S.shadow, cx, cy, k);
    if (isSpeed) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(k, k);
      drawRabbit(ctx, 0, 0, 40, 40, "speed", time);
      ctx.restore();
    } else {
      const spr = S.rabbits[isMax ? "gold" : isAttract ? "attract" : "normal"];
      if (spr) blit(ctx, spr, cx, cy, k);
    }
    if (p.reflectTimer > 0 && (p.reflectTimer > 1.5 || Math.floor(time / 90) % 2 === 0)) {
      ctx.strokeStyle = "rgba(52, 211, 153, 0.9)";
      ctx.lineWidth = 2.5;
      ctx.setLineDash([7, 5]);
      ctx.lineDashOffset = -time / 30;
      ctx.beginPath();
      ctx.arc(cx, cy, 30 * k + 6, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.globalAlpha = overlayAlpha;

    if (isSpeed) {
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(cx, cy, pw * 0.5, ph * 0.5, 0, 0, Math.PI * 2);
      ctx.clip();
      const n = quality === 2 ? 18 : 36;
      for (let i = 0; i < n; i++) {
        const sx = cx + (Math.sin(i * 1.7 + time / 200) * 0.4 + Math.cos(i * 2.3) * 0.35) * pw;
        const sy = cy + (Math.cos(i * 1.4 + time / 180) * 0.35 + Math.sin(i * 2.1) * 0.4) * ph;
        const hue = (time / 10 + i * 25) % 360;
        ctx.fillStyle = `hsla(${hue}, 100%, 90%, ${0.4 + Math.sin(time / 50 + i * 1.5) * 0.35})`;
        ctx.beginPath();
        ctx.arc(sx, sy, 1.5 + Math.sin(time / 60 + i) * 0.8, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    } else if (isMax) {
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(cx, cy, pw * 0.52, ph * 0.52, 0, 0, Math.PI * 2);
      ctx.clip();
      const n = quality === 2 ? 16 : 32;
      for (let i = 0; i < n; i++) {
        const sx = cx + (Math.sin(i * 1.7 + time / 200) * 0.38 + Math.cos(i * 2.3) * 0.32) * pw;
        const sy = cy + (Math.cos(i * 1.4 + time / 170) * 0.32 + Math.sin(i * 2.1) * 0.38) * ph;
        const twinkle = 0.5 + 0.5 * Math.sin(time / 45 + i * 1.3);
        ctx.save();
        ctx.translate(sx, sy);
        ctx.rotate((time / 120 + i * 0.4) % (Math.PI * 2));
        drawGlitter(ctx, 1.8 + Math.sin(time / 60 + i * 0.8) * 0.8, 0.35, 0.4 * twinkle, 0.7 * twinkle, 0.6);
        ctx.restore();
      }
      ctx.restore();
    }

    // Brief white flash when hit
    if (p.hitFlash > 0) {
      ctx.globalAlpha = Math.min(1, p.hitFlash / 0.18) * 0.75;
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.ellipse(cx, cy, pw * 0.46, ph * 0.44, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // --- Slow-Mo tint and Bunny Bomb flash ---
    if (p.slowTimer > 0) {
      ctx.fillStyle = `rgba(45, 212, 191, ${p.slowTimer < 1 ? 0.12 * p.slowTimer : 0.12})`;
      ctx.fillRect(0, 0, W, e.H);
    }
    if (e.flash > 0) {
      ctx.fillStyle = `rgba(255, 255, 255, ${(e.flash / 350) * 0.75})`;
      ctx.fillRect(0, 0, W, e.H);
    }

    // --- Score popups ---
    if (e.popups.length) {
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.lineJoin = "round";
      for (const pp of e.popups) {
        const dur = pp.big ? 1400 : 800;
        const k = (time - pp.start) / dur;
        if (k < 0 || k >= 1) continue;
        const pop = Math.min(1, k * 8);
        const size = (pp.big ? 44 : 20) * (0.6 + 0.4 * pop);
        ctx.globalAlpha = k < 0.7 ? 1 : 1 - (k - 0.7) / 0.3;
        ctx.font = `${Math.round(size)}px Bangers, system-ui, sans-serif`;
        const y = pp.y - k * (pp.big ? 30 : 36);
        ctx.lineWidth = pp.big ? 6 : 4;
        ctx.strokeStyle = "rgba(0,0,0,0.75)";
        ctx.strokeText(pp.text, pp.x, y);
        ctx.fillStyle = pp.color;
        ctx.fillText(pp.text, pp.x, y);
      }
      ctx.globalAlpha = 1;
    }

    // --- Ready / Set / Go ---
    if (e.phase === "countdown") {
      const elapsed = e.countdownElapsed;
      if (elapsed < COUNTDOWN_MS) {
        const wordDur = COUNTDOWN_MS / 3;
        const phase = Math.floor(elapsed / wordDur);
        const phaseElapsed = elapsed - phase * wordDur;
        const word = ["Ready", "Set", "Go!"][Math.min(phase, 2)];
        const popIn = Math.min(1, phaseElapsed / 120);
        const sc = 0.3 + 0.7 * (1 - (1 - popIn) * (1 - popIn));
        const alpha = Math.min(1, phaseElapsed / 80) * (phaseElapsed < wordDur - 200 ? 1 : Math.max(0, (wordDur - phaseElapsed) / 200));
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = "#1a1a1a";
        ctx.strokeStyle = "#fff";
        ctx.lineWidth = 6;
        ctx.lineJoin = "round";
        ctx.font = `${Math.round(88 * sc)}px Bangers, system-ui, sans-serif`;
        ctx.strokeText(word, W / 2, e.H / 2 - 40);
        ctx.fillText(word, W / 2, e.H / 2 - 40);
        ctx.restore();
      }
    }
  }

  private drawMaxHeartsBlast(ctx: CanvasRenderingContext2D, cx: number, cy: number, elapsed: number) {
    const t = elapsed / MAX_HEARTS_BLAST_MS;
    ctx.save();
    ctx.translate(cx, cy);
    const coreRadius = 20 + t * 280;
    const coreAlpha = t < 0.15 ? t / 0.15 : (1 - (t - 0.15) / 0.85) * 0.98;
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, coreRadius);
    g.addColorStop(0, `rgba(255, 255, 255, ${coreAlpha})`);
    g.addColorStop(0.15, `rgba(255, 255, 230, ${coreAlpha * 0.85})`);
    g.addColorStop(0.4, `rgba(255, 236, 120, ${coreAlpha * 0.4})`);
    g.addColorStop(0.7, `rgba(255, 200, 0, ${coreAlpha * 0.12})`);
    g.addColorStop(1, "rgba(255, 180, 0, 0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, coreRadius, 0, Math.PI * 2);
    ctx.fill();
    const ringT = Math.max(0, (elapsed - 80) / (MAX_HEARTS_BLAST_MS - 80));
    ctx.strokeStyle = `rgba(255, 255, 200, ${(1 - ringT) * 0.7})`;
    ctx.lineWidth = Math.max(0.5, 12 - ringT * 10);
    ctx.beginPath();
    ctx.arc(0, 0, 40 + ringT * 320, 0, Math.PI * 2);
    ctx.stroke();
    const spikeT = Math.max(0, (elapsed - 150) / 900);
    const spikeR = 60 + spikeT * 260;
    ctx.strokeStyle = `rgba(255, 220, 100, ${Math.max(0, 1 - spikeT) * 0.5})`;
    ctx.lineWidth = 3;
    ctx.beginPath();
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2 + (elapsed / 30) * 0.02;
      ctx.moveTo(0, 0);
      ctx.lineTo(Math.cos(a) * spikeR, Math.sin(a) * spikeR);
    }
    ctx.stroke();
    ctx.restore();
  }
}

/** 4-point glitter star centred on the current origin. */
function drawGlitter(ctx: CanvasRenderingContext2D, size: number, thin: number, fillA: number, strokeA: number, lw: number) {
  ctx.fillStyle = `rgba(255, 252, 240, ${fillA})`;
  ctx.strokeStyle = `rgba(255, 255, 255, ${strokeA})`;
  ctx.lineWidth = lw;
  ctx.beginPath();
  ctx.moveTo(0, -size);
  ctx.lineTo(size * thin, 0);
  ctx.lineTo(0, size);
  ctx.lineTo(-size * thin, 0);
  ctx.closePath();
  ctx.moveTo(-size, 0);
  ctx.lineTo(0, size * thin);
  ctx.lineTo(size, 0);
  ctx.lineTo(0, -size * thin);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
}
