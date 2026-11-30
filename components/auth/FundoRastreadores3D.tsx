"use client";

import { useEffect, useRef } from "react";

/**
 * Fundo animado das telas de acesso: um "mapa" em perspectiva 3D onde pins de
 * localização quicam e mini rastreadores (tags) flutuam emitindo sinal, ligados
 * aos pins por rotas tracejadas com pacotes viajando.
 *
 * ── Por que canvas 2D com projeção à mão, e não three.js ──────────────────────
 *
 * A cena é pequena (≈ 800 pontos de chão, 14 pins, 7 tags) e só precisa de
 * perspectiva + ordenação por profundidade. Uma dependência 3D inteira entraria
 * no bundle da ÚNICA tela que todo mundo abre, para desenhar o que cabe em
 * algumas dezenas de linhas de projeção.
 *
 * ── Cor ───────────────────────────────────────────────────────────────────────
 *
 * Lê `--primary`, `--card` e `--muted-foreground` em runtime: a accent é
 * trocada pelo revendedor (`<style id="marca-instalacao">`), e o fundo precisa
 * acompanhar a marca da instalação, não um azul fixo. Também relê ao trocar de
 * tema (`data-theme` no <html>).
 *
 * ── Acessibilidade e custo ────────────────────────────────────────────────────
 *
 * - `aria-hidden` e `pointer-events-none`: é decoração, não conteúdo.
 * - `prefers-reduced-motion`: desenha um quadro parado e não anima.
 * - Pausa quando a aba fica oculta; DPR limitado a 2.
 */

type Vec3 = { x: number; y: number; z: number };

type Pin = {
  x: number;
  z: number;
  fase: number;
  vel: number;
  alt: number;
  escala: number;
  noChao: boolean;
};

type Tag = {
  x: number;
  y: number;
  z: number;
  fase: number;
  giro: number;
  alvos: number[];
};

type Pulso = { x: number; z: number; nasceu: number };

type Cores = { accent: string; superficie: string; tenue: string };

const NUM_PINS = 14;
const NUM_TAGS = 7;
const MEIA_LARGURA = 14;
const PASSO_GRADE = 1;
const VIDA_PULSO = 1.8;

