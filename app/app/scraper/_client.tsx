"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import {
  FILA_PARADA_MS,
  LIMITE_DE_BUSCAS_ATIVAS,
  LIMITES_DE_TEMPO_EM_MINUTOS,
  lerEmpresas,
  melhoresLeads,
  MINUTOS_ESTIMADOS,
  pontuacaoDoLead,
  presencaOnline,
  QUANTIDADES_DA_BUSCA,
  RAIO_MAXIMO_KM,
  RAIO_MINIMO_KM,
  temWhatsapp,
  type EmpresaEncontrada,
  type QuantidadeDaBusca,
  type SituacaoDaBusca,
} from "@/lib/scraper/regras";
import {
  CheckCircle,
  CircleNotch,
  DownloadSimple,
  EnvelopeSimple,
  MagnifyingGlass,
  MapPin,
  PaperPlaneTilt,
  WhatsappLogo,
} from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

import { geocodificar, MapaDoScraper, nomeDoPonto, type Ponto } from "./_mapa";

interface Busca {
  id: string;
  nicho: string;
  local: string;
  quantidade: number;
  modo: "normal" | "email" | "enriquecer";
  situacao: SituacaoDaBusca;
  erro: string | null;
  empresas: unknown;
  importadas: string[] | null;
  created_at: string;
}

type Filtro = "todas" | "sem_site" | "rede_social" | "whatsapp" | "email";

const QUANTOS_MELHORES = 25;
const CHAVE = ["scraper-buscas"];

function passaNoFiltro(empresa: EmpresaEncontrada, filtro: Filtro) {
  if (filtro === "whatsapp") return temWhatsapp(empresa);
  if (filtro === "email") return !!empresa.emails.trim();
  if (filtro === "todas") return true;
  return presencaOnline(empresa.website) === filtro;
}

