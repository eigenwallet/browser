const TAU = Math.PI * 2;
const DOTS = 28;
const DURATION_S = 0.8;

interface Dot {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  life: number;
  age: number;
  color: string;
}

export function playSwapCompleteRing({
  coin,
  canvas,
  check,
  orange,
  grey,
}: {
  coin: HTMLElement;
  canvas: HTMLCanvasElement;
  check: SVGSVGElement;
  orange: string;
  grey: string;
}) {
  coin.animate(
    [
      { transform: "scale(1)" },
      { transform: "scale(0.86)", offset: 0.18 },
      { transform: "scale(1.12)", offset: 0.55 },
      { transform: "scale(1)" },
    ],
    { duration: 520, easing: "ease-out" },
  );
  check.animate(
    [
      { transform: "scale(0.5)" },
      { transform: "scale(1.15)", offset: 0.6 },
      { transform: "scale(1)" },
    ],
    { duration: 320, delay: 220, easing: "ease-out", fill: "backwards" },
  );
  check
    .querySelector("path")
    ?.animate([{ strokeDashoffset: 15 }, { strokeDashoffset: 0 }], {
      duration: 300,
      delay: 300,
      easing: "ease-out",
      fill: "backwards",
    });

  const context = canvas.getContext("2d");
  if (context === null) {
    throw new Error("The swap complete ring has no 2D canvas context");
  }
  const ratio = Math.min(devicePixelRatio, 2);
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  const cx = width / 2;
  const cy = height / 2;
  const radius = coin.getBoundingClientRect().width / 2;

  const dots: Dot[] = [];
  let spawned = false;
  let t = 0;
  let last = performance.now();
  const frame = (now: number) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    t += dt;
    if (!spawned && t >= 0.1) {
      spawned = true;
      for (let i = 0; i < DOTS; i++) {
        const angle = (i / DOTS) * TAU + random(-0.08, 0.08);
        const speed = random(170, 270);
        dots.push({
          x: cx + Math.cos(angle) * radius,
          y: cy + Math.sin(angle) * radius,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          size: random(2.5, 4),
          life: random(0.55, 0.75),
          age: 0,
          color: i % 4 === 0 ? grey : orange,
        });
      }
    }

    context.clearRect(0, 0, width, height);
    const ring = (t - 0.1) / 0.5;
    if (ring > 0 && ring < 1) {
      context.globalAlpha = 0.6 * (1 - ring);
      context.strokeStyle = orange;
      context.lineWidth = 1.5;
      context.beginPath();
      context.arc(cx, cy, radius + (1 - (1 - ring) ** 3) * 50, 0, TAU);
      context.stroke();
    }
    const drag = Math.exp(-2.6 * dt);
    for (const dot of dots) {
      dot.age += dt;
      dot.vx *= drag;
      dot.vy *= drag;
      dot.x += dot.vx * dt;
      dot.y += dot.vy * dt;
      if (dot.age >= dot.life) continue;
      context.globalAlpha = Math.min(1, (dot.life - dot.age) / 0.35);
      context.fillStyle = dot.color;
      context.beginPath();
      context.arc(dot.x, dot.y, dot.size / 2, 0, TAU);
      context.fill();
    }
    context.globalAlpha = 1;

    if (t < DURATION_S) {
      requestAnimationFrame(frame);
    } else {
      context.clearRect(0, 0, width, height);
    }
  };
  requestAnimationFrame(frame);
}

function random(min: number, max: number) {
  return min + Math.random() * (max - min);
}
