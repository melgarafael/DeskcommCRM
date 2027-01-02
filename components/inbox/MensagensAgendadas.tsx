"use client";

/**
 * MENSAGENS AGENDADAS — botão ao lado do Enviar e popup da CONVERSA:
 *  - as agendadas pendentes (padrão), com editar e cancelar;
 *  - "Relatório": as que já tiveram desfecho, com o status real da mensagem;
 *  - "Exibir todos": os envios de TODAS as conversas que a pessoa enxerga,
 *    paginados, com o nome do cliente (segunda parte da #3118).
 *
 * Primeira parte da #3118 (contribuição de @DIOGRO83): envio único, só nas
 * conversas que o atendente já enxerga. A régua da segunda parte é a MESMA: a
 * lista cruza a empresa pela RLS da conversa — quem não enxerga a conversa não
 * vê o envio dela, e o envio agendado por um colega aparece para quem enxerga a
 * conversa. Repetição segue fora deste recorte.
 */
import { useState } from "react";
import { CalendarClock, History, Plus, Users, X } from "lucide-react";
import { toast } from "sonner";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { LinkPorPapel } from "@/components/auth/LinkPorPapel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { apiClient } from "@/lib/api/client";
import { PencilSimple, Trash } from "@/lib/ui/icons";
import { useT } from "@/hooks/i18n/useT";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useUploadMedia } from "@/hooks/inbox/useUploadMedia";
import { instanteDeLocal, parseLocal } from "@/lib/agendamento-mensagem/recorrencia";
import { desfechoDoAgendamento, type Desfecho } from "@/lib/agendamento-mensagem/desfecho";

/** O anexo do agendamento (#5980): o descritor que a rota de mídia da conversa devolve. */
interface AnexoDoAgendamento {
  storage_path: string;
  filename: string | null;
  mime: string | null;
  size: number | null;
}

interface Agendamento {
  id: string;
  title: string | null;
  body: string;
  /** Anexo (#5980): nulo no agendamento de texto, que é o de antes. */
  media_storage_path?: string | null;
  media_filename?: string | null;
  media_mime?: string | null;
  media_size_bytes?: number | null;
  scheduled_at: string;
  /** Série: recorrência, intervalo (só em "a cada N dias"), início e término locais, e o fuso. */
  recorrencia?: "nenhuma" | "diaria" | "semanal" | "quinzenal" | "mensal" | "trimestral" | "semestral" | "anual" | "a_cada_n_dias";
  intervalo_dias?: number | null;
  inicio_local?: string | null;
  termino_local?: string | null;
  tz?: string | null;
  status: "agendada" | "encaminhada" | "falhou" | "cancelada";
  se_desconectado: "esperar" | "cancelar";
  motivo: string | null;
  mensagem: { status: string } | null;
  /** Só na visão "Exibir todos": o cliente da conversa, para a linha dizer de quem é. */
  contato?: { name: string | null; phone_number: string | null } | null;
}

/** Tamanho da página, espelhando `LIMITE_PADRAO` de `lib/agendamento-mensagem/lista.ts`. */
const TAMANHO_DA_PAGINA = 20;

/** Texto de cada desfecho e de cada motivo — `t()` com literal, nunca chave montada em runtime. */
function rotuloDoDesfecho(d: Desfecho, t: (texto: string) => string): string {
  switch (d) {
    case "enviada":
      return t("Enviada");
    case "falhou":
      return t("Falhou");
    case "cancelada":
      return t("Cancelada");
    case "na_fila":
      return t("Na fila de envio");
  }
}

/** Nome do cliente da linha do "Exibir todos": o salvo na agenda, o telefone, ou um rótulo neutro. */
function rotuloDoContato(contato: Agendamento["contato"], t: (texto: string) => string): string {
  const nome = contato?.name?.trim();
  if (nome) return nome;
  return contato?.phone_number || t("Contato sem nome");
}

