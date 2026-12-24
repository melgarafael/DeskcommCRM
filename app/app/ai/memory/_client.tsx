"use client";

import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import * as React from "react";
import { toast } from "sonner";

import { Accordion, AccordionItem } from "@/components/ui/accordion";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Archive, ArrowsClockwise, Plus } from "@/lib/ui/icons";
import { usePermission } from "@/hooks/auth/AuthProvider";
import {
  useOrgMemory,
  usePublishOrgMemory,
  useCreateOrgMemoryEntry,
  useSetOrgMemoryEntryStatus,
  useSetOrgMemoryEntryValidity,
  useOrgMemoryVersion,
  type OrgMemoryState,
  type OrgMemoryVersionMeta,
  type OrigemDaMemoria,
} from "@/hooks/ai/useOrgMemory";
import { useT } from "@/hooks/i18n/useT";
import { countPayloadTokens } from "@/lib/ai/estimativa-de-tokens";
import { entradasVigentes, renderOrgMemory } from "@/lib/agent-engine/agent/org-memory";
import {
  definirLimiteDoPesoDaMemoria,
  type ErroLimiteDoPeso,
} from "@/app/actions/settings/definirLimiteDoPesoDaMemoria";
import {
  LIMITE_MAXIMO_DO_PESO_DA_MEMORIA,
  LIMITE_MINIMO_DO_PESO_DA_MEMORIA,
  LIMITE_RECOMENDADO_DO_PESO_DA_MEMORIA,
} from "@/lib/schemas/settings";

/**
 * Quais leituras da página FALHARAM (não: vieram vazias).
 *
 * #4171 — a tela tratava os dois casos igual e mostrava "Nenhuma versão
 * publicada ainda" em cima de um banco fora do ar. Cada falha é um estado
 * próprio, com a seção certa dizendo que não conseguiu LER.
 */
export interface FalhasDeLeitura {
  /** O ponteiro da versão ativa (ou a versão apontada) não pôde ser lido. */
  documento: boolean;
  /** O histórico de versões não pôde ser lido. */
  versoes: boolean;
  /** Os aprendizados não puderam ser lidos. */
  aprendizados: boolean;
}

interface Props {
  initialState: OrgMemoryState;
  /**
   * O que a página não conseguiu LER — distinto de "não existe nada".
   * Opcional: quem não informa falha não tem falha.
   */
  falhasDeLeitura?: FalhasDeLeitura;
  /** `YYYY-MM-DD` no fuso da organização — a régua de "vencida" do runtime. */
  hoje: string;
  /** O limite do aviso de peso desta organização (`limiteDoPesoDaMemoria`). */
  limiteDoAviso: number;
  /**
   * Quem pode mudar o limite, calculado no servidor com a MESMA regra de
   * `definirLimiteDoPesoDaMemoria` — não `usePermission`, que libera o
   * platform admin que a action recusa.
   */
  podeEditarOLimite: boolean;
}

/**
 * O peso da memória em tokens, pela MESMA conta do runtime: `renderOrgMemory`
 * sobre o texto e os aprendizados ATIVOS e VIGENTES (`entradasVigentes`, no fuso
 * da organização). Aprendizado vencido ou arquivado não entra no prompt, e por
 * isso não pesa aqui.
 */
export function pesoDaMemoriaEmTokens(
  content: string,
  entries: OrgMemoryState["entries"],
  hoje: string,
): number {
  return countPayloadTokens(
    renderOrgMemory({
      content: content.trim() === "" ? null : content,
      entries: entradasVigentes(
        entries.filter((e) => e.status === "active"),
        hoje,
      ),
    }),
  );
}