function aleatorio(semente: number) {
  // mulberry32 — determinístico, para a cena não "pular" entre montagens.
  let s = semente >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function lerCores(el: HTMLElement): Cores {
  const estilo = getComputedStyle(el);
  const ler = (v: string, reserva: string) => estilo.getPropertyValue(v).trim() || reserva;
  return {
    accent: ler("--primary", "#6366f1"),
    superficie: ler("--card", "#ffffff"),
    tenue: ler("--muted-foreground", "#94a3b8"),
  };
}

function criarCena() {
  const r = aleatorio(20261130);
  const pins: Pin[] = Array.from({ length: NUM_PINS }, () => ({
    x: (r() * 2 - 1) * (MEIA_LARGURA - 2),
    z: (r() * 2 - 1) * (MEIA_LARGURA - 2),
    fase: r() * Math.PI * 2,
    vel: 1.2 + r() * 1.3,
    alt: 1.2 + r() * 2.2,
    escala: 0.8 + r() * 0.5,
    noChao: false,
  }));
  const tags: Tag[] = Array.from({ length: NUM_TAGS }, () => {
    const x = (r() * 2 - 1) * (MEIA_LARGURA - 3);
    const z = (r() * 2 - 1) * (MEIA_LARGURA - 3);
    const alvos = pins
      .map((p, i) => ({ i, d: (p.x - x) ** 2 + (p.z - z) ** 2 }))
      .sort((a, b) => a.d - b.d)
      .slice(0, 2)
      .map((a) => a.i);
    return { x, y: 4 + r() * 2.5, z, fase: r() * Math.PI * 2, giro: 0.4 + r() * 0.6, alvos };
  });
  return { pins, tags };
}

export function FundoRastreadores3D({ className }: { className?: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const contexto = canvas.getContext("2d");
    if (!contexto) return;
    // Anotado: `desenhar` é declaração de função (hoisted) e perderia o narrowing.
    const ctx: CanvasRenderingContext2D = contexto;

    const movimentoReduzido = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const { pins, tags } = criarCena();
    const pulsos: Pulso[] = [];
    let cores = lerCores(canvas);
    let largura = 0;
    let altura = 0;
    let raf = 0;
    let inicio = performance.now();
    let pausadoEm = 0;
    const mouse = { x: 0, y: 0, alvoX: 0, alvoY: 0 };

    const redimensionar = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const caixa = canvas.getBoundingClientRect();
      largura = caixa.width;
      altura = caixa.height;
      canvas.width = Math.round(largura * dpr);
      canvas.height = Math.round(altura * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (movimentoReduzido) desenhar(4);
    };

    // ── Projeção ────────────────────────────────────────────────────────────
    let yaw = 0;
    let pitch = 0.62;
    const DIST = 30;
    const projetar = (p: Vec3) => {
      const cy = Math.cos(yaw);
      const sy = Math.sin(yaw);
      const x1 = p.x * cy - p.z * sy;
      const z1 = p.x * sy + p.z * cy;
      const cp = Math.cos(pitch);
      const sp = Math.sin(pitch);
      // Câmera acima do chão olhando para baixo: o que está perto desce na tela.
      const y2 = p.y * cp + z1 * sp;
      const z2 = -p.y * sp + z1 * cp + DIST;
      const f = Math.min(largura, altura) * 1.75;
      const k = f / Math.max(z2, 0.1);
      return { x: largura / 2 + x1 * k, y: altura * 0.5 - y2 * k, k, z: z2 };
    };

    // Névoa: some com a distância e perto da borda da grade.
    const nevoa = (z: number) => Math.max(0, Math.min(1, 1 - (z - DIST + 6) / 22));

    // ── Peças ───────────────────────────────────────────────────────────────
    const desenharPin = (sx: number, sy: number, tam: number, amassado: number, alfa: number) => {
      ctx.save();
      ctx.translate(sx, sy);
      ctx.scale(1 + amassado * 0.25, 1 - amassado * 0.25);
      ctx.globalAlpha = alfa;
      // Gota: ponta em (0,0), cabeça circular acima.
      const r = tam;
      // Halo (círculo translúcido): o shadowBlur custava metade do quadro sem GPU.
      ctx.globalAlpha = alfa * 0.18;
      ctx.fillStyle = cores.accent;
      ctx.beginPath();
      ctx.arc(0, -r * 1.9, r * 1.7, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = alfa;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.bezierCurveTo(-r * 0.35, -r * 0.9, -r, -r * 1.25, -r, -r * 1.9);
      ctx.arc(0, -r * 1.9, r, Math.PI, 0);
      ctx.bezierCurveTo(r, -r * 1.25, r * 0.35, -r * 0.9, 0, 0);
      ctx.closePath();
      ctx.fillStyle = cores.accent;
      ctx.fill();
      // Brilho lateral para dar volume.
      ctx.globalAlpha = alfa * 0.35;
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.ellipse(-r * 0.4, -r * 2.2, r * 0.22, r * 0.45, -0.5, 0, Math.PI * 2);
      ctx.fill();
      // Furo central.
      ctx.globalAlpha = alfa;
      ctx.fillStyle = cores.superficie;
      ctx.beginPath();
      ctx.arc(0, -r * 1.9, r * 0.42, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    };

    const desenharTag = (
      sx: number,
      sy: number,
      tam: number,
      giro: number,
      t: number,
      alfa: number,
    ) => {
      const achatado = 0.35 + 0.65 * Math.abs(Math.cos(giro));
      ctx.save();
      ctx.translate(sx, sy);
      ctx.globalAlpha = alfa;

      // Ondas de sinal saindo da tag.
      for (let i = 0; i < 3; i++) {
        const fase = (t * 0.7 + i / 3) % 1;
        ctx.globalAlpha = alfa * (1 - fase) * 0.55;
        ctx.strokeStyle = cores.accent;
        ctx.lineWidth = Math.max(1, tam * 0.08);
        ctx.beginPath();
        ctx.arc(0, 0, tam * (1.2 + fase * 2.4), 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.globalAlpha = alfa;

      // Argola do chaveiro.
      ctx.strokeStyle = cores.tenue;
      ctx.lineWidth = Math.max(1, tam * 0.12);
      ctx.beginPath();
      ctx.ellipse(0, -tam * 1.15, tam * 0.32 * achatado, tam * 0.32, 0, 0, Math.PI * 2);
      ctx.stroke();

      // Corpo: disco "de lado" conforme gira (achatamento horizontal).
      ctx.globalAlpha = alfa * 0.2;
      ctx.fillStyle = "#000000";
      ctx.beginPath();
      ctx.ellipse(0, tam * 0.25, tam * achatado * 1.05, tam * 1.05, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = alfa;
      ctx.fillStyle = cores.superficie;
      ctx.beginPath();
      ctx.ellipse(0, 0, tam * achatado, tam, 0, 0, Math.PI * 2);
      ctx.fill();

      // Borda e anel interno na cor da marca.
      ctx.strokeStyle = cores.accent;
      ctx.lineWidth = Math.max(1, tam * 0.14);
      ctx.beginPath();
      ctx.ellipse(0, 0, tam * achatado, tam, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = alfa * 0.5;
      ctx.lineWidth = Math.max(1, tam * 0.06);
      ctx.beginPath();
      ctx.ellipse(0, 0, tam * 0.62 * achatado, tam * 0.62, 0, 0, Math.PI * 2);
      ctx.stroke();

      // LED piscando.
      const led = 0.4 + 0.6 * Math.max(0, Math.sin(t * 4 + giro * 3));
      ctx.globalAlpha = alfa * led * 0.3;
      ctx.fillStyle = cores.accent;
      ctx.beginPath();
      ctx.arc(0, 0, tam * 0.45, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = alfa * led;
      ctx.beginPath();
      ctx.arc(0, 0, tam * 0.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    };

    // ── Quadro ──────────────────────────────────────────────────────────────
    function desenhar(t: number) {
      mouse.x += (mouse.alvoX - mouse.x) * 0.04;
      mouse.y += (mouse.alvoY - mouse.y) * 0.04;
      yaw = t * 0.06 + mouse.x * 0.25;
      pitch = 0.62 + mouse.y * 0.08;

      ctx.clearRect(0, 0, largura, altura);

      // Chão: grade de pontos.
      ctx.fillStyle = cores.tenue;
      for (let gx = -MEIA_LARGURA; gx <= MEIA_LARGURA; gx += PASSO_GRADE) {
        for (let gz = -MEIA_LARGURA; gz <= MEIA_LARGURA; gz += PASSO_GRADE) {
          const borda = 1 - Math.max(Math.abs(gx), Math.abs(gz)) / MEIA_LARGURA;
          if (borda <= 0) continue;
          const onda = Math.sin(gx * 0.45 + t * 0.8) * Math.cos(gz * 0.45 + t * 0.6) * 0.18;
          const p = projetar({ x: gx, y: onda, z: gz });
          const a = nevoa(p.z) * Math.min(1, borda * 3) * 0.45;
          if (a <= 0.01) continue;
          ctx.globalAlpha = a;
          const tam = Math.max(0.6, p.k * 0.035);
          ctx.fillRect(p.x - tam / 2, p.y - tam / 2, tam, tam);
        }
      }

      // Pins: altura com quique (|sin|), pulso ao tocar o chão.
      const posPins = pins.map((pin) => {
        const s = Math.sin(t * pin.vel + pin.fase);
        const y = Math.abs(s) * pin.alt + 0.05;
        const tocou = Math.abs(s) < 0.06;
        if (tocou && !pin.noChao && !movimentoReduzido)
          pulsos.push({ x: pin.x, z: pin.z, nasceu: t });
        pin.noChao = tocou;
        const amassado = Math.max(0, 1 - Math.abs(s) * 6);
        return { pin, y, amassado };
      });

      // Pulsos no chão (anéis em perspectiva).
      for (let i = pulsos.length - 1; i >= 0; i--) {
        const pulso = pulsos[i];
        if (!pulso) continue;
        const idade = t - pulso.nasceu;
        if (idade > VIDA_PULSO || idade < 0) {
          pulsos.splice(i, 1);
          continue;
        }
        const raio = 0.3 + idade * 1.1;
        const centro = projetar({ x: pulso.x, y: 0, z: pulso.z });
        ctx.globalAlpha = (1 - idade / VIDA_PULSO) * 0.7 * nevoa(centro.z);
        ctx.strokeStyle = cores.accent;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        for (let a = 0; a <= 32; a++) {
          const ang = (a / 32) * Math.PI * 2;
          const p = projetar({
            x: pulso.x + Math.cos(ang) * raio,
            y: 0,
            z: pulso.z + Math.sin(ang) * raio,
          });
          if (a === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
        ctx.stroke();
      }

      // Sombras dos pins no chão.
      for (const { pin, y } of posPins) {
        const p = projetar({ x: pin.x, y: 0, z: pin.z });
        const enc = 1 / (1 + y * 0.35);
        ctx.globalAlpha = 0.28 * enc * nevoa(p.z);
        ctx.fillStyle = "#000000";
        ctx.beginPath();
        ctx.ellipse(
          p.x,
          p.y,
          p.k * 0.45 * enc * pin.escala,
          p.k * 0.16 * enc * pin.escala,
          0,
          0,
          Math.PI * 2,
        );
        ctx.fill();
      }

      // Rotas tag → pins, com pacote viajando.
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 6]);
      tags.forEach((tag, ti) => {
        const ty = tag.y + Math.sin(t * 1.1 + tag.fase) * 0.5;
        const a = projetar({ x: tag.x, y: ty, z: tag.z });
        for (const idx of tag.alvos) {
          const alvo = posPins[idx];
          if (!alvo) continue;
          const b = projetar({ x: alvo.pin.x, y: alvo.y + 1.4 * alvo.pin.escala, z: alvo.pin.z });
          const alfa = Math.min(nevoa(a.z), nevoa(b.z)) * 0.35;
          ctx.globalAlpha = alfa;
          ctx.strokeStyle = cores.accent;
          ctx.lineDashOffset = -t * 20;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
          const u = (t * 0.35 + ti * 0.17 + idx * 0.07) % 1;
          ctx.globalAlpha = alfa * 2.5;
          ctx.fillStyle = cores.accent;
          ctx.beginPath();
          ctx.arc(a.x + (b.x - a.x) * u, a.y + (b.y - a.y) * u, 2, 0, Math.PI * 2);
          ctx.fill();
        }
      });
      ctx.setLineDash([]);

      // Pins e tags juntos, do mais longe ao mais perto.
      const cena: { z: number; d: () => void }[] = [];
      for (const { pin, y, amassado } of posPins) {
        const p = projetar({ x: pin.x, y, z: pin.z });
        cena.push({
          z: p.z,
          d: () => desenharPin(p.x, p.y, p.k * 0.32 * pin.escala, amassado, nevoa(p.z)),
        });
      }
      for (const tag of tags) {
        const ty = tag.y + Math.sin(t * 1.1 + tag.fase) * 0.5;
        const p = projetar({ x: tag.x, y: ty, z: tag.z });
        cena.push({
          z: p.z,
          d: () =>
            desenharTag(
              p.x,
              p.y,
              p.k * 0.38,
              t * tag.giro + tag.fase,
              t + tag.fase,
              nevoa(p.z) * 0.95,
            ),
        });
      }
      cena.sort((a, b) => b.z - a.z).forEach((c) => c.d());
      ctx.globalAlpha = 1;
    }

    const quadro = (agora: number) => {
      desenhar((agora - inicio) / 1000);
      raf = requestAnimationFrame(quadro);
    };

    const aoMover = (e: PointerEvent) => {
      mouse.alvoX = (e.clientX / window.innerWidth) * 2 - 1;
      mouse.alvoY = (e.clientY / window.innerHeight) * 2 - 1;
    };

    const aoVisibilidade = () => {
      if (document.hidden) {
        cancelAnimationFrame(raf);
        pausadoEm = performance.now();
      } else if (!movimentoReduzido) {
        inicio += performance.now() - pausadoEm;
        raf = requestAnimationFrame(quadro);
      }
    };

    const observador = new ResizeObserver(redimensionar);
    observador.observe(canvas);
    const observadorTema = new MutationObserver(() => {
      cores = lerCores(canvas);
      if (movimentoReduzido) desenhar(4);
    });
    observadorTema.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "class", "style"],
    });

    redimensionar();
    if (movimentoReduzido) {
      desenhar(4);
    } else {
      raf = requestAnimationFrame(quadro);
      window.addEventListener("pointermove", aoMover, { passive: true });
      document.addEventListener("visibilitychange", aoVisibilidade);
    }

    return () => {
      cancelAnimationFrame(raf);
      observador.disconnect();
      observadorTema.disconnect();
      window.removeEventListener("pointermove", aoMover);
      document.removeEventListener("visibilitychange", aoVisibilidade);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={className ?? "pointer-events-none absolute inset-0 -z-10 h-full w-full"}
    />
  );
}