function rotuloDoMotivo(motivo: string | null, t: (texto: string) => string): string | null {
  switch (motivo) {
    case "cancelada_pelo_atendente":
      return t("cancelada na conversa");
    case "numero_desconectado":
      return t("o número estava desconectado");
    case "sem_acesso":
      return t("quem agendou não tem mais acesso");
    case "contato_anonimizado":
      return t("contato anonimizado");
    case "anexo_indisponivel":
      return t("o anexo não estava disponível no armazenamento");
    case "janela_fechada":
      return t("o cliente não escreveu nas últimas 24 horas; fora desse prazo, só um modelo aprovado pode sair");
    // Cobre qualquer recusa do envio (modo de teste, canal excluído, erro do
    // provedor…): a causa certa está na mensagem que falhou, na conversa.
    case "envio_recusado":
      return t("o envio foi recusado; veja o motivo na mensagem, dentro da conversa");
    case "envio_incerto":
      return t("o canal não confirmou o envio; confira na conversa se a mensagem chegou");
    default:
      return motivo;
  }
}

const chave = (conversationId: string) => ["mensagens-agendadas", conversationId] as const;
const chaveDaEmpresa = (pagina: number) => ["mensagens-agendadas-todos", pagina] as const;

/**
 * "Exibir todos": uma página de envios da empresa inteira, mas só das conversas
 * que a sessão enxerga — a régua é a RLS da conversa, no servidor. `limit` vai
 * explícito na query: sem ele o servidor cai no padrão dele, não no da tela.
 */
function useAgendamentosDaEmpresa(pagina: number, ativo: boolean) {
  return useQuery({
    queryKey: chaveDaEmpresa(pagina),
    queryFn: () =>
      apiClient.get<{ data: Agendamento[]; meta?: { total?: number | null; has_more?: boolean } }>(
        `/api/v1/mensagens-agendadas?limit=${TAMANHO_DA_PAGINA}&offset=${pagina * TAMANHO_DA_PAGINA}`,
      ),
    enabled: ativo,
    staleTime: 0,
    retry: 3,
    refetchOnWindowFocus: true,
  });
}

function useAgendamentos(conversationId: string) {
  return useQuery({
    queryKey: chave(conversationId),
    queryFn: () =>
      apiClient.get<{ data: Agendamento[] }>(
        `/api/v1/mensagens-agendadas?conversation_id=${encodeURIComponent(conversationId)}`,
      ),
    staleTime: 0,
    retry: 3,
    refetchOnWindowFocus: true,
  });
}

/** O modo de teste do número barraria a agendada deste contato? Só consulta com o formulário aberto (#6926). */
function useBarradaPeloModoDeTeste(conversationId: string): boolean {
  const consulta = useQuery({
    queryKey: [...chave(conversationId), "modo-de-teste"] as const,
    queryFn: () =>
      apiClient.get<{ data: { sera_barrada: boolean } }>(
        `/api/v1/mensagens-agendadas/modo-de-teste?conversation_id=${encodeURIComponent(conversationId)}`,
      ),
    staleTime: 0,
  });
  return consulta.data?.data.sera_barrada === true;
}

/** Uma ocorrência já tratada de uma série (segunda parte da #3118): o histórico, uma linha por envio. */
interface OcorrenciaLinha {
  id: string;
  prevista_para: string;
  status: "encaminhada" | "falhou" | "cancelada";
  motivo: string | null;
  mensagem: { status: string } | null;
  agendamento: { title: string | null; body: string; recorrencia: string } | null;
}

/** Histórico das ocorrências da conversa. Filha da chave da conversa: quando a conversa muda, este cache acompanha. */
function useOcorrencias(conversationId: string, ativo: boolean) {
  return useQuery({
    queryKey: [...chave(conversationId), "ocorrencias"] as const,
    queryFn: () =>
      apiClient.get<{ data: OcorrenciaLinha[] }>(
        `/api/v1/mensagens-agendadas/ocorrencias?conversation_id=${encodeURIComponent(conversationId)}`,
      ),
    enabled: ativo,
    staleTime: 0,
    retry: 3,
    refetchOnWindowFocus: true,
  });
}