/** Caracteres e tokens do texto, e o aviso de peso quando passa do limite. Só informa. */
export function PesoDaMemoria({
  content,
  entries,
  hoje,
  limite,
}: {
  content: string;
  entries: OrgMemoryState["entries"];
  hoje: string;
  limite: number;
}) {
  const t = useT();
  const tokens = pesoDaMemoriaEmTokens(content, entries, hoje);
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-muted-foreground" data-testid="memoria-peso">
        {content.length} {t("caracteres")} · ≈{tokens} {t("tokens")}
      </span>
      {tokens > limite ? (
        <p className="text-xs text-warning-fg" data-testid="memoria-peso-aviso">
          {t(
            "Este texto vai inteiro em toda resposta de todo agente, várias leituras por mensagem. Regra que vale para um agente só rende mais no prompt dele; o que tem prazo pode virar aprendizado com validade.",
          )}
        </p>
      ) : null}
    </div>
  );
}

export const ERROS_DO_LIMITE: Record<ErroLimiteDoPeso, string> = {
  invalido: "Use um número inteiro de tokens dentro da faixa do campo.",
  sessao: "Sua sessão expirou. Entre de novo.",
  somente_leitura: "Acompanhamento somente leitura ou encerrado.",
  sem_empresa: "Nenhuma empresa ativa.",
  sem_permissao: "Só um administrador pode mudar esse limite.",
  mfa: "Confirme a verificação em duas etapas nesta sessão.",
  falha: "Não consegui salvar essa mudança agora.",
};

/**
 * O limite em vigor do aviso de peso e a recomendação. Um administrador da
 * empresa escolhe o número; os outros só leem. O aviso continua só informando.
 */
export function LimiteDoAviso({
  limite,
  podeEditar,
  onSalvo,
}: {
  limite: number;
  podeEditar: boolean;
  onSalvo: (valor: number) => void;
}) {
  const t = useT();
  const tagDoIdioma = useTagDeIdioma();
  const [texto, setTexto] = React.useState(String(limite));
  const [salvando, startTransition] = React.useTransition();
  const recomendacao = (
    <>
      <p className="text-xs text-muted-foreground">
        {t("Recomendado:")} {LIMITE_RECOMENDADO_DO_PESO_DA_MEMORIA.toLocaleString(tagDoIdioma)} {t("tokens")}.{" "}
        {t("A memória vai inteira em toda resposta de todo agente; o aviso só informa, nada é cortado.")}
      </p>
      <p className="text-xs text-muted-foreground">
        {t("Vale para toda a empresa. Só administradores podem mudar.")}
      </p>
    </>
  );

  if (!podeEditar) {
    return (
      <div className="flex flex-col gap-1">
        <p className="text-xs text-muted-foreground" data-testid="memoria-limite">
          {t("Mostrar o aviso de peso acima de")} {limite.toLocaleString(tagDoIdioma)} {t("tokens")}
        </p>
        {recomendacao}
      </div>
    );
  }

  function salvar(e: React.FormEvent) {
    e.preventDefault();
    const valor = Number(texto);
    startTransition(async () => {
      const r = await definirLimiteDoPesoDaMemoria(valor);
      if (r.ok) {
        onSalvo(r.valor);
        toast.success(t("Salvo"));
      } else {
        toast.error(t(ERROS_DO_LIMITE[r.erro]));
      }
    });
  }

  return (
    <div className="flex flex-col gap-1">
      <form onSubmit={salvar} className="flex flex-wrap items-center gap-2" data-testid="memoria-limite">
        <Label htmlFor="memoria-limite-tokens" className="text-xs font-normal text-muted-foreground">
          {t("Mostrar o aviso de peso acima de")}
        </Label>
        <Input
          id="memoria-limite-tokens"
          type="number"
          inputMode="numeric"
          min={LIMITE_MINIMO_DO_PESO_DA_MEMORIA}
          max={LIMITE_MAXIMO_DO_PESO_DA_MEMORIA}
          step={1}
          required
          value={texto}
          onChange={(e) => setTexto(e.target.value)}
          className="w-28"
        />
        <span className="text-xs text-muted-foreground">{t("tokens")}</span>
        <Button type="submit" size="sm" variant="outline" disabled={salvando || Number(texto) === limite}>
          {salvando ? t("Salvando…") : t("Salvar")}
        </Button>
      </form>
      {recomendacao}
    </div>
  );
}

