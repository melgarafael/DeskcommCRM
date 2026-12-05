"use client";

import { useEffect, useRef, useState } from "react";

import { useT } from "@/hooks/i18n/useT";
import type { EmpresaEncontrada } from "@/lib/scraper/regras";

import "./mapa.css";

export interface Ponto {
  lat: number;
  lon: number;
}

const ZOOM_MAXIMO_AO_ENQUADRAR = 15;

/** A cor de destaque do tema (`--primary`), para o círculo do raio no Leaflet, que não lê CSS. */
function corDeDestaque(): string {
  return getComputedStyle(document.documentElement).getPropertyValue("--primary").trim() || "currentColor";
}
const CENTRO_INICIAL: [number, number] = [-23.5505, -46.6333];

/** Só o pedaço do Leaflet que esta tela usa. Ele é servido de /vendor e entra só aqui. */
interface Camada {
  addTo(mapa: MapaLeaflet): Camada;
  remove(): void;
  bindPopup(conteudo: HTMLElement): Camada;
  getBounds(): unknown;
}
interface MapaLeaflet {
  on(evento: "click", fn: (e: { latlng: { lat: number; lng: number } }) => void): void;
  flyToBounds(limites: unknown, opcoes: object): void;
  fitBounds(limites: unknown, opcoes: object): void;
  invalidateSize(): void;
  remove(): void;
}
interface Leaflet {
  map(el: HTMLElement, opcoes: object): MapaLeaflet & { setView(c: [number, number], z: number): MapaLeaflet };
  tileLayer(url: string, opcoes: object): Camada;
  control: { zoom(opcoes: object): { addTo(m: MapaLeaflet): void } };
  circle(c: [number, number], opcoes: object): Camada;
  marker(c: [number, number], opcoes: object): Camada;
  divIcon(opcoes: object): unknown;
  latLngBounds(c: [number, number][]): unknown;
}

let carregando: Promise<Leaflet> | null = null;

function carregarLeaflet(): Promise<Leaflet> {
  carregando ??= new Promise((pronto, falhou) => {
    const css = document.createElement("link");
    css.rel = "stylesheet";
    css.href = "/vendor/leaflet/leaflet.css";
    document.head.appendChild(css);
    const js = document.createElement("script");
    js.src = "/vendor/leaflet/leaflet.js";
    js.onload = () => pronto((window as unknown as { L: Leaflet }).L);
    js.onerror = () => {
      carregando = null;
      falhou(new Error("leaflet"));
    };
    document.head.appendChild(js);
  });
  return carregando;
}

/** Acha as coordenadas de um local. Devolve null quando o serviço não reconhece. */
export async function geocodificar(texto: string, signal?: AbortSignal): Promise<Ponto | null> {
  const r = await fetch(
    `https://nominatim.openstreetmap.org/search?format=json&limit=1&accept-language=pt-BR&q=${encodeURIComponent(texto)}`,
    { signal },
  );
  if (!r.ok) return null;
  const [achado] = (await r.json()) as { lat: string; lon: string }[];
  return achado ? { lat: Number(achado.lat), lon: Number(achado.lon) } : null;
}

/** O nome legível de um ponto clicado no mapa: "Batel, Curitiba". */
export async function nomeDoPonto(p: Ponto): Promise<string | null> {
  const r = await fetch(
    `https://nominatim.openstreetmap.org/reverse?format=json&zoom=14&accept-language=pt-BR&lat=${p.lat}&lon=${p.lon}`,
  );
  if (!r.ok) return null;
  const { address: a } = (await r.json()) as { address?: Record<string, string> };
  if (!a) return null;
  const partes = [
    a.suburb ?? a.neighbourhood ?? a.quarter ?? a.city_district ?? a.hamlet,
    a.city ?? a.town ?? a.village ?? a.municipality ?? a.county,
  ].filter(Boolean);
  return partes.join(", ") || a.state || null;
}