/** Botão ao lado do Enviar, com o número de mensagens agendadas pendentes da conversa. */
/**
 * O estado de aberto mora no Composer. A porta garantida é o item do "+"
 * (AttachMenu), presente em qualquer largura; este botão só aparece quando a
 * LINHA do composer tem 28rem ou mais (container query, não breakpoint de
 * tela). Abaixo disso o ícone a mais quebra o placeholder em duas linhas — a
 * 375px no celular e também a 1280px com o painel do contato aberto, onde a
 * coluna fica estreita com a janela larga.
 *
 * O número é medido: com o botão, a largura útil do campo é a da linha menos
 * ~246px, e o placeholder pede 162px. A 1280px com o painel aberto a linha
 * mede 400px — exatamente 25rem, o limiar anterior, que deixou o botão
 * aparecer e o texto quebrar. 28rem deixa ~40px de folga.
 *
 * O diálogo continua montado aqui, então as duas portas abrem o mesmo.
 */
export function MensagensAgendadasBotao({
  conversationId,
  textoInicial,
  aberto,
  onAbertoChange,
}: {
  conversationId: string;
  textoInicial?: string;
  aberto: boolean;
  onAbertoChange: (v: boolean) => void;
}) {
  const t = useT();
  const consulta = useAgendamentos(conversationId);
  const pendentes = (consulta.data?.data ?? []).filter((a) => a.status === "agendada").length;

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="relative hidden shrink-0 @min-[28rem]:inline-flex"
        onClick={() => onAbertoChange(true)}
        aria-label={t("Mensagens agendadas")}
        title={t("Mensagens agendadas")}
        data-testid="botao-mensagens-agendadas"
      >
        <CalendarClock className="size-5" aria-hidden />
        {pendentes ? (
          <span className="absolute -right-0.5 -top-0.5 min-w-4 rounded-full bg-primary px-1 text-xs leading-4 text-primary-foreground">
            {pendentes}
          </span>
        ) : null}
      </Button>
      {aberto && (
        <MensagensAgendadasDialog conversationId={conversationId} textoInicial={textoInicial ?? ""} onOpenChange={onAbertoChange} />
      )}
    </>
  );
}