/** `;` e BOM: é o que o Excel em português abre certo. O `'` impede célula virar fórmula. */
function baixarPlanilha(empresas: EmpresaEncontrada[], nome: string) {
  const celula = (valor: string | number) => {
    const texto = String(valor);
    const seguro = /^[=+\-@]/.test(texto) ? `'${texto}` : texto;
    return `"${seguro.replace(/"/g, '""')}"`;
  };
  const linhas = [
    ["Empresa", "Telefone", "Site", "E-mail", "Nota", "Avaliações", "Endereço", "Google Maps"],
    ...empresas.map((e) => [e.title, e.phone, e.website, e.emails, e.review_rating, e.review_count, e.address, e.link]),
  ];
  const conteudo = linhas.map((linha) => linha.map(celula).join(";")).join("\r\n");
  const url = URL.createObjectURL(new Blob([`﻿${conteudo}`], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `${nome}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

function Linha({ titulo, ajuda, children }: { titulo: string; ajuda?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b px-4 py-3 last:border-b-0">
      <div className="min-w-0">
        <p className="text-sm font-medium">{titulo}</p>
        {ajuda ? <p className="mt-0.5 text-xs text-muted-foreground">{ajuda}</p> : null}
      </div>
      {children}
    </div>
  );
}

function Numero({ rotulo, valor, ativo, aoClicar }: { rotulo: string; valor: number; ativo: boolean; aoClicar: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={ativo}
      onClick={aoClicar}
      className={cn(
        "rounded-xl border bg-card p-3 text-left transition-colors hover:border-primary/50",
        ativo && "border-primary/70 ring-1 ring-primary/40",
      )}
    >
      <p className="text-2xl font-semibold tabular-nums">{valor}</p>
      <p className="mt-0.5 text-xs text-muted-foreground">{rotulo}</p>
    </button>
  );
}

export function Scraper() {
  const t = useT();
  const queryClient = useQueryClient();
  const [nicho, setNicho] = useState("");
  const [local, setLocal] = useState("");
  const [quantidade, setQuantidade] = useState<QuantidadeDaBusca>(60);
  const [modo, setModo] = useState<"normal" | "email">("normal");
  const [vista, setVista] = useState<"mapa" | "painel">("mapa");
  const [centro, setCentro] = useState<Ponto | null>(null);
  const [raioKm, setRaioKm] = useState(5);
  const [idioma, setIdioma] = useState<"pt" | "en" | "es">("pt");
  const [limite, setLimite] = useState<string>("auto");
  const relogioDoLocal = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pedidoDoLocal = useRef<AbortController | null>(null);
  const ultimoClique = useRef(0);
  const [buscaId, setBuscaId] = useState<string | null>(null);
  const [filtro, setFiltro] = useState<Filtro>("todas");
  const [escolhidos, setEscolhidos] = useState<Set<string>>(new Set());
  const [funilId, setFunilId] = useState<string | null>(null);
  const [etapaId, setEtapaId] = useState<string | null>(null);
  const [agora, setAgora] = useState(() => Date.now());

  const consulta = useQuery({
    queryKey: CHAVE,
    queryFn: () => apiClient.get<{ data: Busca[] }>("/api/v1/scraper").then((r) => r.data),
    refetchInterval: (q) =>
      q.state.data?.some((b) => b.situacao === "na_fila" || b.situacao === "buscando") ? 5_000 : false,
  });
  const buscas = useMemo(() => consulta.data ?? [], [consulta.data]);
  const busca = buscas.find((b) => b.id === buscaId) ?? buscas[0] ?? null;
  const empresas = useMemo(
    () =>
      lerEmpresas(busca?.empresas).sort((a, b) => pontuacaoDoLead(b) - pontuacaoDoLead(a)),
    [busca?.empresas],
  );
  const visiveis = empresas.filter((e) => passaNoFiltro(e, filtro));
  const importadas = useMemo(() => new Set(busca?.importadas ?? []), [busca?.importadas]);

  const funis = useQuery({
    queryKey: ["scraper-funis"],
    queryFn: () => apiClient.get<{ data: { id: string; name: string }[] }>("/api/v1/pipelines").then((r) => r.data),
    staleTime: 60_000,
  });
  const funilEfetivo = funilId ?? funis.data?.find((f) => /cold call/i.test(f.name))?.id ?? funis.data?.[0]?.id ?? null;
  const etapas = useQuery({
    queryKey: ["scraper-etapas", funilEfetivo],
    queryFn: () =>
      apiClient.get<{ data: { id: string; name: string }[] }>(`/api/v1/pipelines/${funilEfetivo}/stages`).then((r) => r.data),
    enabled: !!funilEfetivo,
    staleTime: 60_000,
  });
  const etapaEfetiva =
    etapaId && etapas.data?.some((e) => e.id === etapaId) ? etapaId : (etapas.data?.[0]?.id ?? null);

  const emAndamento = busca?.situacao === "na_fila" || busca?.situacao === "buscando";
  useEffect(() => {
    if (!emAndamento) return;
    const relogio = setInterval(() => setAgora(Date.now()), 15_000);
    return () => clearInterval(relogio);
  }, [emAndamento]);
  const filaParada =
    busca?.situacao === "na_fila" && agora - new Date(busca.created_at).getTime() > FILA_PARADA_MS;

  const pedir = useMutation({
    mutationFn: async () => {
      const termos = [...new Set(nicho.split(",").map((n) => n.trim()).filter((n) => n.length >= 2))];
      if (termos.length > LIMITE_DE_BUSCAS_ATIVAS) {
        toast.info(`${t("Vão só as")} ${LIMITE_DE_BUSCAS_ATIVAS} ${t("primeiras: mais buscas ao mesmo tempo fazem o Google travar.")}`);
      }
      const ponto = centro ?? (await geocodificar(local).catch(() => null));
      if (ponto && !centro) setCentro(ponto);
      let ultima: Busca | null = null;
      for (const termo of termos.slice(0, LIMITE_DE_BUSCAS_ATIVAS)) {
        ultima = await apiClient
          .post<{ data: Busca }>("/api/v1/scraper", {
            nicho: termo,
            local,
            quantidade,
            modo,
            lat: ponto?.lat ?? null,
            lon: ponto?.lon ?? null,
            raio_km: raioKm,
            idioma,
            limite_minutos: limite === "auto" ? null : Number(limite),
          })
          .then((r) => r.data);
      }
      return ultima;
    },
    onSuccess: (nova) => {
      if (!nova) return;
      setBuscaId(nova.id);
      setFiltro("todas");
      setEscolhidos(new Set());
      setAgora(Date.now());
      void queryClient.invalidateQueries({ queryKey: CHAVE });
    },
    onError: showApiError,
  });

  const importar = useMutation({
    mutationFn: () =>
      apiClient
        .post<{ data: { criados: number; ja_no_funil: number; bloqueados: number; erros: number } }>(
          "/api/v1/scraper/importar",
          { busca_id: busca?.id, links: [...escolhidos], pipeline_id: funilEfetivo, stage_id: etapaEfetiva },
        )
        .then((r) => r.data),
    onSuccess: (resumo) => {
      toast.success(`${resumo.criados} ${t("leads enviados para o CRM")}`, {
        description:
          [
            resumo.ja_no_funil ? `${resumo.ja_no_funil} ${t("já estavam no funil")}` : "",
            resumo.bloqueados ? `${resumo.bloqueados} ${t("pediram para não receber contato")}` : "",
            resumo.erros ? `${resumo.erros} ${t("não puderam entrar")}` : "",
          ]
            .filter(Boolean)
            .join(" · ") || undefined,
      });
      setEscolhidos(new Set());
      void queryClient.invalidateQueries({ queryKey: CHAVE });
    },
    onError: showApiError,
  });

  const semEmail = useQuery({
    queryKey: [...CHAVE, "com-site-sem-email"],
    queryFn: () => apiClient.get<{ data: { com_site_sem_email: number } }>("/api/v1/scraper/enriquecer").then((r) => r.data.com_site_sem_email),
    refetchInterval: emAndamento ? 10_000 : false,
  });
  const enriquecer = useMutation({
    mutationFn: () => apiClient.post<{ data: { id: string } }>("/api/v1/scraper/enriquecer", {}).then((r) => r.data),
    onSuccess: (nova) => {
      setBuscaId(nova.id);
      setFiltro("todas");
      setAgora(Date.now());
      void queryClient.invalidateQueries({ queryKey: CHAVE });
    },
    onError: showApiError,
  });
  const salvarEmails = useMutation({
    mutationFn: () =>
      apiClient
        .post<{ data: { novos: number; atualizados: number; ja_tinham: number; erros: number; etiqueta: string } }>("/api/v1/scraper/emails", { busca_id: busca?.id })
        .then((r) => r.data),
    onSuccess: (r) => {
      toast.success(`${r.novos + r.atualizados} ${t("e-mails salvos no CRM")}`, {
        description: `${t("Os contatos ficaram com a etiqueta")} "${r.etiqueta}".${r.ja_tinham ? ` ${r.ja_tinham} ${t("já estavam lá.")}` : ""}`,
      });
      void queryClient.invalidateQueries({ queryKey: CHAVE });
    },
    onError: showApiError,
  });

  function mudarLocal(valor: string) {
    ultimoClique.current += 1;
    setLocal(valor);
    setCentro(null);
    if (relogioDoLocal.current) clearTimeout(relogioDoLocal.current);
    pedidoDoLocal.current?.abort();
    if (valor.trim().length < 3) return;
    relogioDoLocal.current = setTimeout(() => {
      const pedido = new AbortController();
      pedidoDoLocal.current = pedido;
      geocodificar(valor, pedido.signal)
        .then((p) => {
          if (p) setCentro(p);
        })
        .catch(() => undefined);
    }, 650);
  }

  function escolherPonto(p: Ponto) {
    setCentro(p);
    if (relogioDoLocal.current) clearTimeout(relogioDoLocal.current);
    pedidoDoLocal.current?.abort();
    // O campo nunca fica vazio: as coordenadas valem até o nome do lugar chegar, se chegar.
    setLocal(`${p.lat.toFixed(4)}, ${p.lon.toFixed(4)}`);
    const clique = (ultimoClique.current += 1);
    void nomeDoPonto(p)
      .then((nome) => {
        if (nome && clique === ultimoClique.current) setLocal(nome);
      })
      .catch(() => undefined);
  }

  function alternar(link: string) {
    setEscolhidos((atual) => {
      const novo = new Set(atual);
      if (novo.has(link)) novo.delete(link);
      else novo.add(link);
      return novo;
    });
  }

  const rotuloDaSituacao: Record<SituacaoDaBusca, string> = {
    na_fila: t("Na fila"),
    buscando: t("Buscando"),
    concluida: t("Concluída"),
    falhou: t("Falhou"),
  };
  const contar = (f: Filtro) => empresas.filter((e) => passaNoFiltro(e, f)).length;

  const seletorDeVista = (
    <div className="flex shrink-0 gap-1 rounded-xl bg-muted p-1" role="tablist" aria-label={t("Vista do Scraper")} data-testid="scraper-vista">
      {(
        [
          ["mapa", t("Mapa")],
          ["painel", t("Painel")],
        ] as const
      ).map(([valor, rotulo]) => (
        <button
          key={valor}
          type="button"
          role="tab"
          aria-selected={vista === valor}
          onClick={() => setVista(valor)}
          className={cn(
            "min-h-10 rounded-lg px-3.5 text-sm font-medium transition-colors",
            vista === valor ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {rotulo}
        </button>
      ))}
    </div>
  );

  if (vista === "mapa") {
    const semPosicao =
      busca?.situacao === "concluida" && empresas.length > 0 && !empresas.some((e) => e.latitude !== 0 || e.longitude !== 0);
    return (
      <div className="relative flex flex-col lg:block lg:h-[calc(100dvh-8.75rem)] lg:min-h-[620px]" data-testid="scraper-tela-mapa">
        <MapaDoScraper
          centro={centro}
          raioKm={raioKm}
          empresas={empresas}
          aoEscolherPonto={escolherPonto}
          className="relative h-[42dvh] w-full overflow-hidden lg:absolute lg:inset-0 lg:h-full lg:rounded-2xl"
        />
        {semPosicao ? (
          <p className="absolute right-3 top-3 z-10 max-w-64 rounded-lg bg-card px-3 py-2 text-xs text-muted-foreground shadow-[0_6px_18px_rgba(0,0,0,0.45)] lg:bottom-3 lg:left-[452px] lg:right-auto lg:top-auto">
            {t("Esta busca é antiga e não tem posição no mapa. As próximas aparecem aqui.")}
          </p>
        ) : null}

        <aside className="relative z-10 mx-3 -mt-5 mb-4 flex flex-col rounded-2xl border bg-card shadow-[0_14px_36px_rgba(0,0,0,0.5)] lg:absolute lg:inset-y-4 lg:left-4 lg:m-0 lg:w-[420px]">
          <header className="flex items-center gap-3 p-4 pb-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground" aria-hidden><MagnifyingGlass size={20} weight="bold" /></span>
            <div className="min-w-0 flex-1">
              <h1 className="truncate !text-lg font-semibold tracking-tight">{t("Scraper")}</h1>
              <p className="truncate text-xs text-muted-foreground">{t("Empresas do Google Maps")}</p>
            </div>
            {seletorDeVista}
          </header>

          <form
            className="flex min-h-0 flex-1 flex-col"
            onSubmit={(e) => {
              e.preventDefault();
              pedir.mutate();
            }}
          >
            <div className="flex flex-col gap-3 px-4 pb-4 lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
              <div className="rounded-xl border">
                <label className="flex items-center gap-2.5 border-b px-3">
                  <MagnifyingGlass size={18} className="shrink-0 text-muted-foreground" aria-hidden />
                  <span className="sr-only">{t("O que você procura?")}</span>
                  <input
                    value={nicho}
                    onChange={(e) => setNicho(e.target.value)}
                    placeholder={t("O que você procura?")}
                    required
                    minLength={2}
                    maxLength={200}
                    className="h-12 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
                  />
                </label>
                <label className="flex items-center gap-2.5 px-3">
                  <MapPin size={18} className="shrink-0 text-muted-foreground" aria-hidden />
                  <span className="sr-only">{t("Onde?")}</span>
                  <input
                    value={local}
                    onChange={(e) => mudarLocal(e.target.value)}
                    placeholder={t("Onde? Bairro, cidade")}
                    required
                    minLength={2}
                    maxLength={160}
                    className="h-12 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
                  />
                </label>
              </div>
              <p className="px-1 text-xs text-muted-foreground">
                {t("Ex.: dentista em Batel, Curitiba. Várias buscas? Separe os nichos por vírgula. Você também pode clicar no mapa.")}
              </p>

              <div className="rounded-xl border">
                <Linha titulo={t("Quantidade")} ajuda={`${t("Aproximado, leva")} ~${MINUTOS_ESTIMADOS[quantidade]} min`}>
                  <div className="flex shrink-0 gap-1">
                    {QUANTIDADES_DA_BUSCA.map((q) => (
                      <button
                        key={q}
                        type="button"
                        aria-pressed={quantidade === q}
                        onClick={() => setQuantidade(q)}
                        className={cn(
                          "min-h-11 min-w-10 rounded-lg border px-2 text-sm tabular-nums transition-colors lg:min-h-9",
                          quantidade === q ? "border-primary bg-primary font-semibold text-primary-foreground" : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {q === 200 ? "200+" : q}
                      </button>
                    ))}
                  </div>
                </Linha>
                <div className="border-b px-4 py-3">
                  <div className="flex items-baseline justify-between">
                    <label htmlFor="scraper-raio" className="text-sm font-medium">
                      {t("Raio")}
                    </label>
                    <span className="text-sm font-medium tabular-nums">{raioKm} km</span>
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">{t("Área da busca em volta do local")}</p>
                  <input
                    id="scraper-raio"
                    type="range"
                    min={RAIO_MINIMO_KM}
                    max={RAIO_MAXIMO_KM}
                    value={raioKm}
                    onChange={(e) => setRaioKm(Number(e.target.value))}
                    className="mt-2 h-6 w-full accent-[var(--primary)]"
                  />
                </div>
                <Linha titulo={t("Idioma")} ajuda={t("Das categorias e endereços")}>
                  <Select value={idioma} onValueChange={(v) => setIdioma(v as typeof idioma)}>
                    <SelectTrigger aria-label={t("Idioma")} className="w-32 shrink-0">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="pt">{t("Português")}</SelectItem>
                      <SelectItem value="en">{t("Inglês")}</SelectItem>
                      <SelectItem value="es">{t("Espanhol")}</SelectItem>
                    </SelectContent>
                  </Select>
                </Linha>
                <Linha titulo={t("Scraper Mail")} ajuda={t("Devolve só as empresas com e-mail. Peça 120 ou 200.")}>
                  <Switch
                    checked={modo === "email"}
                    onCheckedChange={(ligado) => setModo(ligado ? "email" : "normal")}
                    aria-label={t("Scraper Mail")}
                    data-testid="scraper-mail"
                  />
                </Linha>
                <Linha titulo={t("Limite de tempo")} ajuda={t("Para a busca mesmo se não terminar")}>
                  <Select value={limite} onValueChange={setLimite}>
                    <SelectTrigger aria-label={t("Limite de tempo")} className="w-32 shrink-0">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="auto">{t("Automático")}</SelectItem>
                      {LIMITES_DE_TEMPO_EM_MINUTOS.map((m) => (
                        <SelectItem key={m} value={String(m)}>
                          {m} min
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Linha>
              </div>

              {modo === "email" && (semEmail.data ?? 0) > 0 ? (
                <Button type="button" variant="outline" className="gap-1.5" disabled={enriquecer.isPending} onClick={() => enriquecer.mutate()} data-testid="scraper-enriquecer">
                  <EnvelopeSimple size={16} aria-hidden />
                  {t("Buscar nos leads que já têm site")} ({semEmail.data})
                </Button>
              ) : null}
            </div>

            <div className="flex flex-col gap-2 border-t p-4">
              {busca ? (
                <div className="flex items-center gap-2 text-xs" role="status" data-testid="scraper-situacao">
                  {emAndamento ? <CircleNotch size={14} className="shrink-0 animate-spin text-primary" aria-hidden /> : null}
                  <p className={cn("min-w-0 flex-1 truncate", busca.situacao === "falhou" ? "text-destructive" : "text-muted-foreground")}>
                    {busca.situacao === "concluida"
                      ? `${empresas.length} ${t("empresas")}: ${busca.nicho}, ${busca.local}`
                      : busca.situacao === "falhou"
                        ? (busca.erro ?? t("A busca falhou. Tente de novo."))
                        : filaParada
                          ? t("A ponte do Scraper não respondeu. Confira se ela está rodando no servidor.")
                          : `${rotuloDaSituacao[busca.situacao]}: ${busca.nicho}, ${busca.local}`}
                  </p>
                  <button type="button" className="shrink-0 font-medium text-primary underline-offset-2 hover:underline" onClick={() => setVista("painel")}>
                    {t("Ver no painel")}
                  </button>
                </div>
              ) : null}
              <Button type="submit" disabled={pedir.isPending} className="h-12 gap-1.5 text-base">
                <MagnifyingGlass size={18} aria-hidden />
                {modo === "email" ? t("Buscar e-mails") : t("Buscar empresas")}
              </Button>
            </div>
          </form>
        </aside>
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 p-4 sm:p-6">
      <header className="flex items-center gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground" aria-hidden><MagnifyingGlass size={22} weight="bold" /></span>
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-semibold tracking-tight">{t("Scraper")}</h1>
          <p className="text-sm text-muted-foreground">
            {t("Ache empresas por nicho e região e leve as melhores para o funil.")}
          </p>
        </div>
        {seletorDeVista}
      </header>

      {consulta.isLoading ? (
        <Skeleton className="h-40 rounded-xl" />
      ) : consulta.isError ? (
        <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-6 text-center">
          <p className="text-sm font-medium text-destructive">{t("Não foi possível carregar as buscas.")}</p>
          <Button variant="outline" className="mt-3" onClick={() => void consulta.refetch()}>
            {t("Tentar novamente")}
          </Button>
        </div>
      ) : !busca ? (
        <div className="rounded-xl border border-dashed p-10 text-center">
          <p className="text-sm font-medium">{t("Nenhuma busca ainda")}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("Digite um nicho e uma região. A primeira busca costuma demorar um pouco mais.")}
          </p>
        </div>
      ) : (
        <>
          {buscas.length > 1 ? (
            <div className="flex gap-2 overflow-x-auto pb-1">
              {buscas.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  aria-pressed={b.id === busca.id}
                  onClick={() => {
                    setBuscaId(b.id);
                    setFiltro("todas");
                    setEscolhidos(new Set());
                  }}
                  className={cn(
                    "shrink-0 rounded-full border px-3 py-1.5 text-xs transition-colors hover:border-primary/50",
                    b.id === busca.id ? "border-primary/70 bg-primary/10 text-foreground" : "text-muted-foreground",
                  )}
                >
                  {b.modo === "email" ? "✉ " : ""}
                  {b.nicho} · {b.local}
                </button>
              ))}
            </div>
          ) : null}

          {emAndamento ? (
            <div className="flex items-start gap-3 rounded-xl border bg-card p-4" role="status">
              <CircleNotch size={20} className="mt-0.5 shrink-0 animate-spin text-primary" aria-hidden />
              <div>
                <p className="text-sm font-medium">
                  {rotuloDaSituacao[busca.situacao]}: {busca.nicho} · {busca.local}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {filaParada
                    ? t("A ponte do Scraper não respondeu. Confira se ela está rodando no servidor.")
                    : t("Pode levar de 1 a 15 minutos. Você pode sair desta tela: a busca continua.")}
                </p>
              </div>
            </div>
          ) : busca.situacao === "falhou" ? (
            <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive" role="alert">
              {busca.erro ?? t("A busca falhou. Tente de novo.")}
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
                <Numero rotulo={t("Empresas")} valor={empresas.length} ativo={filtro === "todas"} aoClicar={() => setFiltro("todas")} />
                <Numero rotulo={t("Com WhatsApp")} valor={contar("whatsapp")} ativo={filtro === "whatsapp"} aoClicar={() => setFiltro("whatsapp")} />
                <Numero rotulo={t("Sem site")} valor={contar("sem_site")} ativo={filtro === "sem_site"} aoClicar={() => setFiltro("sem_site")} />
                <Numero rotulo={t("Só rede social")} valor={contar("rede_social")} ativo={filtro === "rede_social"} aoClicar={() => setFiltro("rede_social")} />
                <Numero rotulo={t("Com e-mail")} valor={contar("email")} ativo={filtro === "email"} aoClicar={() => setFiltro("email")} />
              </div>

              {busca.modo === "enriquecer" ? (
                <p className="rounded-xl border bg-card p-3 text-sm" data-testid="scraper-enriquecido">
                  <strong className="tabular-nums">{empresas.length}</strong> {t("leads ganharam e-mail no cadastro.")}
                </p>
              ) : (
                contar("email") > 0 && (
                  <div className="flex flex-wrap items-center gap-3 rounded-xl border border-primary/40 bg-primary/5 p-3" data-testid="scraper-salvar-emails">
                    <p className="min-w-0 flex-1 text-sm">
                      <strong className="tabular-nums">{contar("email")}</strong> {t("empresas com e-mail nesta busca.")}
                    </p>
                    <Button className="gap-1.5" disabled={salvarEmails.isPending} onClick={() => salvarEmails.mutate()}>
                      <EnvelopeSimple size={16} aria-hidden />
                      {t("Salvar e-mails no CRM")}
                    </Button>
                  </div>
                )
              )}

              <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-card p-3">
                <Button
                  variant="outline"
                  onClick={() =>
                    setEscolhidos(
                      new Set(
                        melhoresLeads(empresas.filter((e) => !importadas.has(e.link)), QUANTOS_MELHORES).map((e) => e.link),
                      ),
                    )
                  }
                >
                  {t("Selecionar os melhores")}
                </Button>
                <Select value={funilEfetivo ?? undefined} onValueChange={setFunilId}>
                  <SelectTrigger aria-label={t("Funil")} className="w-44">
                    <SelectValue placeholder={t("Funil")} />
                  </SelectTrigger>
                  <SelectContent>
                    {(funis.data ?? []).map((f) => (
                      <SelectItem key={f.id} value={f.id}>
                        {f.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select value={etapaEfetiva ?? undefined} onValueChange={setEtapaId}>
                  <SelectTrigger aria-label={t("Etapa")} className="w-44">
                    <SelectValue placeholder={t("Etapa")} />
                  </SelectTrigger>
                  <SelectContent>
                    {(etapas.data ?? []).map((e) => (
                      <SelectItem key={e.id} value={e.id}>
                        {e.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  className="gap-1.5"
                  disabled={escolhidos.size === 0 || !etapaEfetiva || importar.isPending}
                  onClick={() => importar.mutate()}
                >
                  <PaperPlaneTilt size={16} aria-hidden />
                  {t("Enviar para o CRM")} ({escolhidos.size})
                </Button>
                <Button
                  variant="ghost"
                  className="gap-1.5 sm:ml-auto"
                  disabled={visiveis.length === 0}
                  onClick={() => baixarPlanilha(visiveis, `${busca.nicho} - ${busca.local}`)}
                >
                  <DownloadSimple size={16} aria-hidden />
                  {t("Baixar planilha")}
                </Button>
              </div>

              {visiveis.length === 0 ? (
                <div className="rounded-xl border border-dashed p-10 text-center text-sm text-muted-foreground">
                  {t("Nenhuma empresa neste filtro.")}
                </div>
              ) : (
                <ul className="divide-y rounded-xl border bg-card">
                  {visiveis.map((empresa) => {
                    const jaFoi = importadas.has(empresa.link);
                    const presenca = presencaOnline(empresa.website);
                    return (
                      <li key={empresa.link || empresa.title} className="flex items-start gap-3 p-3">
                        <input
                          type="checkbox"
                          className="mt-1 h-4 w-4 shrink-0 accent-[var(--primary)]"
                          aria-label={`${t("Selecionar")} ${empresa.title}`}
                          checked={escolhidos.has(empresa.link)}
                          disabled={jaFoi || !empresa.link}
                          onChange={() => alternar(empresa.link)}
                        />
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium [overflow-wrap:anywhere]">{empresa.title}</p>
                          <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                            {empresa.phone ? (
                              <span className="inline-flex items-center gap-1">
                                {temWhatsapp(empresa) ? <WhatsappLogo size={12} aria-hidden /> : null}
                                {empresa.phone}
                              </span>
                            ) : (
                              <span>{t("Sem telefone")}</span>
                            )}
                            {empresa.review_count > 0 ? (
                              <span>
                                ★ {empresa.review_rating} ({empresa.review_count})
                              </span>
                            ) : null}
                            <span>
                              {presenca === "sem_site" ? t("Sem site") : presenca === "rede_social" ? t("Só rede social") : t("Tem site")}
                            </span>
                            {empresa.link ? (
                              <a href={empresa.link} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 hover:text-foreground hover:underline">
                                <MapPin size={12} aria-hidden />
                                {t("Ver no mapa")}
                              </a>
                            ) : null}
                          </p>
                        </div>
                        {jaFoi ? (
                          <span className="inline-flex shrink-0 items-center gap-1 text-xs text-primary">
                            <CheckCircle size={14} aria-hidden />
                            {t("No CRM")}
                          </span>
                        ) : (
                          <span className="shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium tabular-nums text-primary" title={t("Pontuação do lead")}>
                            {pontuacaoDoLead(empresa)}
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
