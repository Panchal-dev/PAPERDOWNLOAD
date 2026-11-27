// Tiny, dependency-free celebration effect.
//
// Draws one short-lived canvas above the page (confetti / cracker burst) and
// removes itself when the last particle dies. No React tree, no layout work,
// no storage, and a no-op for users who prefer reduced motion.
//
// Call it only from client-side handlers/effects: `celebrate()` touches DOM.

type CelebrationIntensity = "tiny" | "small" | "medium" | "large";

interface CelebrationOptions {
  /** How many particles to spawn. Defaults to "medium". */
  intensity?: CelebrationIntensity;
  /** Optional pointer position for a localised button burst. */
  x?: number;
  y?: number;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  rotation: number;
  spin: number;
  life: number;
  maxLife: number;
  shape: 0 | 1;
}

const COLORS = [
  "#4f8cff", // accent blue
  "#38bdf8", // single
  "#34d399", // summer
  "#fbbf24", // winter
  "#fb7185", // merge all
  "#a78bfa", // syllabus
  "#34c98e", // success
];

const PALETTE_VARS = [
  "--gtu-accent",
  "--gtu-section-single",
  "--gtu-section-summer",
  "--gtu-section-winter",
  "--gtu-section-all",
  "--gtu-section-syllabus",
  "--gtu-success",
];

const COUNTS: Record<CelebrationIntensity, number> = {
  tiny: 16,
  small: 36,
  medium: 78,
  large: 130,
};

const GRAVITY = 0.18;
const DRAG = 0.992;
const MAX_DPR = 2;

let canvas: HTMLCanvasElement | null = null;
let context: CanvasRenderingContext2D | null = null;
let particles: Particle[] = [];
let animationId = 0;
let lastFrame = 0;
let resizeHandler: (() => void) | null = null;

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

// Reads the live theme tokens so confetti stays visible in both palettes.
function palette(): string[] {
  if (typeof getComputedStyle !== "function") return COLORS;
  const style = getComputedStyle(document.documentElement);
  const colors = PALETTE_VARS.map((name) =>
    style.getPropertyValue(name).trim(),
  ).filter(Boolean);
  return colors.length > 0 ? colors : COLORS;
}

function sizeCanvas(): void {
  if (!canvas) return;
  const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
  canvas.width = Math.floor(window.innerWidth * dpr);
  canvas.height = Math.floor(window.innerHeight * dpr);
  canvas.style.width = `${window.innerWidth}px`;
  canvas.style.height = `${window.innerHeight}px`;
  context?.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function stop(): void {
  if (animationId) cancelAnimationFrame(animationId);
  animationId = 0;
  particles = [];
  if (resizeHandler) {
    window.removeEventListener("resize", resizeHandler);
    resizeHandler = null;
  }
  canvas?.remove();
  canvas = null;
  context = null;
}

function ensureCanvas(): CanvasRenderingContext2D | null {
  if (canvas && context) return context;
  if (typeof document === "undefined" || !document.body) return null;

  canvas = document.createElement("canvas");
  canvas.className = "gtu-confetti-canvas";
  canvas.setAttribute("aria-hidden", "true");
  document.body.appendChild(canvas);

  context = canvas.getContext("2d");
  if (!context) {
    stop();
    return null;
  }

  sizeCanvas();
  resizeHandler = sizeCanvas;
  window.addEventListener("resize", resizeHandler, { passive: true });
  return context;
}

function draw(now: number): void {
  const ctx = context;
  if (!ctx || !canvas) {
    stop();
    return;
  }

  // Normalise to 60fps so the burst feels the same on 60/120Hz screens.
  const dt = Math.min((now - lastFrame) / 16.6667, 2);
  lastFrame = now;
  const width = window.innerWidth;
  const height = window.innerHeight;

  ctx.clearRect(0, 0, width, height);

  for (let i = particles.length - 1; i >= 0; i -= 1) {
    const particle = particles[i];
    if (!particle) continue;

    particle.life -= dt;
    particle.vy += GRAVITY * dt;
    particle.vx *= Math.pow(DRAG, dt);
    particle.x += particle.vx * dt;
    particle.y += particle.vy * dt;
    particle.rotation += particle.spin * dt;

    if (
      particle.life <= 0 ||
      particle.y > height + 60 ||
      particle.x < -60 ||
      particle.x > width + 60
    ) {
      particles.splice(i, 1);
      continue;
    }

    ctx.save();
    ctx.translate(particle.x, particle.y);
    ctx.rotate(particle.rotation);
    ctx.globalAlpha = Math.min(1, particle.life / particle.maxLife);
    ctx.fillStyle = particle.color;
    if (particle.shape === 0) {
      // Rectangular streamer.
      ctx.fillRect(-particle.size / 2, -particle.size / 4, particle.size, particle.size / 2);
    } else {
      // Round dot.
      ctx.beginPath();
      ctx.arc(0, 0, particle.size / 3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  if (particles.length > 0) {
    animationId = requestAnimationFrame(draw);
  } else {
    stop();
  }
}

function start(): void {
  if (animationId) return;
  lastFrame = performance.now();
  animationId = requestAnimationFrame(draw);
}

/**
 * Fire a short confetti/cracker burst.
 *
 * - No `x`/`y`: full-width celebration from the bottom corners.
 * - With `x`/`y`: small localised pop at the pointer (used by buttons).
 * - Returns immediately when the user prefers reduced motion.
 */
export function celebrate(options: CelebrationOptions = {}): void {
  if (typeof window === "undefined" || prefersReducedMotion()) return;
  if (!ensureCanvas()) return;

  const intensity = options.intensity ?? "medium";
  const fromPointer = typeof options.x === "number" && typeof options.y === "number";
  const width = window.innerWidth;
  const height = window.innerHeight;

  const origins = fromPointer
    ? [{ x: options.x as number, y: options.y as number }]
    : intensity === "tiny" || intensity === "small"
      ? [{ x: width / 2, y: height * 0.42 }]
      : [
          { x: width * 0.16, y: height * 0.64 },
          { x: width * 0.84, y: height * 0.64 },
          { x: width * 0.5, y: height * 0.5 },
        ];

  const count = COUNTS[intensity];
  const colors = palette();
  for (let i = 0; i < count; i += 1) {
    const origin = origins[i % origins.length];
    if (!origin) continue;

    // Pointer bursts go in every direction; page bursts fan upward.
    const angle = fromPointer
      ? Math.random() * Math.PI * 2
      : -Math.PI * 0.15 - Math.random() * Math.PI * 0.7;
    const speed = (fromPointer ? 2.5 : 4) + Math.random() * (fromPointer ? 5 : 7);
    const life = 55 + Math.random() * 65;

    particles.push({
      x: origin.x + (Math.random() - 0.5) * 18,
      y: origin.y + (Math.random() - 0.5) * 10,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      size: 4 + Math.random() * 7,
      color: colors[Math.floor(Math.random() * colors.length)] ?? "#4f8cff",
      rotation: Math.random() * Math.PI * 2,
      spin: (Math.random() - 0.5) * 0.35,
      life,
      maxLife: life,
      shape: Math.random() > 0.35 ? 0 : 1,
    });
  }

  start();
}
