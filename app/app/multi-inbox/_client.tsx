"use client";

/**
 * MULTI-INBOX: campanhas de prospecção por vários números, com horário de início.
 *
 * O CRM roda 24 h na VPS, então a campanha pode ser montada à noite e começar
 * sozinha às 7h. A tela tem duas partes: a lista de CAMPANHAS (agendadas, em
 * andamento, encerradas — clicar abre o andamento) e a NOVA CAMPANHA, em 4 passos
 * curtos para quem nunca mexeu: quem recebe → mensagem → números → quando e ritmo.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useT } from "@/hooks/i18n/useT";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useTextoLembrado } from "@/hooks/useTextoLembrado";
import { apiClient } from "@/lib/api/client";
import {
  RITMOS,
  descreverQuando,
  estimarTermino,
  dividirLeads,
  foraDaJanela,
  horaEmBrasilia,
  instanteEmBrasilia,
  intervaloEmSegundos,
  leadsPorHora,
  proximaOcorrencia,
  quantoFalta,
  type IdDoRitmo,
} from "@/lib/campanhas/agenda-multi-inbox";
import { variarAbertura } from "@/lib/campanhas/anti-ban";
import { resolverSpintax } from "@/lib/campanhas/multi-inbox";
import { phoneForDisplay } from "@/lib/channels/phone-variants";
import { Pause, Play, Trash, XCircle } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

interface Inbox {
  id: string;
  numero: number;
  telefone: string | null;
  nome: string | null;
  conectado: boolean;
  idade_dias?: number;
  meta_recomendada?: number;
  enviados_hoje?: number;
  pausado_por_falhas?: boolean;
}

interface DoInbox {
  id: string;
  numero: number | null;
  nome: string | null;
  telefone: string | null;
  conectado: boolean;
  meta: number;
  hoje: number;
  total: number;
  falhas: number;
  sem_whatsapp?: number;
  pausado_por_falhas?: boolean;
  meta_recomendada?: number | null;
  tentativas_hoje: number;
  processados?: number;
}

interface Campanha {
  id: string;
  nome: string;
  status: string;
  criada_em?: string;
  agendada_para?: string | null;
  iniciada_em?: string | null;
  encerrada_em?: string | null;
  mensagem?: string;
  intervalo_min: number | null;
  intervalo_max: number | null;
  sem_janela: boolean;
  total: number;
  enviados: number;
  responderam: number;
  pendentes: number;
  falhas: number;
  sem_whatsapp?: number;
  por_inbox: DoInbox[];
  processados?: number;
  cancelados?: number;
}

interface Dados {
  inboxes: Inbox[];
  listas: { tag: string; quantos: number; presos?: number }[];
  tags_por_contato?: string[][];
  /** Leads presos em outra campanha viva (a nova exclui esses). */
  presos?: { id: string; tags: string[] }[];
  /** Leads que já conversaram no CRM: não são frios, a nova exclui esses. */
  ja_conversaram?: { id: string; tags: string[] }[];
  /** A leitura dos contatos parou no teto: as contagens são parciais. */
  contagem_parcial?: boolean;
  campanha: Campanha | null;
  campanhas?: Campanha[];
}

const CHAVE = ["multi-inbox"];

/**
 * A base legal da prospecção: empresas com contato público, por interesse legítimo.
 * O motor exige o registro (a referência da LIA responde a quem perguntar com base
 * em quê recebeu a mensagem).
 */
const BASE_LEGAL_DA_PROSPECCAO = {
  base_legal: "legitimate_interest",
  lia_ref: "Prospecção de empresas com contato público",
} as const;
const META_PADRAO = 10;

const VARIAVEIS = [
  { rotulo: "Nome", valor: '{{primeiro_nome|"tudo bem"}}' },
  { rotulo: "Empresa", valor: '{{nome|"sua empresa"}}' },
  { rotulo: "Saudação", valor: "{{saudacao}}" },
  { rotulo: "Cidade", valor: '{{contato.cidade|"sua região"}}' },
];

// Hierarquia por cor (pedido de 27/11/2026): o que está vivo grita, o que acabou
// bem fica verde, o que foi interrompido some para o fundo, e rascunho é tracejado.
// `classe` = selo; `barra` = cor do progresso; `cartao` = borda/peso do cartão.
const STATUS: Record<string, { rotulo: string; classe: string; barra: string; cartao: string }> = {
  running: { rotulo: "Enviando", classe: "bg-accent text-accent-foreground", barra: "bg-accent", cartao: "border-accent/70 bg-accent/5" },
  scheduled: { rotulo: "Agendada", classe: "bg-sky-500/20 text-sky-600 dark:text-sky-300", barra: "bg-sky-400", cartao: "border-sky-500/50" },
  paused: { rotulo: "Pausada", classe: "bg-amber-500/20 text-amber-600 dark:text-amber-300", barra: "bg-amber-400", cartao: "border-amber-500/50" },
  preparing: { rotulo: "Preparando", classe: "bg-sky-500/15 text-sky-600 dark:text-sky-300", barra: "bg-sky-400", cartao: "border-sky-500/40" },
  ready: { rotulo: "Pronta", classe: "bg-sky-500/15 text-sky-600 dark:text-sky-300", barra: "bg-sky-400", cartao: "border-sky-500/40" },
  completed: { rotulo: "Concluída", classe: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300", barra: "bg-emerald-500", cartao: "border-emerald-500/30" },
  failed: { rotulo: "Falhou", classe: "bg-destructive text-white", barra: "bg-destructive", cartao: "border-destructive/60" },
  cancelled: { rotulo: "Cancelada", classe: "bg-muted text-text-muted", barra: "bg-text-muted/40", cartao: "border-border opacity-75 hover:opacity-100" },
  draft: { rotulo: "Rascunho", classe: "border border-dashed border-text-muted/60 text-text-muted", barra: "bg-muted", cartao: "border-dashed border-border bg-transparent" },
};
const SEM_STATUS = { rotulo: "", classe: "bg-muted text-text-muted", barra: "bg-accent", cartao: "border-border" };
const ATIVAS = new Set(["scheduled", "running", "paused", "preparing", "ready"]);

/** Como o texto chega para um lead de exemplo (variáveis, variações e a abertura variada do motor). */
function exemplo(texto: string, semente: number): string {
  let i = semente;
  const sortear = () => {
    i += 1;
    const x = Math.sin(i * 91.17) * 43758.5453;
    return x - Math.floor(x);
  };
  const hora = new Date().getHours();
  return variarAbertura(resolverSpintax(texto, sortear), { nome: "Carlos", agora: new Date(), fuso: "America/Sao_Paulo" }, sortear)
    .replace(/\{\{\s*primeiro_nome[^}]*\}\}/g, "Carlos")
    .replace(/\{\{\s*nome[^}]*\}\}/g, "Loja do Carlos")
    .replace(/\{\{\s*saudacao\s*\}\}/g, hora < 12 ? "Bom dia" : hora < 18 ? "Boa tarde" : "Boa noite")
    .replace(/\{\{\s*contato\.cidade[^}]*\}\}/g, "Curitiba");
}