/**
 * Data de CALENDÁRIO (`YYYY-MM-DD`) para a tela.
 *
 * `formatDate` converte instante — e "2026-10-26" lido como instante é meia-noite
 * UTC, que no Brasil aparece como 25/10 às 21h. O prazo do aprendizado é um dia,
 * não um momento: monta-se a data no calendário local, sem fuso no meio.
 */
/**
 * Campo "Vale até" da linha. Grava ao SAIR do campo, e só se mudou: o navegador
 * emite um valor completo a cada segmento digitado ("0002-11-15" no primeiro
 * dígito do ano), e gravar a cada `onChange` salvava essa data pela metade e
 * tirava o foco no meio da digitação. A `key` de quem usa remonta o campo quando
 * o servidor devolve outro valor.
 */
export function ValidadeDaLinha({
  id,
  valor,
  onSalvar,
}: {
  id: string;
  valor: string;
  onSalvar: (dia: string) => void;
}) {
  return (
    <Input
      id={id}
      type="date"
      defaultValue={valor}
      onBlur={(e) => {
        if (e.target.value !== valor) onSalvar(e.target.value);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
      }}
      className="w-full sm:w-44"
    />
  );
}

export function formatDateOnly(dia: string, idioma: string): string {
  const [ano, mes, diaDoMes] = dia.split("-").map(Number);
  if (!ano || !mes || !diaDoMes) return dia;
  // `new Date(2, …)` lê o ano 2 como 1902; setFullYear não reinterpreta.
  const data = new Date(2000, mes - 1, diaDoMes);
  data.setFullYear(ano);
  return data.toLocaleDateString(idioma, {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

function formatDate(iso: string, idioma: string): string {
  return new Date(iso).toLocaleString(idioma, {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const SEM_FALHA_DE_LEITURA: FalhasDeLeitura = { documento: false, versoes: false, aprendizados: false };

export function OrgMemoryClient({
  initialState,
  falhasDeLeitura = SEM_FALHA_DE_LEITURA,
  hoje,
  limiteDoAviso,
  podeEditarOLimite,
}: Props) {
  const tagDoIdioma = useTagDeIdioma();
  const t = useT();
  // Exaustivo por tipo: uma origem nova no CHECK sem rótulo aqui para de compilar,
  // em vez de a tela chamar de "manual" o que a IA anotou.
  const rotuloDaOrigem: Record<OrigemDaMemoria, string> = {
    manual: t("manual"),
    flywheel: t("aprendido automaticamente"),
    agent: t("anotado pelo agente"),
  };
  const { data, isError, isFetching, isFetchedAfterMount, refetch } = useOrgMemory(initialState);
  const document = data?.document ?? null;
  const versions = data?.versions ?? [];
  const entries = data?.entries ?? [];
  // A releitura também pode falhar (a rota devolve 500 quando não consegue ler):
  // aí não se sabe nada do que está salvo, e vale o mesmo aviso da página.
  const falhouTudo = isError;
  // `falhasDeLeitura` é uma FOTO do render do servidor e nunca muda sozinha.
  // Depois que o cliente releu com sucesso (o "Tentar de novo", ou a releitura
  // de entrada), quem manda é a releitura: sem isto o aviso ficava na tela para
  // sempre, e uma lista vazia de verdade seguia dizendo "não consegui ler".
  const releuComSucesso = isFetchedAfterMount && !isError;
  const daPagina = releuComSucesso ? SEM_FALHA_DE_LEITURA : falhasDeLeitura;
  const falhaDoDocumento = falhouTudo || daPagina.documento;
  const falhaDasVersoes = falhouTudo || daPagina.versoes;
  const falhaDosAprendizados = falhouTudo || daPagina.aprendizados;
  const algumaFalha = falhaDoDocumento || falhaDasVersoes || falhaDosAprendizados;
  const canPublish = usePermission("ai.memory.publish");
  const [limite, setLimite] = React.useState(limiteDoAviso);

  const [content, setContent] = React.useState(document?.content ?? "");
  const [historyTarget, setHistoryTarget] = React.useState<OrgMemoryVersionMeta | null>(null);
  const [showArchived, setShowArchived] = React.useState(false);
  /**
   * Qual aprendizado está aberto (`null` = todos fechados). Mora aqui e não no
   * `Accordion` porque o estado é da LISTA: um só aberto, e trocar de aba
   * (ativos/arquivados) não pode deixar dois abertos. O aprendizado recém-criado
   * NÃO abre sozinho — o toast "Aprendizado adicionado." é o aviso, e abrir uma
   * linha que o servidor pode reordenar seria adivinhação; a pessoa abre a que
   * quiser ler.
   */
  const [aprendizadoAberto, setAprendizadoAberto] = React.useState<string | null>(null);
  const [formOpen, setFormOpen] = React.useState(false);
  const [title, setTitle] = React.useState("");
  const [body, setBody] = React.useState("");
  const [validUntil, setValidUntil] = React.useState("");

  const publish = usePublishOrgMemory();
  const createEntry = useCreateOrgMemoryEntry();
  const setStatus = useSetOrgMemoryEntryStatus();
  const setValidity = useSetOrgMemoryEntryValidity();
  const versionDetail = useOrgMemoryVersion(historyTarget?.id ?? null);

  // Sincroniza o textarea quando a versão ativa mudar sob nós (ex.: outro admin publicou).
  const lastSyncedRef = React.useRef(document?.version_id ?? null);
  React.useEffect(() => {
    if (document?.version_id !== lastSyncedRef.current) {
      lastSyncedRef.current = document?.version_id ?? null;
      setContent(document?.content ?? "");
    }
  }, [document?.version_id, document?.content]);

  const isDirty = content !== (document?.content ?? "");
  const canSubmitPublish = canPublish && isDirty && content.trim().length > 0;

  function handlePublish() {
    publish.mutate(content, {
      onSuccess: (res) => {
        toast.success(
          `${t("Versão")} v${res.data.version_number} ${t("publicada — já vale para todos os agentes.")}`,
        );
      },
      onError: showApiError,
    });
  }

  function handleRestore(versionContent: string, versionNumber: number) {
    setContent(versionContent);
    setHistoryTarget(null);
    toast.info(
      `${t("Conteúdo da")} v${versionNumber} ${t('carregado no editor. Clique em "Publicar versão" para confirmar.')}`,
    );
  }

  function handleCreateEntry(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim() || !body.trim()) return;
    createEntry.mutate(
      { title: title.trim(), body: body.trim(), valid_until: validUntil || null },
      {
        onSuccess: () => {
          toast.success(t("Aprendizado adicionado."));
          setTitle("");
          setBody("");
          setValidUntil("");
          setFormOpen(false);
        },
        onError: showApiError,
      },
    );
  }

  function handleSetValidity(id: string, dia: string) {
    setValidity.mutate(
      { id, valid_until: dia || null },
      {
        onSuccess: () => toast.success(t("Validade atualizada.")),
        onError: showApiError,
      },
    );
  }

  function handleToggleArchive(id: string, next: "archived" | "active") {
    setStatus.mutate(
      { id, status: next },
      {
        onSuccess: () => {
          toast.success(next === "archived" ? t("Aprendizado arquivado.") : t("Aprendizado reativado."));
        },
        onError: showApiError,
      },
    );
  }

  function handleDecidirPendente(id: string, next: "archived" | "active") {
    setStatus.mutate(
      { id, status: next },
      {
        onSuccess: () => {
          toast.success(
            next === "active"
              ? t("Anotação aprovada — já vale para todos os agentes.")
              : t("Anotação descartada."),
          );
        },
        onError: showApiError,
      },
    );
  }

  const pendentes = entries.filter((e) => e.status === "proposed");
  const visibleEntries = entries.filter((e) => (showArchived ? e.status === "archived" : e.status === "active"));

  return (
    <div className="flex flex-col gap-6">
      {/* #4171 — leitura falhou não é memória vazia. O aviso fica no topo, com a
          mesma ação das outras telas de leitura quebrada: tentar de novo. */}
      {algumaFalha && (
        <Card
          className="border-destructive/40 p-4"
          role="alert"
          data-testid="memoria-leitura-falhou"
        >
          <h2 className="font-medium">{t("Não consegui ler a memória agora")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {t(
              "A página não conseguiu buscar o que está salvo — isso não quer dizer que a memória esteja vazia, e os agentes continuam usando o que já foi publicado. Tente de novo em instantes.",
            )}
          </p>
          <Button
            className="mt-3"
            variant="outline"
            size="sm"
            onClick={() => void refetch()}
            disabled={isFetching}
            data-testid="memoria-tentar-de-novo"
          >
            {isFetching ? t("Tentando…") : t("Tentar de novo")}
          </Button>
        </Card>
      )}
      {pendentes.length > 0 && (
        <Card data-testid="memoria-pendentes">
          <CardHeader>
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle>{t("Aguardando aprovação")}</CardTitle>
              <Badge variant="warning">{pendentes.length}</Badge>
            </div>
            <CardDescription>
              {t(
                "Um agente de IA escreveu o que está abaixo durante os atendimentos. Confira o texto: ele só passa a valer, para todos os agentes, depois que você aprovar.",
              )}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="flex flex-col gap-3">
              {pendentes.map((entry) => (
                <li
                  key={entry.id}
                  className="flex flex-col gap-2 rounded-md border border-border p-4 text-sm"
                  data-testid="memoria-pendente"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 break-words font-medium">{entry.title}</span>
                    <Badge variant="info" className="text-[10px]">
                      {rotuloDaOrigem[entry.source]}
                    </Badge>
                    {entry.valid_until ? (
                      <Badge variant="info" className="text-[10px]">
                        {t("vale até")} {formatDateOnly(entry.valid_until, tagDoIdioma)}
                      </Badge>
                    ) : null}
                    <span className="ml-auto text-xs text-muted-foreground">
                      {formatDate(entry.created_at, tagDoIdioma)}
                    </span>
                  </div>
                  <p className="whitespace-pre-wrap break-words text-text-muted">{entry.body}</p>
                  <div className="flex flex-wrap justify-end gap-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={setStatus.isPending}
                      aria-label={`${t("Descartar")}: ${entry.title}`}
                      onClick={() => handleDecidirPendente(entry.id, "archived")}
                    >
                      {t("Descartar")}
                    </Button>
                    <Button
                      size="sm"
                      disabled={setStatus.isPending}
                      aria-label={`${t("Aprovar")}: ${entry.title}`}
                      onClick={() => handleDecidirPendente(entry.id, "active")}
                    >
                      {t("Aprovar")}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle>{t("Documento da organização")}</CardTitle>
              <CardDescription>
                {t(
                  'O texto-base que qualquer agente de IA lê antes de responder — como a "política da casa" que todo atendente novo teria que decorar.',
                )}
              </CardDescription>
            </div>
            {document ? (
              <Badge variant="success">
                v{document.version_number} {t("ativa")}
              </Badge>
            ) : falhaDoDocumento ? (
              // Não é "nada publicado": é "não deu para ler".
              <Badge variant="neutral" data-testid="memoria-documento-falha">
                {t("Não consegui ler a versão ativa")}
              </Badge>
            ) : (
              <Badge variant="neutral">{t("Nenhuma versão publicada ainda")}</Badge>
            )}
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <Textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder={t(
              "Ex.: Nunca prometa desconto sem confirmar com um humano. Horário de atendimento: 9h–18h, seg-sex. Sempre chame o cliente pelo primeiro nome.",
            )}
            className="min-h-[220px] font-mono text-[13px]"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-col gap-2">
              <PesoDaMemoria content={content} entries={entries} hoje={hoje} limite={limite} />
              <LimiteDoAviso limite={limite} podeEditar={podeEditarOLimite} onSalvo={setLimite} />
            </div>
            <div className="flex items-center gap-2">
              {!canPublish && (
                <span className="text-xs text-muted-foreground">
                  {t("Somente admins podem publicar uma nova versão.")}
                </span>
              )}
              <Button
                onClick={handlePublish}
                disabled={!canSubmitPublish || publish.isPending}
              >
                {publish.isPending ? t("Publicando…") : t("Publicar versão")}
              </Button>
            </div>
          </div>

          {versions.length > 0 ? (
            <div className="mt-4 border-t border-border pt-3">
              <p className="mb-2 text-xs font-medium text-muted-foreground">{t("Histórico de versões")}</p>
              <ul className="flex flex-col gap-1">
                {versions.map((v) => (
                  <li key={v.id}>
                    <button
                      type="button"
                      onClick={() => setHistoryTarget(v)}
                      className="flex w-full items-center gap-3 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent-soft"
                    >
                      <span className="font-mono text-xs">v{v.version_number}</span>
                      <span className="text-xs text-muted-foreground">{formatDate(v.created_at, tagDoIdioma)}</span>
                      {document?.version_id === v.id && (
                        <Badge variant="success" className="text-[10px]">
                          {t("ativa")}
                        </Badge>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : falhaDasVersoes ? (
            <p
              className="mt-4 border-t border-border pt-3 text-xs text-muted-foreground"
              data-testid="memoria-versoes-falha"
            >
              {t("Não consegui ler o histórico de versões agora.")}
            </p>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle>{t("Aprendizados")}</CardTitle>
              <CardDescription>
                {t(
                  "Fatos e correções pontuais que os agentes também levam em conta — adicionados à mão ou aprendidos automaticamente pelo sistema a partir de conversas reais.",
                )}
              </CardDescription>
            </div>
            <Button variant="secondary" size="sm" onClick={() => setFormOpen((v) => !v)}>
              <Plus /> {t("Novo aprendizado")}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {formOpen && (
            <form
              onSubmit={handleCreateEntry}
              className="flex flex-col gap-3 rounded-md border border-border bg-surface-elevated p-4"
            >
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="entry-title">{t("Título")}</Label>
                <Input
                  id="entry-title"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={t("Ex.: Não oferecer frete grátis no primeiro contato")}
                  maxLength={200}
                  required
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="entry-body">{t("O que o agente deve saber")}</Label>
                <Textarea
                  id="entry-body"
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  placeholder={t("Descreva a regra ou o aprendizado em texto simples.")}
                  className="min-h-[100px]"
                  required
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="entry-valid-until">{t("Vale até (opcional)")}</Label>
                <Input
                  id="entry-valid-until"
                  type="date"
                  value={validUntil}
                  onChange={(e) => setValidUntil(e.target.value)}
                  className="w-full sm:w-56"
                />
                <p className="text-xs text-muted-foreground">
                  {t(
                    "Sem data, o aprendizado vale para sempre. Com data, ele sai sozinho da conversa dos agentes depois desse dia — é assim que a programação da semana ou o cardápio do dia deixam de valer.",
                  )}
                </p>
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" size="sm" onClick={() => setFormOpen(false)}>
                  {t("Cancelar")}
                </Button>
                <Button type="submit" size="sm" disabled={createEntry.isPending}>
                  {createEntry.isPending ? t("Salvando…") : t("Salvar aprendizado")}
                </Button>
              </div>
            </form>
          )}

          {entries.some((e) => e.status === "archived") && (
            <button
              type="button"
              onClick={() => setShowArchived((v) => !v)}
              className="self-start text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
            >
              {showArchived ? t("Ver aprendizados ativos") : t("Ver aprendizados arquivados")}
            </button>
          )}

          {falhaDosAprendizados && entries.length === 0 ? (
            // Antes, este ramo caía em "Nenhum aprendizado ainda" — a lista vazia
            // por falha de leitura virava a afirmação de que nada foi ensinado.
            <p
              className="rounded-md border border-dashed border-destructive/40 p-4 text-sm text-muted-foreground"
              data-testid="memoria-aprendizados-falha"
            >
              {t(
                "Não consegui ler os aprendizados agora. O que já está salvo continua valendo para os agentes.",
              )}
            </p>
          ) : visibleEntries.length === 0 ? (
            <p className="rounded-md border border-dashed border-border p-4 text-sm text-muted-foreground">
              {showArchived
                ? t("Nenhum aprendizado arquivado.")
                : t(
                    'Nenhum aprendizado ainda. Use "+ Novo aprendizado" para ensinar algo que os agentes devem lembrar em toda conversa — ou aguarde o sistema sugerir aprendizados automaticamente a partir do atendimento real.',
                  )}
            </p>
          ) : (
            <Accordion value={aprendizadoAberto} onValueChange={setAprendizadoAberto}>
              {visibleEntries.map((entry) => (
                <AccordionItem
                  key={entry.id}
                  value={entry.id}
                  summary={
                    <>
                      <span className="font-medium">{entry.title}</span>
                      <Badge variant={entry.source === "manual" ? "neutral" : "info"} className="text-[10px]">
                        {rotuloDaOrigem[entry.source]}
                      </Badge>
                      <span className="ml-auto text-xs text-muted-foreground">
                        {formatDate(entry.created_at, tagDoIdioma)}
                      </span>
                    </>
                  }
                >
                  <p className="whitespace-pre-wrap text-text-muted">{entry.body}</p>
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
                    <div className="flex flex-col gap-1">
                      <Label htmlFor={`entry-validade-${entry.id}`} className="text-xs">
                        {t("Vale até")}
                      </Label>
                      <div className="flex flex-wrap items-center gap-2">
                        <ValidadeDaLinha
                          key={`${entry.id}-${entry.valid_until ?? ""}`}
                          id={`entry-validade-${entry.id}`}
                          valor={entry.valid_until ?? ""}
                          onSalvar={(dia) => handleSetValidity(entry.id, dia)}
                        />
                        <Badge variant={entry.valid_until ? "info" : "neutral"} className="text-[10px]">
                          {entry.valid_until
                            ? `${t("vale até")} ${formatDateOnly(entry.valid_until, tagDoIdioma)}`
                            : t("sem prazo")}
                        </Badge>
                      </div>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={setStatus.isPending}
                      onClick={() =>
                        handleToggleArchive(entry.id, entry.status === "active" ? "archived" : "active")
                      }
                      className="w-full sm:w-auto"
                    >
                      {entry.status === "active" ? (
                        <>
                          <Archive /> {t("Arquivar")}
                        </>
                      ) : (
                        <>
                          <ArrowsClockwise /> {t("Reativar")}
                        </>
                      )}
                    </Button>
                  </div>
                </AccordionItem>
              ))}
            </Accordion>
          )}
        </CardContent>
      </Card>

      <Dialog open={historyTarget != null} onOpenChange={(o) => !o && setHistoryTarget(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              {t("Versão")} v{historyTarget?.version_number}
            </DialogTitle>
            <DialogDescription>
              {historyTarget ? `${t("Publicada em")} ${formatDate(historyTarget.created_at, tagDoIdioma)}` : null}
            </DialogDescription>
          </DialogHeader>
          {versionDetail.isLoading ? (
            <p className="text-sm text-muted-foreground">{t("Carregando…")}</p>
          ) : (
            <pre className="max-h-[50vh] overflow-y-auto whitespace-pre-wrap rounded-md border border-border bg-surface-elevated p-4 font-mono text-[13px]">
              {versionDetail.data?.content}
            </pre>
          )}
          <DialogFooter>
            <Button
              variant="secondary"
              disabled={!versionDetail.data}
              onClick={() =>
                versionDetail.data &&
                handleRestore(versionDetail.data.content, versionDetail.data.version_number)
              }
            >
              {t("Restaurar como nova versão")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