function MensagensAgendadasDialog({
  conversationId,
  textoInicial,
  onOpenChange,
}: {
  conversationId: string;
  textoInicial: string;
  onOpenChange: (v: boolean) => void;
}) {
  const t = useT();
  const tag = useTagDeIdioma();
  const qc = useQueryClient();
  const consulta = useAgendamentos(conversationId);
  const [relatorio, setRelatorio] = useState(false);
  const [editando, setEditando] = useState<Agendamento | "novo" | null>(null);
  const [verTodos, setVerTodos] = useState(false);
  const [pagina, setPagina] = useState(0);
  const empresa = useAgendamentosDaEmpresa(pagina, verTodos && !editando);
  const listaDaEmpresa = empresa.data?.data ?? [];

  const todos = consulta.data?.data ?? [];
  const pendentes = todos.filter((a) => a.status === "agendada");
  const historico = todos.filter((a) => a.status !== "agendada");
  const ocorrencias = useOcorrencias(conversationId, relatorio);
  const historicoDasSeries = ocorrencias.data?.data ?? [];
  const quando = (iso: string) => new Date(iso).toLocaleString(tag, { dateStyle: "short", timeStyle: "short" });
  const atualizar = () => qc.invalidateQueries({ queryKey: chave(conversationId) });

  async function cancelar(id: string) {
    try {
      await apiClient.delete(`/api/v1/mensagens-agendadas/${id}`);
      toast.success(t("Mensagem agendada cancelada."));
      await atualizar();
    } catch {
      toast.error(t("Não consegui cancelar o agendamento."));
    }
  }

  const titulo = editando
    ? editando === "novo"
      ? t("Criar agendamento")
      : t("Editar agendamento")
    : verTodos
      ? t("Envios de todos os clientes")
      : relatorio
        ? t("Relatório")
        : t("Mensagens agendadas");

  return (
    <Dialog open onOpenChange={onOpenChange}>
      {/* `[&>*]:min-w-0`: o DialogContent é grid, e item de grid não encolhe abaixo
          do conteúdo. Sem isto, o nome longo do anexo (`truncate`, sem quebra) alargava
          o diálogo além dos 375 px e empurrava Criar/Cancelar para fora da tela. */}
      <DialogContent className="max-w-2xl [&>*]:min-w-0">
        <DialogHeader>
          <DialogTitle>{titulo}</DialogTitle>
        </DialogHeader>

        {editando ? (
          <FormularioDeAgendamento
            key={editando === "novo" ? "novo" : editando.id}
            inicial={editando === "novo" ? undefined : editando}
            conversationId={conversationId}
            textoInicial={textoInicial}
            onCancelar={() => setEditando(null)}
            onSalvo={async () => {
              setEditando(null);
              await atualizar();
            }}
          />
        ) : (
          <div className="space-y-3">
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant={verTodos ? "secondary" : "outline"}
                size="sm"
                aria-pressed={verTodos}
                onClick={() => {
                  setRelatorio(false);
                  setPagina(0);
                  setVerTodos((v) => !v);
                }}
                data-testid="agendadas-exibir-todos"
              >
                <Users className="mr-1 size-4" aria-hidden />
                {verTodos ? t("Só desta conversa") : t("Exibir todos")}
              </Button>
              <Button
                type="button"
                variant={relatorio ? "secondary" : "outline"}
                size="sm"
                aria-pressed={relatorio}
                onClick={() => {
                  setVerTodos(false);
                  setRelatorio((r) => !r);
                }}
              >
                <History className="mr-1 size-4" aria-hidden />
                {relatorio ? t("Ocultar") : t("Relatório")}
              </Button>
            </div>

            {verTodos ? (
              <>
                {empresa.isPending ? (
                  <p className="text-sm text-muted-foreground">{t("Carregando…")}</p>
                ) : empresa.isError ? (
                  <p className="text-sm text-muted-foreground">{t("Não consegui carregar os envios.")}</p>
                ) : listaDaEmpresa.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    {t("Nenhum envio agendado nas conversas que você enxerga.")}
                  </p>
                ) : (
                  <ul className="divide-y rounded-md border">
                    {listaDaEmpresa.map((a) => {
                      const d = desfechoDoAgendamento(a);
                      return (
                        <li key={a.id} className="flex items-center gap-3 p-3 text-sm">
                          <div className="min-w-0 flex-1">
                            <p className="truncate font-medium">{a.title || a.body || a.media_filename || t("Arquivo anexado")}</p>
                            {/* Sem `truncate`, como o subtítulo do histórico logo abaixo: com
                                ele, a 375px o popup passava a rolar de lado (scrollWidth 381 x
                                373, medido na prova de tela do #4604). Quebrar a linha cabe. */}
                            <p className="text-xs text-muted-foreground">
                              {rotuloDoContato(a.contato, t)} · {quando(a.scheduled_at)}
                              {a.media_storage_path ? ` · ${t("com anexo")}` : ""}
                            </p>
                          </div>
                          <Badge variant={a.status === "agendada" ? "info" : d.tom}>
                            {a.status === "agendada" ? t("Agendada") : rotuloDoDesfecho(d.desfecho, t)}
                          </Badge>
                        </li>
                      );
                    })}
                  </ul>
                )}
                <div className="flex items-center justify-between">
                  <span className="text-xs text-muted-foreground">
                    {t("Página")} {pagina + 1}
                  </span>
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={pagina === 0}
                      onClick={() => setPagina((p) => Math.max(0, p - 1))}
                    >
                      {t("Anterior")}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!empresa.data?.meta?.has_more}
                      onClick={() => setPagina((p) => p + 1)}
                    >
                      {t("Próxima")}
                    </Button>
                  </div>
                </div>
              </>
            ) : consulta.isPending ? (
              <p className="text-sm text-muted-foreground">{t("Carregando…")}</p>
            ) : relatorio ? (
              historico.length === 0 && historicoDasSeries.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("Nenhum envio agendado saiu desta conversa ainda.")}</p>
              ) : (
                <div className="space-y-3">
                  {historicoDasSeries.length > 0 && (
                    <ul className="divide-y rounded-md border">
                      {historicoDasSeries.map((o) => {
                        const d = desfechoDoAgendamento({ status: o.status, mensagem: o.mensagem });
                        const motivo = rotuloDoMotivo(o.motivo, t);
                        return (
                          <li key={o.id} className="flex items-center gap-3 p-3 text-sm">
                            <div className="min-w-0 flex-1">
                              <p className="truncate font-medium">{o.agendamento?.title || o.agendamento?.body || t("Mensagem")}</p>
                              <p className="text-xs text-muted-foreground">
                                {quando(o.prevista_para)}
                                {o.agendamento && o.agendamento.recorrencia !== "nenhuma" ? ` · ${t("repetição")}` : ""}
                                {motivo ? ` · ${motivo}` : ""}
                              </p>
                            </div>
                            <Badge variant={d.tom}>{rotuloDoDesfecho(d.desfecho, t)}</Badge>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                  {historico.length > 0 && (
                    <ul className="divide-y rounded-md border">
                      {historico.map((a) => {
                        const d = desfechoDoAgendamento(a);
                        const motivo = rotuloDoMotivo(a.motivo, t);
                        return (
                          <li key={a.id} className="flex items-center gap-3 p-3 text-sm">
                            <div className="min-w-0 flex-1">
                              <p className="truncate font-medium">{a.title || a.body || a.media_filename || t("Arquivo anexado")}</p>
                              <p className="text-xs text-muted-foreground">
                                {quando(a.scheduled_at)}
                                {motivo ? ` · ${motivo}` : ""}
                              </p>
                            </div>
                            <Badge variant={d.tom}>{rotuloDoDesfecho(d.desfecho, t)}</Badge>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              )
            ) : pendentes.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("Nenhuma mensagem agendada nesta conversa.")}</p>
            ) : (
              <ul className="divide-y rounded-md border">
                {pendentes.map((a) => (
                  <li key={a.id} className="flex items-center gap-3 p-3 text-sm">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium">{a.title || a.body || a.media_filename || t("Arquivo anexado")}</p>
                      <p className="text-xs text-muted-foreground">
                        {quando(a.scheduled_at)}
                        {a.media_storage_path ? ` · ${t("com anexo")}` : ""}
                        {a.se_desconectado === "cancelar"
                          ? ` · ${
                              a.recorrencia !== "nenhuma"
                                ? t("pula esta vez se o número estiver desconectado")
                                : t("cancela se o número estiver desconectado")
                            }`
                          : ""}
                      </p>
                    </div>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      aria-label={t("Editar agendamento")}
                      title={t("Editar agendamento")}
                      onClick={() => setEditando(a)}
                    >
                      <PencilSimple size={16} weight="regular" aria-hidden />
                    </Button>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      aria-label={t("Cancelar mensagem agendada")}
                      title={t("Cancelar mensagem agendada")}
                      onClick={() => void cancelar(a.id)}
                    >
                      <Trash size={16} weight="regular" aria-hidden />
                    </Button>
                  </li>
                ))}
              </ul>
            )}

            {!relatorio && !verTodos && (
              <div className="flex justify-end">
                <Button type="button" onClick={() => setEditando("novo")}>
                  <Plus className="mr-1 size-4" aria-hidden /> {t("Adicionar")}
                </Button>
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Data e hora no fuso do navegador, no formato dos campos `date` e `time`. */
function partesLocais(iso: string): { data: string; hora: string } {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return { data: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, hora: `${p(d.getHours())}:${p(d.getMinutes())}` };
}

/** Formulário de criação ou, quando recebe `inicial`, de edição (PATCH). */
function FormularioDeAgendamento({
  inicial,
  conversationId,
  textoInicial,
  onCancelar,
  onSalvo,
}: {
  inicial?: Agendamento;
  conversationId: string;
  textoInicial: string;
  onCancelar: () => void;
  onSalvo: () => Promise<void>;
}) {
  const t = useT();
  const fusoDoNavegador = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  // The saved wall time belongs to its original zone. Legacy rows only have an
  // instant, which the fields below display in the browser's zone.
  const fuso = (inicial?.inicio_local && inicial.tz) || fusoDoNavegador;
  const inicio = inicial
    ? inicial.inicio_local
      ? { data: inicial.inicio_local.slice(0, 10), hora: inicial.inicio_local.slice(11, 16) }
      : partesLocais(inicial.scheduled_at)
    : { data: "", hora: "" };
  const [titulo, setTitulo] = useState(inicial?.title ?? "");
  const [texto, setTexto] = useState(inicial ? inicial.body : textoInicial);
  const [data, setData] = useState(inicio.data);
  const [hora, setHora] = useState(inicio.hora);
  const [recorrencia, setRecorrencia] = useState<string>(inicial?.recorrencia ?? "nenhuma");
  const [intervaloDias, setIntervaloDias] = useState(inicial?.intervalo_dias ? String(inicial.intervalo_dias) : "");
  const [temTermino, setTemTermino] = useState(Boolean(inicial?.termino_local));
  const [termino, setTermino] = useState(inicial?.termino_local ? inicial.termino_local.slice(0, 10) : "");
  const [seDesconectado, setSeDesconectado] = useState<"esperar" | "cancelar">(inicial?.se_desconectado ?? "esperar");
  const [salvando, setSalvando] = useState(false);
  const [anexo, setAnexo] = useState<AnexoDoAgendamento | null>(
    inicial?.media_storage_path
      ? {
          storage_path: inicial.media_storage_path,
          filename: inicial.media_filename ?? null,
          mime: inicial.media_mime ?? null,
          size: inicial.media_size_bytes ?? null,
        }
      : null,
  );
  const upload = useUploadMedia();
  const barradaPeloModoDeTeste = useBarradaPeloModoDeTeste(conversationId);

  /**
   * O arquivo sobe AGORA, pela rota de mídia da conversa — a mesma do Inbox. O
   * agendamento guarda o caminho; no horário, o envio manda esse caminho ao
   * `sendMessageHandler`, sem um segundo caminho de envio (#5980).
   */
  async function enviarArquivo(file: File | undefined) {
    if (!file) return;
    try {
      const enviado = await upload.mutateAsync({ conversationId, file });
      setAnexo({
        storage_path: enviado.storage_path,
        filename: enviado.media_filename ?? file.name,
        mime: enviado.media_mime,
        size: enviado.media_size_bytes,
      });
    } catch {
      // O `showApiError` do hook já mostrou o motivo; a prévia fica como estava.
    }
  }

  async function salvar() {
    // Com anexo, o texto é LEGENDA e pode ficar vazio: o que não pode é o
    // agendamento sair sem nada.
    if (!texto.trim() && !anexo) return toast.error(t("Escreva a mensagem ou anexe um arquivo."));
    if (!data || !hora) return toast.error(t("Escolha a data e a hora."));
    if (recorrencia === "a_cada_n_dias" && !intervaloDias) return toast.error(t("Informe de quantos em quantos dias."));
    let terminoLocal = null;
    if (recorrencia !== "nenhuma" && temTermino) {
      if (!termino) return toast.error(t("Preencha a data inicial e a data final."));
      // The editor only shows a date. Keep a saved cutoff earlier than 23:59
      // when the operator edits other fields without changing that date.
      const savedEnd = inicial?.termino_local;
      terminoLocal = savedEnd?.slice(0, 10) === termino ? savedEnd : `${termino}T23:59`;
    }
    setSalvando(true);
    // O servidor calcula a primeira ocorrência a partir da hora de parede e do fuso: o cliente não manda `scheduled_at`.
    const corpo = {
      title: titulo.trim() || null,
      body: texto.trim(),
      media_storage_path: anexo?.storage_path ?? null,
      media_filename: anexo?.filename ?? null,
      media_mime: anexo?.mime ?? null,
      media_size_bytes: anexo?.size ?? null,
      recorrencia,
      intervalo_dias: recorrencia === "a_cada_n_dias" ? Number(intervaloDias) : null,
      inicio_local: `${data}T${hora}`,
      termino_local: terminoLocal,
      tz: fuso,
      se_desconectado: seDesconectado,
    };
    try {
      if (!inicial || recorrencia === "nenhuma") {
        const quando = instanteDeLocal(parseLocal(corpo.inicio_local), fuso);
        if (quando.getTime() <= Date.now()) return toast.error(t("Escolha um horário no futuro."));
      }
      if (inicial) {
        await apiClient.patch(`/api/v1/mensagens-agendadas/${inicial.id}`, corpo);
        toast.success(t("Agendamento atualizado."));
      } else {
        await apiClient.post("/api/v1/mensagens-agendadas", { ...corpo, conversation_id: conversationId });
        toast.success(t("Mensagem agendada."));
      }
      await onSalvo();
    } catch {
      toast.error(inicial ? t("Não consegui salvar a edição. Confira os campos.") : t("Não consegui criar o agendamento. Confira os campos."));
    } finally {
      setSalvando(false);
    }
  }

  return (
    <div className="space-y-4">
      {barradaPeloModoDeTeste && (
        <p
          role="status"
          data-testid="agendada-modo-de-teste"
          className="rounded-md border border-warning-fg p-3 text-sm text-warning-fg"
        >
          {t("Este número está em modo de teste e este contato não está na lista de teste: a mensagem agendada não vai sair. Para liberar, um administrador abre Conexões › esse número › “Configurar acesso da IA”.")}{" "}
          <LinkPorPapel href="/app/connections" className="underline">
            {t("Abrir Conexões")}
          </LinkPorPapel>
        </p>
      )}
      <div className="space-y-1">
        <Label htmlFor="ag-titulo">{t("Título (opcional)")}</Label>
        <Input id="ag-titulo" value={titulo} onChange={(e) => setTitulo(e.target.value)} placeholder={t("Insira aqui o título")} />
      </div>
      <div className="space-y-1">
        <Label htmlFor="ag-texto">{t("Mensagem")}</Label>
        <Textarea id="ag-texto" value={texto} onChange={(e) => setTexto(e.target.value)} placeholder={t("Insira sua mensagem")} rows={4} />
      </div>
      {/* Anexo (#5980): PDF, imagem ou documento, com o texto acima como legenda. */}
      <div className="space-y-1">
        <Label htmlFor="ag-anexo">{t("Anexo (opcional)")}</Label>
        <div className="flex flex-wrap items-center gap-2">
          <input
            id="ag-anexo"
            type="file"
            aria-label={t("Enviar um arquivo do computador")}
            accept="application/pdf,image/*,.doc,.docx,.xls,.xlsx,.csv,.txt"
            disabled={upload.isPending || salvando}
            onChange={(e) => {
              void enviarArquivo(e.target.files?.[0]);
              // Limpar permite escolher o MESMO arquivo de novo depois de remover.
              e.target.value = "";
            }}
            className="text-sm"
            data-testid="ag-anexo"
          />
          {upload.isPending && <span className="text-xs text-muted-foreground">{t("Enviando o arquivo…")}</span>}
          {anexo && !upload.isPending && (
            <Button type="button" variant="ghost" size="sm" onClick={() => setAnexo(null)}>
              {t("Remover o anexo")}
            </Button>
          )}
        </div>
        {anexo ? (
          <p className="truncate text-sm text-muted-foreground" data-testid="ag-anexo-nome">
            {anexo.filename ?? t("Arquivo anexado")}
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">{t("PDF ou imagem. O texto acima vai como legenda.")}</p>
        )}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1">
          <Label htmlFor="ag-data">{t("Data")}</Label>
          <Input id="ag-data" type="date" value={data} onChange={(e) => setData(e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="ag-hora">{t("Hora")}</Label>
          <Input
            id="ag-hora"
            type="time"
            value={hora}
            onChange={(e) => setHora(e.target.value)}
            aria-describedby={fuso !== fusoDoNavegador ? "ag-fuso" : undefined}
          />
          {fuso !== fusoDoNavegador && (
            <p id="ag-fuso" className="text-xs text-muted-foreground">{t("Fuso horário")}: {fuso}</p>
          )}
        </div>
      </div>
      <div className="space-y-1">
        <Label htmlFor="ag-recorrencia">{t("Recorrência")}</Label>
        <select
          id="ag-recorrencia"
          className="h-9 w-full rounded-md border bg-background px-2 text-sm"
          value={recorrencia}
          onChange={(e) => setRecorrencia(e.target.value)}
        >
          <option value="nenhuma">{t("Nenhuma (envio único)")}</option>
          <option value="diaria">{t("Diária")}</option>
          <option value="semanal">{t("Semanal")}</option>
          <option value="quinzenal">{t("Quinzenal")}</option>
          <option value="mensal">{t("Mensal")}</option>
          <option value="trimestral">{t("Trimestral")}</option>
          <option value="semestral">{t("Semestral")}</option>
          <option value="anual">{t("Anual")}</option>
          <option value="a_cada_n_dias">{t("A cada N dias")}</option>
        </select>
      </div>
      {recorrencia === "a_cada_n_dias" && (
        <Input
          type="number"
          min={1}
          max={365}
          value={intervaloDias}
          onChange={(e) => setIntervaloDias(e.target.value)}
          placeholder={t("Insira de quantos em quantos dias")}
        />
      )}
      {recorrencia !== "nenhuma" && (
        <div className="space-y-2">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={temTermino} onChange={(e) => setTemTermino(e.target.checked)} />
            {t("Definir data de término")}
          </label>
          {temTermino && (
            <Input type="date" aria-label={t("Campo de data final")} value={termino} onChange={(e) => setTermino(e.target.value)} />
          )}
        </div>
      )}
      <div className="space-y-1">
        <Label htmlFor="ag-desconectado">{t("Se o WhatsApp estiver desconectado na hora")}</Label>
        <select
          id="ag-desconectado"
          className="h-9 w-full rounded-md border bg-background px-2 text-sm"
          value={seDesconectado}
          onChange={(e) => setSeDesconectado(e.target.value === "cancelar" ? "cancelar" : "esperar")}
        >
          <option value="esperar">{t("Esperar reconectar e enviar")}</option>
          <option value="cancelar">
            {recorrencia !== "nenhuma" ? t("Pular este envio") : t("Cancelar este envio")}
          </option>
        </select>
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onCancelar}>
          <X className="mr-1 size-4" aria-hidden /> {t("Cancelar")}
        </Button>
        <Button type="button" onClick={() => void salvar()} disabled={salvando || upload.isPending}>
          {salvando ? t("Salvando…") : inicial ? t("Salvar") : t("Criar")}
        </Button>
      </div>
    </div>
  );
}