/** Quanto da campanha já foi tratado (saiu ou falhou), sobre TODOS os leads dela. */
function porcentagem(c: { total: number; enviados: number; processados?: number }): number {
  if (c.total <= 0) return 0;
  return Math.min(100, Math.floor(((c.processados ?? c.enviados) / c.total) * 100));
}

const minutos = (s: number | null) => (s == null ? null : Math.round((s / 60) * 10) / 10);

// ─────────────────────────────────────────────────────────────────────────────

export function MultiInbox() {
  const t = useT();
  const q = useQuery({
    queryKey: CHAVE,
    queryFn: async () => (await apiClient.get<{ data: Dados }>("/api/v1/multi-inbox")).data,
    refetchInterval: 8_000,
  });
  const [tela, setTela] = useState<"campanhas" | "nova">("campanhas");
  const [aberta, setAberta] = useState<string | null>(null);
  const campanhas = q.data?.campanhas ?? (q.data?.campanha ? [q.data.campanha] : []);
  const selecionada = campanhas.find((c) => c.id === aberta) ?? null;

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 pb-6" data-testid="multi-inbox">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight text-text">{t("Multi-inbox")}</h1>
          <p className="text-sm text-text-muted">{t("Prospecte por vários números com horário marcado e proteção contra bloqueio.")}</p>
        </div>
        {tela === "campanhas" ? (
          <Button className="min-h-11" onClick={() => setTela("nova")} data-testid="multi-nova">
            <Play size={16} className="mr-1.5" aria-hidden /> {t("Nova campanha")}
          </Button>
        ) : (
          <Button variant="outline" className="min-h-11" onClick={() => setTela("campanhas")}>
            {t("Voltar às campanhas")}
          </Button>
        )}
      </header>

      {q.isLoading ? (
        <Skeleton className="h-96 w-full" />
      ) : q.isError || !q.data ? (
        <p className="rounded-xl border border-border bg-surface p-4 text-sm text-text-muted">{t("Não consegui carregar. Recarregue a página.")}</p>
      ) : tela === "nova" ? (
        <NovaCampanha
          dados={q.data}
          aoCriar={(id) => {
            setTela("campanhas");
            setAberta(id);
          }}
        />
      ) : selecionada ? (
        <Painel campanha={selecionada} aoVoltar={() => setAberta(null)} />
      ) : (
        <ListaDeCampanhas campanhas={campanhas} aoAbrir={setAberta} aoNova={() => setTela("nova")} />
      )}
    </div>
  );
}

// ── Lista ────────────────────────────────────────────────────────────────────

function SeloDeStatus({ status }: { status: string }) {
  const t = useT();
  const s = STATUS[status] ?? { ...SEM_STATUS, rotulo: status };
  return <span className={cn("shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold", s.classe)}>{t(s.rotulo)}</span>;
}

function ListaDeCampanhas({ campanhas, aoAbrir, aoNova }: { campanhas: Campanha[]; aoAbrir: (id: string) => void; aoNova: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const agora = new Date();
  const apagar = useMutation({
    mutationFn: (id: string) => apiClient.delete(`/api/v1/campaigns/${id}`),
    onSuccess: () => {
      toast.success(t("Rascunho apagado."));
      void qc.invalidateQueries({ queryKey: CHAVE });
    },
    onError: showApiError,
  });
  if (campanhas.length === 0) {
    return (
      <section className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-border p-10 text-center" data-testid="multi-painel-vazio">
        <p className="text-base font-semibold text-text">{t("Nenhuma campanha ainda")}</p>
        <p className="max-w-md text-sm text-text-muted">{t("Monte a campanha à noite e deixe o CRM começar sozinho de manhã: escolha os leads, a mensagem, os números e o horário.")}</p>
        <Button className="min-h-11" onClick={aoNova}>
          {t("Criar a primeira campanha")}
        </Button>
      </section>
    );
  }
  const ativas = campanhas.filter((c) => ATIVAS.has(c.status));
  const rascunhos = campanhas.filter((c) => c.status === "draft");
  const antigas = campanhas.filter((c) => !ATIVAS.has(c.status) && c.status !== "draft");
  const cartao = (c: Campanha) => {
    const pct = porcentagem(c);
    const quando = c.agendada_para ? new Date(c.agendada_para) : null;
    const estilo = STATUS[c.status] ?? SEM_STATUS;
    return (
      <li key={c.id} className="relative">
        <button
          type="button"
          onClick={() => aoAbrir(c.id)}
          className={cn("flex w-full flex-col gap-2.5 rounded-2xl border bg-surface p-4 text-left transition hover:border-accent/60", estilo.cartao, c.status === "draft" && "pr-24")}
          data-testid="multi-campanha"
        >
          <div className="flex items-start gap-2">
            <span className="min-w-0 flex-1 truncate font-semibold text-text">{c.nome}</span>
            <SeloDeStatus status={c.status} />
          </div>
          {c.status === "scheduled" && quando ? (
            <p className="text-sm text-text">
              {t("Começa")} <strong>{descreverQuando(quando, agora)}</strong>
              <span className="text-text-muted"> · {quantoFalta(quando, agora)}</span>
            </p>
          ) : null}
          <div className="h-1.5 overflow-hidden rounded-full bg-muted">
            <div className={cn("h-full rounded-full transition-all", estilo.barra)} style={{ width: `${pct}%` }} />
          </div>
          <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-text-muted">
            <span>
              <strong className="tabular-nums text-text">{c.enviados}</strong>/{c.total} {t("enviados")}
            </span>
            <span>
              <strong className="tabular-nums text-text">{c.responderam}</strong> {t("respostas")}
            </span>
            {c.intervalo_min != null ? (
              <span>
                {t("a cada")} {minutos(c.intervalo_min)}–{minutos(c.intervalo_max)} min
              </span>
            ) : null}
          </p>
        </button>
        {c.status === "draft" ? (
          <button
            type="button"
            onClick={() => {
              if (window.confirm(t("Apagar este rascunho? Ele some da lista."))) apagar.mutate(c.id);
            }}
            disabled={apagar.isPending}
            className="absolute bottom-3 right-3 inline-flex min-h-9 items-center gap-1 rounded-lg px-2.5 text-xs font-semibold text-destructive hover:bg-destructive/10"
            data-testid="multi-apagar-rascunho"
          >
            <Trash size={14} /> {t("Apagar")}
          </button>
        ) : null}
      </li>
    );
  };
  return (
    <div className="flex flex-col gap-5">
      {ativas.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold text-text-muted">{t("Em andamento e agendadas")}</h2>
          <ul className="grid gap-3 md:grid-cols-2">{ativas.map(cartao)}</ul>
        </section>
      ) : null}
      {rascunhos.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold text-text-muted">{t("Rascunhos")}</h2>
          <ul className="grid gap-3 md:grid-cols-2">{rascunhos.map(cartao)}</ul>
        </section>
      ) : null}
      {antigas.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold text-text-muted">{t("Encerradas")}</h2>
          <ul className="grid gap-3 md:grid-cols-2">{antigas.map(cartao)}</ul>
        </section>
      ) : null}
    </div>
  );
}

