"use client";

/**
 * O MAPA DA BUSCA: a pessoa clica num ponto e a busca fica num círculo em
 * volta dele (`lib/prospecting/area-da-busca.ts`).
 *
 * O Leaflet 1.9.4 é servido de `public/vendor/leaflet` (BSD-2) e só carrega
 * quando a pessoa abre o mapa: quem busca pela cidade não baixa nada. Os
 * blocos e a geocodificação são do OpenStreetMap, chamados pelo NAVEGADOR e só
 * quando a pessoa clica ou pede para achar a cidade no mapa (a política do
 * Nominatim pede volume baixo). O servidor nunca fala com eles.
 */
import { useEffect, useRef, useState } from "react";

import { useT } from "@/hooks/i18n/useT";

import "./mapa-da-busca.css";

export interface PontoDoMapa {
  lat: number;
  lon: number;
}

/** A cor de destaque do tema (`--primary`), para o círculo, porque o Leaflet não lê CSS. */
function corDeDestaque(): string {
  return (
    getComputedStyle(document.documentElement).getPropertyValue("--primary").trim() ||
    "currentColor"
  );
}

/** Centro de partida antes do primeiro clique: o mapa do Brasil inteiro. */
const CENTRO_INICIAL: [number, number] = [-14.235, -51.925];
const ZOOM_INICIAL = 4;

/** Só o pedaço do Leaflet que esta tela usa. */
interface Camada {
  addTo(mapa: MapaLeaflet): Camada;
  remove(): void;
  getBounds(): unknown;
}
interface MapaLeaflet {
  on(evento: "click", fn: (e: { latlng: { lat: number; lng: number } }) => void): void;
  flyToBounds(limites: unknown, opcoes: object): void;
  remove(): void;
}
interface Leaflet {
  map(
    el: HTMLElement,
    opcoes: object,
  ): MapaLeaflet & { setView(c: [number, number], z: number): MapaLeaflet };
  tileLayer(url: string, opcoes: object): Camada;
  control: { zoom(opcoes: object): { addTo(m: MapaLeaflet): void } };
  circle(c: [number, number], opcoes: object): Camada;
  marker(c: [number, number], opcoes: object): Camada;
  divIcon(opcoes: object): unknown;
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

/** As coordenadas de um local digitado. `null` quando o serviço não reconhece. */
export async function geocodificar(texto: string, idioma: string): Promise<PontoDoMapa | null> {
  const r = await fetch(
    `https://nominatim.openstreetmap.org/search?format=json&limit=1&accept-language=${encodeURIComponent(idioma)}&q=${encodeURIComponent(texto)}`,
  );
  if (!r.ok) return null;
  const [achado] = (await r.json()) as { lat: string; lon: string }[];
  if (!achado) return null;
  const ponto = { lat: Number(achado.lat), lon: Number(achado.lon) };
  return Number.isFinite(ponto.lat) && Number.isFinite(ponto.lon) ? ponto : null;
}

/** O nome legível de um ponto clicado: "Batel, Curitiba". `null` quando não há nome. */
export async function nomeDoPonto(p: PontoDoMapa, idioma: string): Promise<string | null> {
  const r = await fetch(
    `https://nominatim.openstreetmap.org/reverse?format=json&zoom=14&accept-language=${encodeURIComponent(idioma)}&lat=${p.lat}&lon=${p.lon}`,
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

export function MapaDaBusca({
  centro,
  raioKm,
  aoEscolherPonto,
}: {
  centro: PontoDoMapa | null;
  raioKm: number;
  aoEscolherPonto: (p: PontoDoMapa) => void;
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
        const mapa = L.map(caixa.current, { zoomControl: false }).setView(
          CENTRO_INICIAL,
          ZOOM_INICIAL,
        );
        L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
          // A política de uso dos blocos pede a atribuição com link para a página de direitos.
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
    const cor = corDeDestaque();
    const circulo = L.circle(posicao, {
      radius: raioKm * 1000,
      color: cor,
      weight: 1.5,
      dashArray: "6 6",
      fillColor: cor,
      fillOpacity: 0.08,
      interactive: false,
    }).addTo(mapa);
    const marca = L.marker(posicao, {
      interactive: false,
      icon: L.divIcon({
        className: "",
        html: '<span class="mapa-da-busca__centro"></span>',
        iconSize: [34, 34],
        iconAnchor: [17, 17],
      }),
    }).addTo(mapa);
    mapa.flyToBounds(circulo.getBounds(), { padding: [24, 24], duration: 0.6 });
    return () => {
      circulo.remove();
      marca.remove();
    };
  }, [motor, centro, raioKm]);

  return (
    <div
      className="mapa-da-busca relative isolate h-64 overflow-hidden rounded-md border"
      data-testid="prospecting-mapa"
    >
      <div ref={caixa} className="h-full w-full" />
      {falhou ? (
        <p className="absolute inset-x-3 top-3 rounded-md bg-card p-2 text-center text-xs text-destructive">
          {t("Não foi possível carregar o mapa. A busca pela cidade continua funcionando.")}
        </p>
      ) : null}
    </div>
  );
}