function popupDaEmpresa(e: EmpresaEncontrada, t: (texto: string) => string): HTMLElement {
  // Tudo aqui veio de site de terceiros: entra como texto, nunca como HTML.
  const raiz = document.createElement("div");
  const linha = (classe: string, texto: string) => {
    const p = document.createElement("p");
    p.className = classe;
    p.textContent = texto;
    raiz.appendChild(p);
  };
  linha("azy-popup__nome", e.title);
  if (e.category) linha("azy-popup__linha", e.category);
  if (e.review_count > 0) linha("azy-popup__linha", `${e.review_rating} ${t("estrelas")}, ${e.review_count} ${t("avaliações")}`);
  if (e.phone) linha("azy-popup__linha", e.phone);
  if (e.emails) linha("azy-popup__linha", e.emails);
  const acoes = document.createElement("div");
  acoes.className = "azy-popup__acoes";
  for (const [rotulo, url] of [[t("Ver no Google Maps"), e.link], [t("Abrir site"), e.website]] as const) {
    if (!/^https?:\/\//i.test(url)) continue;
    const a = document.createElement("a");
    a.href = url;
    a.target = "_blank";
    a.rel = "noreferrer noopener";
    a.textContent = rotulo;
    acoes.appendChild(a);
  }
  raiz.appendChild(acoes);
  return raiz;
}

export function MapaDoScraper({
  centro,
  raioKm,
  empresas,
  aoEscolherPonto,
  className,
}: {
  centro: Ponto | null;
  raioKm: number;
  empresas: EmpresaEncontrada[];
  aoEscolherPonto: (p: Ponto) => void;
  className?: string;
}) {
  const t = useT();
  const caixa = useRef<HTMLDivElement>(null);
  const [motor, setMotor] = useState<{ L: Leaflet; mapa: MapaLeaflet } | null>(null);
  const [falhou, setFalhou] = useState(false);
  const aoEscolher = useRef(aoEscolherPonto);
  useEffect(() => {
    aoEscolher.current = aoEscolherPonto;
  }, [aoEscolherPonto]);

  useEffect(() => {
    let vivo = true;
    let criado: MapaLeaflet | null = null;
    carregarLeaflet()
      .then((L) => {
        if (!vivo || !caixa.current) return;
        const mapa = L.map(caixa.current, { zoomControl: false }).setView(CENTRO_INICIAL, 12);
        L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
          referrerPolicy: "strict-origin-when-cross-origin",
          maxZoom: 19,
        }).addTo(mapa);
        L.control.zoom({ position: "bottomright" }).addTo(mapa);
        mapa.on("click", (e) => aoEscolher.current({ lat: e.latlng.lat, lon: e.latlng.lng }));
        criado = mapa;
        setMotor({ L, mapa });
      })
      .catch(() => {
        if (vivo) setFalhou(true);
      });
    return () => {
      vivo = false;
      criado?.remove();
    };
  }, []);

  useEffect(() => {
    if (!motor || !centro) return;
    const { L, mapa } = motor;
    const posicao: [number, number] = [centro.lat, centro.lon];
    const circulo = L.circle(posicao, {
      radius: raioKm * 1000,
      color: corDeDestaque(),
      weight: 1.5,
      dashArray: "6 6",
      fillColor: corDeDestaque(),
      fillOpacity: 0.07,
      interactive: false,
    }).addTo(mapa);
    const marca = L.marker(posicao, {
      interactive: false,
      icon: L.divIcon({
        className: "",
        html: '<span class="azy-centro"></span>',
        iconSize: [34, 34],
        iconAnchor: [17, 26],
      }),
    }).addTo(mapa);
    mapa.flyToBounds(circulo.getBounds(), { padding: [40, 40], duration: 0.7 });
    return () => {
      circulo.remove();
      marca.remove();
    };
  }, [motor, centro, raioKm]);

  useEffect(() => {
    if (!motor) return;
    const { L, mapa } = motor;
    const comPosicao = empresas.filter((e) => e.latitude !== 0 || e.longitude !== 0);
    const pinos = comPosicao.map((e) =>
      L.marker([e.latitude, e.longitude], {
        title: e.title,
        icon: L.divIcon({
          className: "",
          html: `<span class="azy-pino${e.phone.trim() ? "" : " azy-pino--sem-telefone"}"></span>`,
          iconSize: [14, 18],
          iconAnchor: [7, 9],
        }),
      })
        .bindPopup(popupDaEmpresa(e, t))
        .addTo(mapa),
    );
    if (comPosicao.length) {
      mapa.fitBounds(L.latLngBounds(comPosicao.map((e) => [e.latitude, e.longitude])), {
        padding: [50, 50],
        maxZoom: ZOOM_MAXIMO_AO_ENQUADRAR,
      });
    }
    return () => pinos.forEach((p) => p.remove());
  }, [motor, empresas, t]);

  return (
    <div className={`azy-mapa isolate ${className ?? ""}`} data-testid="scraper-mapa">
      <div ref={caixa} className="h-full w-full" />
      {falhou ? (
        <p className="absolute inset-x-4 top-4 rounded-lg bg-card p-3 text-center text-sm text-destructive">
          {t("Não foi possível carregar o mapa. A busca continua funcionando.")}
        </p>
      ) : null}
    </div>
  );
}