// ── Nova campanha (4 passos) ─────────────────────────────────────────────────


const INICIOS = ["amanha7", "amanha8", "agora", "outro"] as const;
type Inicio = (typeof INICIOS)[number];

function NovaCampanha({ dados, aoCriar }: { dados: Dados; aoCriar: (id: string) => void }) {
  const t = useT();
  const tagDeIdioma = useTagDeIdioma();
  const qc = useQueryClient();
  const [passo, setPasso] = useState(0);
  const passos = [t("Quem recebe"), t("Mensagem"), t("Números"), t("Quando e ritmo")];
  const [nichos, setNichos] = useState<string[]>([]);
  const [nome, setNome] = useTextoLembrado("rascunho:multi-inbox:nome");
  const [texto, setTexto] = useTextoLembrado("rascunho:multi-inbox:texto");
  const [semente, setSemente] = useState(1);
  const [marcados, setMarcados] = useState<Set<string> | null>(null);
  const [metas, setMetas] = useState<Record<string, string>>({});
  const [inicio, setInicio] = useState<Inicio>("amanha7");
  // Relógio em estado (atualiza a cada 30 s): "agora" não é lido direto na renderização.
  const [agoraMs, setAgoraMs] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setAgoraMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  const agoraBr = horaEmBrasilia(new Date(agoraMs));
  const [dia, setDia] = useState(() => horaEmBrasilia(new Date(Date.now() + 86_400_000)).dia);
  const [hora, setHora] = useState("07:00");
  const [ritmo, setRitmo] = useState<IdDoRitmo>("calmo");
  const [minPers, setMinPers] = useState("6");
  const [maxPers, setMaxPers] = useState("12");
  const [semJanela, setSemJanela] = useState(false);
  const campo = useRef<HTMLTextAreaElement>(null);
  const topo = useRef<HTMLDivElement>(null);

  useEffect(() => {
    topo.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [passo]);

  // ── Passo 1: quem recebe
  const naLista = useMemo(() => {
    if (nichos.length === 0) return 0;
    if (!dados.tags_por_contato) return dados.listas.filter((l) => nichos.includes(l.tag)).reduce((s, l) => s + l.quantos, 0);
    const marc = new Set(nichos);
    return dados.tags_por_contato.filter((tags) => tags.some((tag) => marc.has(tag))).length;
  }, [nichos, dados.listas, dados.tags_por_contato]);
  const alternarNicho = (tag: string) =>
    setNichos((atual) => (atual.includes(tag) ? atual.filter((n) => n !== tag) : atual.length >= 10 ? atual : [...atual, tag]));
  // Quantos leads abordar desses nichos (vazio = todos os livres).
  const [quantos, setQuantos] = useState("");
  const quantosN = quantos.trim() === "" ? naLista : Math.min(naLista, Math.max(0, Math.floor(Number(quantos))));
  const quantosValido = Number.isFinite(quantosN) && quantosN >= 1 && quantosN <= naLista;
  // Leads dos nichos marcados que estão presos em outra campanha (pausada, agendada, em andamento).
  const presosNosNichos = useMemo(() => {
    const marc = new Set(nichos);
    return (dados.presos ?? []).filter((p) => p.tags.some((tag) => marc.has(tag)));
  }, [nichos, dados.presos]);
  // Leads dos nichos marcados que já conversaram: saem do recorte junto com os presos.
  const conversaramNosNichos = useMemo(() => {
    const marc = new Set(nichos);
    return (dados.ja_conversaram ?? []).filter((p) => p.tags.some((tag) => marc.has(tag)));
  }, [nichos, dados.ja_conversaram]);
  const campanhasQuePrendem = (dados.campanhas ?? []).filter((c) => ["paused", "scheduled", "running", "ready", "preparing"].includes(c.status) && c.pendentes > 0);
  const encerrar = useMutation({
    mutationFn: (id: string) => apiClient.post(`/api/v1/campaigns/${id}/cancelar`, {}),
    onSuccess: () => {
      toast.success(t("Campanha encerrada. Os leads dela ficaram livres."));
      void qc.invalidateQueries({ queryKey: CHAVE });
    },
    onError: showApiError,
  });

  // ── Passo 2: mensagem
  const previas = useMemo(() => [0, 1, 2].map((k) => exemplo(texto, semente + k * 13)), [texto, semente]);
  function inserir(valor: string) {
    const el = campo.current;
    const ini = el?.selectionStart ?? texto.length;
    const fim = el?.selectionEnd ?? texto.length;
    setTexto(texto.slice(0, ini) + valor + texto.slice(fim));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(ini + valor.length, ini + valor.length);
    });
  }

  // ── Passo 3: números
  const conectados = dados.inboxes.filter((i) => i.conectado);
  const escolhidos = marcados ?? new Set(conectados.filter((i) => !i.pausado_por_falhas).map((i) => i.id));
  const metaDe = (id: string) => metas[id] ?? String(dados.inboxes.find((i) => i.id === id)?.meta_recomendada ?? META_PADRAO);
  const participantes = dados.inboxes.filter((i) => escolhidos.has(i.id));
  const totalPorDia = participantes.reduce((soma, i) => soma + (Number(metaDe(i.id)) || 0), 0);
  const metasValidas = participantes.length > 0 && participantes.every((i) => Number.isInteger(Number(metaDe(i.id))) && Number(metaDe(i.id)) >= 1);
  const acimaDoSeguro = participantes.some((i) => i.meta_recomendada !== undefined && Number(metaDe(i.id)) > i.meta_recomendada);
  function alternar(id: string) {
    const novo = new Set(escolhidos);
    if (novo.has(id)) novo.delete(id);
    else novo.add(id);
    setMarcados(novo);
  }

  // ── Passo 4: quando e ritmo
  const quando = useMemo((): Date | null => {
    const agora = new Date();
    // "Amanhã": a próxima ocorrência contada a partir do fim de hoje.
    const fimDeHoje = instanteEmBrasilia(horaEmBrasilia(agora).dia, 23, 59);
    if (inicio === "agora") return null;
    if (inicio === "amanha7") return proximaOcorrencia(7, 0, fimDeHoje);
    if (inicio === "amanha8") return proximaOcorrencia(8, 0, fimDeHoje);
    const [h, m] = hora.split(":").map(Number);
    if (!dia || !Number.isFinite(h) || !Number.isFinite(m)) return null;
    return instanteEmBrasilia(dia, h!, m!);
  }, [inicio, dia, hora]);
  const quandoNoPassado = inicio === "outro" && (!quando || quando.getTime() <= agoraMs + 60_000);
  const preset = RITMOS.find((r) => r.id === ritmo);
  const minMin = preset ? preset.min : Number(minPers.replace(",", "."));
  const maxMin = preset ? preset.max : Number(maxPers.replace(",", "."));
  const intervalo = intervaloEmSegundos(minMin, maxMin);
  const horaInicio = quando ? horaEmBrasilia(quando).h : agoraBr.h;
  const avisoJanela = !semJanela && foraDaJanela(horaInicio);
  // Previsão de término (pedido de 27/11/2026): mesmo calendário da rodada.
  const termino = intervalo
    ? estimarTermino({ inicio: quando ?? new Date(agoraMs), leads: quantosN, porDia: totalPorDia, mediaMin: (minMin + maxMin) / 2, semJanela })
    : null;
  const textoDoTermino = termino
    ? `${descreverQuando(termino.fim, new Date(agoraMs))}${termino.dias > 1 ? ` · ${termino.dias} ${t("dias")}` : ""}`
    : null;

  // Barato (poucos números): calcula a cada render, sem memo.
  const divisao = dividirLeads(quantosN, participantes.map((i) => ({ id: i.id, meta: Number(metaDe(i.id)) || 0 })));

  const podeAvancar = [nichos.length > 0 && naLista > 0 && quantosValido, texto.trim().length > 0, metasValidas, !!intervalo && !quandoNoPassado][passo]!;

  const criar = useMutation({
    mutationFn: async () => {
      const [principal, ...extras] = participantes;
      const agora = new Date();
      const nomeFinal = `${nome.trim() || t("Campanha")} - ${agora.toLocaleDateString(tagDeIdioma)} ${agora.toLocaleTimeString(tagDeIdioma, { hour: "2-digit", minute: "2-digit" })}`;
      const criada = (
        await apiClient.post<{ data: { id: string } }>("/api/v1/campaigns", {
          name: nomeFinal,
          channel_session_id: principal!.id,
          channel_session_ids: extras.map((i) => i.id),
          message_body: texto,
          velocidade: "gradual",
          ...BASE_LEGAL_DA_PROSPECCAO,
          // Só os livres: quem está preso em outra campanha ou já conversou sai do
          // recorte (e não conta no limite). O teto do schema é 5.000 exclusões.
          audience_filter: {
            com_alguma_tag: nichos,
            limite: quantosN,
            ...(presosNosNichos.length + conversaramNosNichos.length
              ? {
                  excluir_contatos: [...presosNosNichos, ...conversaramNosNichos]
                    .slice(0, 5000)
                    .map((p) => p.id),
                }
              : {}),
          },
          metas_por_inbox: participantes.map((i) => ({ channel_session_id: i.id, meta: Number(metaDe(i.id)) })),
          intervalo_min_segundos: intervalo!.min,
          intervalo_max_segundos: intervalo!.max,
          sem_janela: semJanela,
        })
      ).data;
      try {
        await apiClient.post(`/api/v1/campaigns/${criada.id}/preparar`, {});
        if (quando) await apiClient.post(`/api/v1/campaigns/${criada.id}/agendar`, { scheduled_at: quando.toISOString() });
        else await apiClient.post(`/api/v1/campaigns/${criada.id}/iniciar`, {});
      } catch (erro) {
        // Não deixa rascunho para trás a cada tentativa que falha.
        await apiClient.post(`/api/v1/campaigns/${criada.id}/cancelar`, {}).catch(() => undefined);
        throw erro;
      }
      return criada.id;
    },
    onSuccess: (id) => {
      toast.success(quando ? `${t("Campanha agendada para")} ${descreverQuando(quando, new Date())}.` : t("Campanha iniciada."));
      void qc.invalidateQueries({ queryKey: CHAVE });
      aoCriar(id);
    },
    onError: showApiError,
  });

  const cartao = "flex flex-col gap-3 rounded-2xl border border-border bg-surface p-4 sm:p-5";
  const opcao = (ativo: boolean) =>
    cn(
      "flex min-h-11 flex-col items-start rounded-xl border px-3 py-2.5 text-left transition",
      ativo ? "border-accent bg-accent/10 ring-1 ring-accent/50" : "border-border hover:border-accent/60",
    );

  return (
    <div ref={topo} className="flex scroll-mt-4 flex-col gap-4">
      {/* Os passos */}
      <ol className="grid grid-cols-4 gap-1.5" aria-label={t("Passos")}>
        {passos.map((p, i) => (
          <li key={p}>
            <button
              type="button"
              disabled={i > passo}
              onClick={() => setPasso(i)}
              className={cn("flex w-full flex-col gap-1.5 text-left", i > passo ? "cursor-default opacity-50" : "cursor-pointer")}
              aria-current={i === passo ? "step" : undefined}
            >
              <span className={cn("h-1.5 rounded-full", i <= passo ? "bg-accent" : "bg-muted")} />
              <span className={cn("hidden text-xs font-medium sm:block", i === passo ? "text-text" : "text-text-muted")}>
                {i + 1}. {p}
              </span>
            </button>
          </li>
        ))}
      </ol>
      <p className="text-sm font-semibold text-text sm:hidden">
        {t("Passo")} {passo + 1} {t("de")} 4 · {passos[passo]}
      </p>

      {passo === 0 && (
        <section className={cartao} data-testid="multi-nichos">
          <div>
            <h2 className="text-lg font-semibold text-text">{t("Quem vai receber?")}</h2>
            <p className="text-sm text-text-muted">{t("Marque os nichos. Só entra quem ainda não recebeu contato, e cada lead conta uma vez.")}</p>
          </div>
          {dados.listas.length === 0 ? (
            <p className="text-sm text-text-muted">{t("Nenhum lead com etiqueta esperando contato.")}</p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {dados.listas.map((l) => {
                const marcado = nichos.includes(l.tag);
                return (
                  <button
                    key={l.tag}
                    type="button"
                    aria-pressed={marcado}
                    onClick={() => alternarNicho(l.tag)}
                    data-testid="multi-nicho"
                    className={cn(
                      "min-h-10 rounded-full border px-3.5 text-sm transition-colors",
                      marcado ? "border-accent bg-accent font-semibold text-accent-foreground" : "border-border text-text hover:border-accent",
                    )}
                  >
                    {l.tag} <span className={cn("tabular-nums", marcado ? "opacity-80" : "text-text-muted")}>({l.quantos})</span>
                    {l.presos ? <span className={cn("ml-1 text-[11px]", marcado ? "opacity-80" : "text-amber-500")}>+{l.presos} {t("presos")}</span> : null}
                  </button>
                );
              })}
            </div>
          )}
          <div className="rounded-xl bg-surface-elevated px-4 py-3 text-sm text-text" data-testid="multi-soma">
            <strong className="text-2xl tabular-nums">{naLista}</strong> <span className="text-text-muted">{t("leads livres nesses nichos")}</span>
          </div>

          {presosNosNichos.length > 0 ? (
            <div className="flex flex-col gap-2 rounded-xl bg-amber-500/10 p-3 text-sm">
              <p className="text-amber-700 dark:text-amber-300">
                <strong>{presosNosNichos.length}</strong> {t("leads desses nichos estão presos em outra campanha e ficam de fora. Encerre a campanha para liberar:")}
              </p>
              {campanhasQuePrendem.map((c) => (
                <div key={c.id} className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-text">
                    {c.nome} · <span className="text-text-muted">{t(STATUS[c.status]?.rotulo ?? c.status)} · {c.pendentes} {t("na fila")}</span>
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    className="min-h-9"
                    disabled={encerrar.isPending}
                    onClick={() => {
                      if (window.confirm(t("Encerrar esta campanha? Os leads que ainda não receberam ficam livres para uma campanha nova."))) encerrar.mutate(c.id);
                    }}
                  >
                    {t("Encerrar")}
                  </Button>
                </div>
              ))}
            </div>
          ) : null}

          {naLista > 0 ? (
            <div className="flex flex-col gap-2">
              <label className="text-sm font-semibold text-text" htmlFor="quantos-leads">
                {t("Quantos leads abordar?")}
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  id="quantos-leads"
                  type="number"
                  min={1}
                  max={naLista}
                  inputMode="numeric"
                  className="h-11 w-28 text-center text-base font-semibold"
                  value={quantos === "" ? String(naLista) : quantos}
                  onChange={(e) => setQuantos(e.target.value)}
                />
                <span className="text-sm text-text-muted">
                  {t("de")} {naLista}
                </span>
                {[10, 20, Math.ceil(naLista / 2)]
                  .filter((v, i, arr) => v < naLista && arr.indexOf(v) === i)
                  .map((v) => (
                    <button key={v} type="button" onClick={() => setQuantos(String(v))} className={cn("min-h-9 rounded-full border px-3 text-xs", quantosN === v ? "border-accent bg-accent/15 font-semibold text-text" : "border-border text-text hover:border-accent")}>
                      {v}
                    </button>
                  ))}
                <button type="button" onClick={() => setQuantos("")} className={cn("min-h-9 rounded-full border px-3 text-xs", quantosN === naLista ? "border-accent bg-accent/15 font-semibold text-text" : "border-border text-text hover:border-accent")}>
                  {t("Todos")}
                </button>
              </div>
              {!quantosValido ? <p className="text-xs text-destructive">{t("Escolha entre 1 e o total de leads livres.")}</p> : null}
            </div>
          ) : null}
          <label className="flex flex-col gap-1 text-sm text-text">
            {t("Nome da campanha (opcional)")}
            <Input value={nome} maxLength={80} onChange={(e) => setNome(e.target.value)} placeholder={t("Ex.: Restaurantes de Curitiba")} className="min-h-11" />
          </label>
        </section>
      )}

      {passo === 1 && (
        <section className={cartao}>
          <div>
            <h2 className="text-lg font-semibold text-text">{t("O que vamos dizer?")}</h2>
            <p className="text-sm text-text-muted">{t("Escreva como se fosse para uma pessoa. A saudação do começo já muda sozinha a cada lead.")}</p>
          </div>
          <Textarea ref={campo} rows={6} value={texto} maxLength={4000} onChange={(e) => setTexto(e.target.value)} placeholder={t("Boa tarde, tudo bem? Vi a sua empresa e…")} data-testid="multi-texto" className="text-base" />
          <div className="flex flex-wrap gap-1.5">
            {VARIAVEIS.map((v) => (
              <button key={v.rotulo} type="button" onClick={() => inserir(v.valor)} className="min-h-9 rounded-full border border-border px-3 text-xs text-text hover:border-accent">
                + {t(v.rotulo)}
              </button>
            ))}
          </div>
          {texto.trim() ? (
            <div className="rounded-xl bg-surface-elevated p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs font-medium text-text-muted">{t("Como chega para três leads diferentes")}</span>
                <button type="button" className="text-xs font-medium text-accent underline" onClick={() => setSemente(semente + 7)}>
                  {t("Sortear outros")}
                </button>
              </div>
              <div className="flex flex-col gap-2" data-testid="multi-previa">
                {previas.map((p, k) => (
                  <p key={k} className="w-fit max-w-full whitespace-pre-wrap rounded-2xl rounded-tl-sm bg-accent/10 px-3 py-2 text-sm text-text shadow-sm">
                    {p}
                  </p>
                ))}
              </div>
            </div>
          ) : null}
        </section>
      )}

      {passo === 2 && (
        <section className={cartao} data-testid="multi-inboxes">
          <div>
            <h2 className="text-lg font-semibold text-text">{t("Por quais números?")}</h2>
            <p className="text-sm text-text-muted">{t("Marque os números. Os leads escolhidos são divididos entre eles, respeitando o limite por dia de cada um.")}</p>
          </div>
          {/* Uma conta só, em cima (pedido de 27/11/2026): antes a tela mostrava a meta/dia
              num lugar e a divisão em outro, e não ficava claro qual valia. */}
          {participantes.length > 0 && quantosN > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-accent/40 bg-accent/10 px-4 py-3" data-testid="multi-divisao">
              <p className="text-sm text-text">
                <strong className="text-lg tabular-nums">{quantosN}</strong> {t("leads")} ÷ <strong className="tabular-nums">{participantes.length}</strong> {t("números")}
              </p>
              <p className="text-sm font-semibold text-accent">
                {divisao.dias <= 1 ? t("Tudo sai hoje (em 1 dia)") : `${t("Leva")} ${divisao.dias} ${t("dias")} · ${totalPorDia} ${t("leads por dia")}`}
              </p>
            </div>
          ) : null}
          <ul className="flex flex-col gap-2">
            {dados.inboxes.map((i) => {
              const ativo = escolhidos.has(i.id);
              const acima = ativo && i.meta_recomendada !== undefined && Number(metaDe(i.id)) > i.meta_recomendada;
              const parte = divisao.porNumero.find((d) => d.id === i.id);
              return (
                <li key={i.id} className={cn("flex flex-wrap items-center gap-3 rounded-xl border p-3", ativo ? "border-accent/60 bg-accent/5" : "border-border")}>
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
                    <input type="checkbox" className="size-5 shrink-0 accent-[var(--accent)]" checked={ativo} disabled={!i.conectado} onChange={() => alternar(i.id)} />
                    <span className="min-w-0">
                      <span className="flex flex-wrap items-center gap-1.5 font-semibold text-text">
                        {i.nome?.trim() || `${t("Inbox")} ${i.numero}`}
                        {!i.conectado ? <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-text-muted">{t("desconectado")}</span> : null}
                        {i.pausado_por_falhas ? <span className="rounded-full bg-destructive/15 px-2 py-0.5 text-[11px] font-semibold text-destructive">{t("Pausado hoje: falhas seguidas")}</span> : null}
                      </span>
                      <span className="block truncate text-xs text-text-muted">
                        {i.telefone ? phoneForDisplay(i.telefone) : t("Sem número")}
                        {i.idade_dias !== undefined ? ` · ${i.idade_dias} ${t("dias de uso")}` : ""}
                      </span>
                    </span>
                  </label>
                  <div className="flex shrink-0 flex-col items-center rounded-lg bg-black/20 px-3 py-1.5 text-center" data-testid="multi-parte">
                    <span className="text-[11px] text-text-muted">{t("Vai abordar")}</span>
                    <span className={cn("text-xl font-bold tabular-nums leading-tight", ativo ? "text-accent" : "text-text-muted")}>{ativo && parte ? parte.total : 0}</span>
                    <span className="text-[11px] text-text-muted">
                      {t("leads")}
                      {ativo && parte && divisao.dias > 1 ? ` · ${parte.primeiroDia} ${t("hoje")}` : ""}
                    </span>
                  </div>
                  <label className="flex shrink-0 flex-col items-center gap-0.5 text-[11px] text-text-muted">
                    {t("Limite por dia")}
                    <Input
                      type="number"
                      min={1}
                      inputMode="numeric"
                      className="h-11 w-20 text-center text-base font-semibold"
                      value={metaDe(i.id)}
                      disabled={!ativo}
                      onChange={(e) => setMetas({ ...metas, [i.id]: e.target.value })}
                      aria-label={`${t("Limite por dia")} · ${t("Inbox")} ${i.numero}`}
                    />
                    {i.meta_recomendada !== undefined ? (
                      <span className={cn(acima ? "font-semibold text-amber-500" : "")}>
                        {acima ? t("acima do seguro") : t("seguro")}: {i.meta_recomendada}
                      </span>
                    ) : null}
                  </label>
                </li>
              );
            })}
          </ul>
          {acimaDoSeguro ? (
            <p className="rounded-xl bg-amber-500/10 px-3 py-2 text-xs text-amber-600 dark:text-amber-400">
              {t("Meta acima do seguro em número novo é a principal causa de bloqueio. Suba aos poucos, conforme o número envelhece.")}
            </p>
          ) : null}
          <details className="rounded-xl bg-surface-elevated p-3 text-sm" data-testid="multi-protecao">
            <summary className="cursor-pointer font-semibold text-text">{t("Proteção anti-bloqueio (automática)")}</summary>
            <ul className="mt-2 flex flex-col gap-1.5 text-xs text-text-muted">
              <li>• {t("Só manda para quem tem WhatsApp; os outros saem da fila sem envio.")}</li>
              <li>• {t("A saudação muda a cada lead, no horário certo e com o primeiro nome.")}</li>
              <li>• {t("O lead vê “digitando” alguns segundos antes da mensagem, como numa conversa real.")}</li>
              <li>• {t("A meta do dia soma todas as filas: abrir fila nova não zera a conta.")}</li>
              <li>• {t("Número novo começa devagar e ganha volume conforme envelhece.")}</li>
              <li>• {t("Três falhas de entrega seguidas tiram o número da fila até amanhã.")}</li>
            </ul>
          </details>
        </section>
      )}

      {passo === 3 && (
        <section className={cartao}>
          <div>
            <h2 className="text-lg font-semibold text-text">{t("Quando começar?")}</h2>
            <p className="text-sm text-text-muted">{t("O CRM fica ligado 24 horas: agende e ele começa sozinho, mesmo com todo mundo dormindo.")}</p>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {(
              [
                { id: INICIOS[0], titulo: t("Amanhã às 7h"), sub: t("Abertura do comércio") },
                { id: INICIOS[1], titulo: t("Amanhã às 8h"), sub: t("Começo do expediente") },
                { id: INICIOS[2], titulo: t("Agora"), sub: t("Começa em seguida") },
                { id: INICIOS[3], titulo: t("Outro horário"), sub: t("Escolha dia e hora") },
              ] satisfies { id: Inicio; titulo: string; sub: string }[]
            ).map(({ id, titulo, sub }) => (
              <button key={id} type="button" className={opcao(inicio === id)} onClick={() => setInicio(id)} aria-pressed={inicio === id}>
                <span className="text-sm font-semibold text-text">{titulo}</span>
                <span className="text-xs text-text-muted">{sub}</span>
              </button>
            ))}
          </div>
          {inicio === "outro" ? (
            <div className="grid grid-cols-2 gap-3">
              <label className="flex flex-col gap-1 text-sm text-text">
                {t("Dia")}
                <Input type="date" className="min-h-11" value={dia} min={agoraBr.dia} onChange={(e) => setDia(e.target.value)} />
              </label>
              <label className="flex flex-col gap-1 text-sm text-text">
                {t("Hora (Brasília)")}
                <Input type="time" className="min-h-11" value={hora} onChange={(e) => setHora(e.target.value)} />
              </label>
              {quandoNoPassado ? <p className="col-span-2 text-xs text-destructive">{t("Escolha um horário no futuro.")}</p> : null}
            </div>
          ) : null}
          {quando && !quandoNoPassado ? (
            <p className="rounded-xl bg-accent/10 px-3 py-2 text-sm text-text">
              {t("Começa")} <strong>{descreverQuando(quando, new Date())}</strong> <span className="text-text-muted">· {quantoFalta(quando, new Date())}</span>
            </p>
          ) : null}
          {textoDoTermino && !quandoNoPassado ? (
            <p className="rounded-xl border border-accent/40 bg-accent/5 px-3 py-2 text-sm text-text" data-testid="multi-termino">
              {t("Deve terminar")} <strong>{textoDoTermino}</strong>
              <span className="block text-xs text-text-muted">{t("Estimativa pelo ritmo escolhido e pela meta de cada número; muda se você trocar o ritmo abaixo.")}</span>
            </p>
          ) : null}

          <div className="mt-2">
            <h2 className="text-lg font-semibold text-text">{t("Em que ritmo?")}</h2>
            <p className="text-sm text-text-muted">{t("O tempo entre um lead e o próximo é sorteado dentro da faixa, para não parecer robô.")}</p>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {RITMOS.map((r) => (
              <button key={r.id} type="button" className={opcao(ritmo === r.id)} onClick={() => setRitmo(r.id)} aria-pressed={ritmo === r.id}>
                <span className="text-sm font-semibold text-text">
                  {t(r.nome)} · {r.min}–{r.max} min
                </span>
                <span className="text-xs text-text-muted">
                  {t(r.dica)} ≈ {leadsPorHora(r.min, r.max).toLocaleString("pt-BR")} {t("leads por hora")}
                </span>
              </button>
            ))}
            <button type="button" className={opcao(ritmo === "personalizado")} onClick={() => setRitmo("personalizado")} aria-pressed={ritmo === "personalizado"}>
              <span className="text-sm font-semibold text-text">{t("Personalizado")}</span>
              <span className="text-xs text-text-muted">{t("Você escolhe o mínimo e o máximo")}</span>
            </button>
          </div>
          {ritmo === "personalizado" ? (
            <div className="grid grid-cols-2 gap-3">
              <label className="flex flex-col gap-1 text-sm text-text">
                {t("Mínimo (minutos)")}
                <Input type="number" min={1} step={0.5} inputMode="decimal" className="min-h-11" value={minPers} onChange={(e) => setMinPers(e.target.value)} />
              </label>
              <label className="flex flex-col gap-1 text-sm text-text">
                {t("Máximo (minutos)")}
                <Input type="number" min={1} step={0.5} inputMode="decimal" className="min-h-11" value={maxPers} onChange={(e) => setMaxPers(e.target.value)} />
              </label>
              {!intervalo ? <p className="col-span-2 text-xs text-destructive">{t("O máximo precisa ser maior ou igual ao mínimo (até 24 horas).")}</p> : null}
            </div>
          ) : null}

          <label className="flex items-start gap-2 text-sm text-text">
            <input type="checkbox" className="mt-0.5 size-4 accent-[var(--accent)]" checked={semJanela} onChange={(e) => setSemJanela(e.target.checked)} />
            <span>
              {t("Enviar também à noite e de madrugada")}
              <span className="block text-xs text-text-muted">
                {semJanela ? t("Cuidado: mensagem de desconhecido à noite e de madrugada gera denúncia e bloqueio.") : t("Respeita a janela de envio de cada número (padrão 7h–22h).")}
              </span>
            </span>
          </label>
          {avisoJanela ? (
            <p className="rounded-xl bg-amber-500/10 px-3 py-2 text-xs text-amber-600 dark:text-amber-400">{t("Esse horário está fora da janela (7h–22h): a campanha espera a janela abrir para mandar a primeira mensagem.")}</p>
          ) : null}

          {/* Resumo */}
          <div className="rounded-xl border border-border bg-surface-elevated p-3 text-sm">
            <p className="font-semibold text-text">{t("Resumo")}</p>
            <ul className="mt-1.5 flex flex-col gap-1 text-text-muted">
              <li>
                <strong className="text-text">{quantosN}</strong> {t("leads")} · {nichos.join(", ")}
              </li>
              <li>
                <strong className="text-text">{participantes.length}</strong> {t("números")} · {t("até")} <strong className="text-text">{totalPorDia}</strong> {t("leads por dia")} · {divisao.dias <= 1 ? t("termina em 1 dia") : `${divisao.dias} ${t("dias")}`}
              </li>
              <li>
                {quando ? `${t("Começa")} ${descreverQuando(quando, new Date())}` : t("Começa agora")} · {t("a cada")} {minMin}–{maxMin} min
              </li>
              {textoDoTermino ? (
                <li>
                  {t("Deve terminar")} <strong className="text-text">{textoDoTermino}</strong>
                </li>
              ) : null}
            </ul>
          </div>
        </section>
      )}

      {/* Navegação no fim do passo, dentro da página: no celular o menu de baixo do CRM
          fica fixo por cima (camada 40), e um rodapé fixo aqui ficava escondido atrás dele. */}
      <div>
        <div className="flex gap-2">
          {passo > 0 ? (
            <Button variant="outline" className="min-h-12 flex-1 sm:flex-none" onClick={() => setPasso(passo - 1)}>
              {t("Voltar")}
            </Button>
          ) : null}
          {passo < 3 ? (
            <Button className="min-h-12 flex-1 text-base" disabled={!podeAvancar} onClick={() => setPasso(passo + 1)}>
              {t("Continuar")}
            </Button>
          ) : (
            <Button className="min-h-12 flex-1 text-base" disabled={!podeAvancar || criar.isPending} onClick={() => criar.mutate()} data-testid="multi-iniciar">
              <Play size={18} className="mr-2" aria-hidden />
              {criar.isPending ? t("Preparando a campanha…") : quando ? t("Agendar campanha") : t("Começar agora")}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Andamento de uma campanha ────────────────────────────────────────────────

function Painel({ campanha, aoVoltar }: { campanha: Campanha; aoVoltar: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const agir = useMutation({
    mutationFn: (acao: "pausar" | "retomar" | "cancelar" | "iniciar") => apiClient.post(`/api/v1/campaigns/${campanha.id}/${acao}`, {}),
    onSuccess: () => void qc.invalidateQueries({ queryKey: CHAVE }),
    onError: showApiError,
  });
  const agora = new Date();
  const pct = porcentagem(campanha);
  const rodando = campanha.status === "running";
  const pausada = campanha.status === "paused";
  const agendada = campanha.status === "scheduled";
  const listaAcabou = rodando && campanha.pendentes === 0;
  const divisaoDaCampanha = new Map(
    dividirLeads(campanha.total, campanha.por_inbox.map((i) => ({ id: i.id, meta: i.meta }))).porNumero.map((p) => [p.id, p.total]),
  );
  const daVez = rodando && !listaAcabou
    ? [...campanha.por_inbox].filter((i) => i.conectado && i.hoje < i.meta && !i.pausado_por_falhas).sort((a, b) => a.tentativas_hoje / a.meta - b.tentativas_hoje / b.meta)[0]?.id
    : undefined;
  const quando = campanha.agendada_para ? new Date(campanha.agendada_para) : null;

  return (
    <section className="flex flex-col gap-4 rounded-2xl border border-border bg-surface p-4 sm:p-5" data-testid="multi-painel">
      <button type="button" onClick={aoVoltar} className="w-fit text-sm font-medium text-text-muted underline hover:text-text">
        ← {t("Todas as campanhas")}
      </button>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-lg font-semibold text-text">{campanha.nome}</h2>
          <p className="text-xs text-text-muted">
            {t("a cada")} {minutos(campanha.intervalo_min)}–{minutos(campanha.intervalo_max)} min{campanha.sem_janela ? ` · ${t("qualquer horário")}` : " · 7h–22h"}
          </p>
        </div>
        <SeloDeStatus status={campanha.status} />
      </div>

      {agendada && quando ? (
        <div className="rounded-xl bg-sky-500/10 p-3 text-sm text-text">
          {t("Começa sozinha")} <strong>{descreverQuando(quando, agora)}</strong> <span className="text-text-muted">· {quantoFalta(quando, agora)}</span>
        </div>
      ) : null}

      <div>
        <div className="mb-1 flex items-baseline justify-between">
          <span className="text-3xl font-bold tabular-nums text-text">{pct}%</span>
          <span className="text-xs tabular-nums text-text-muted">
            {campanha.enviados} / {campanha.total}
          </span>
        </div>
        <div className="h-2.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
          <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${pct}%` }} />
        </div>
      </div>

      <dl className="grid grid-cols-3 gap-2 sm:grid-cols-5">
        {(
          [
            [t("Enviados"), campanha.enviados],
            [t("Na fila"), campanha.pendentes],
            [t("Respostas"), campanha.responderam],
            [t("Sem WhatsApp"), campanha.sem_whatsapp ?? 0],
            [t("Falhas"), campanha.falhas],
            ...((campanha.cancelados ?? 0) > 0 ? [[t("Cancelados"), campanha.cancelados ?? 0]] : []),
          ] as [string, number][]
        ).map(([rotulo, v]) => (
          <div key={rotulo} className="rounded-lg bg-surface-elevated px-2 py-2 text-center">
            <dd className="text-lg font-semibold tabular-nums text-text">{v}</dd>
            <dt className="text-[11px] text-text-muted">{rotulo}</dt>
          </div>
        ))}
      </dl>

      {listaAcabou ? (
        <p className="rounded-xl bg-surface-elevated p-3 text-sm text-text" data-testid="multi-lista-acabou">
          {t("A lista acabou: todos os leads dela já receberam a mensagem. Escolha outra lista e inicie uma nova fila para continuar.")}
        </p>
      ) : null}

      <ul className="flex flex-col gap-2.5" data-testid="multi-por-inbox">
        {campanha.por_inbox.map((i) => {
          const cheio = i.hoje >= i.meta;
          // A parte DESTA campanha que cabe ao número (pedido de 28/11/2026): antes a tela
          // mostrava a meta diária do chip (35, 20, 10) e o que ele mandou hoje em qualquer
          // fila, o que somava mais que os leads da campanha. A divisão é a mesma do motor
          // (proporcional à meta); se o rodízio deu mais a este número, vale o que já saiu.
          const feitos = i.processados ?? i.total;
          const parte = Math.max(feitos, divisaoDaCampanha.get(i.id) ?? 0);
          const situacao = !i.conectado
            ? t("Desconectado")
            : i.pausado_por_falhas
              ? t("Pausado até amanhã (falhas seguidas)")
              : agendada
                ? t("Aguardando o horário")
                : cheio
                  ? t("Meta do dia atingida")
                  : i.id === daVez
                    ? t("Enviando…")
                    : listaAcabou
                      ? t("Sem leads na fila")
                      : t("Na espera");
          return (
            <li key={i.id}>
              <div className="mb-1 flex items-baseline justify-between gap-2 text-sm">
                <span className="font-semibold text-text">{i.nome?.trim() || `${t("Inbox")} ${i.numero ?? "?"}`}</span>
                <span className="truncate text-xs text-text-muted">
                  <span className="font-semibold tabular-nums text-text">
                    {feitos}/{parte}
                  </span>
                  {cheio ? ` · ${t("hoje")} ${i.hoje}/${i.meta}` : ""}
                  {i.falhas > 0 ? ` · ${i.falhas} ${t("falhas")}` : ""}
                  {(i.sem_whatsapp ?? 0) > 0 ? ` · ${i.sem_whatsapp} ${t("sem WhatsApp")}` : ""} · {situacao}
                </span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                <div className={cn("h-full rounded-full transition-all", cheio ? "bg-text-muted" : "bg-accent")} style={{ width: `${parte > 0 ? Math.min(100, Math.round((feitos / parte) * 100)) : 0}%` }} />
              </div>
            </li>
          );
        })}
      </ul>

      {campanha.mensagem ? (
        <details className="rounded-xl bg-surface-elevated p-3 text-sm">
          <summary className="cursor-pointer font-semibold text-text">{t("Mensagem")}</summary>
          <p className="mt-2 whitespace-pre-wrap text-text-muted">{campanha.mensagem}</p>
        </details>
      ) : null}

      {rodando || pausada || agendada ? (
        <div className="grid grid-cols-2 gap-2">
          {rodando ? (
            <Button variant="outline" className="min-h-11" disabled={agir.isPending} onClick={() => agir.mutate("pausar")}>
              <Pause size={16} className="mr-1.5" aria-hidden /> {t("Pausar")}
            </Button>
          ) : agendada ? (
            <Button className="min-h-11" disabled={agir.isPending} onClick={() => agir.mutate("iniciar")}>
              <Play size={16} className="mr-1.5" aria-hidden /> {t("Começar agora")}
            </Button>
          ) : (
            <Button className="min-h-11" disabled={agir.isPending} onClick={() => agir.mutate("retomar")}>
              <Play size={16} className="mr-1.5" aria-hidden /> {t("Retomar")}
            </Button>
          )}
          <Button
            variant="ghost"
            className="min-h-11"
            disabled={agir.isPending}
            onClick={() => {
              if (window.confirm(t("Cancelar esta campanha? Os leads que ainda não receberam ficam de fora."))) agir.mutate("cancelar");
            }}
          >
            <XCircle size={16} className="mr-1.5" aria-hidden /> {t("Cancelar campanha")}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
