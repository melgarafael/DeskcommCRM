"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import { rotuloDoStatus, tomDoStatus } from "@/lib/followup/eventos-legiveis";
import { statusCancelavel } from "@/lib/followup/vocabulario";

/**
 * O enrollment vivo, como `ENROLLMENT_LIST_COLUMNS` o devolve.
 */
type EnrollmentRow = {
  id: string;
  pointer_id: string;
  contact_id: string;
  status: string;
  started_at: string;
  updated_at: string;
};

/**
 * O ponteiro de um fluxo de follow-up publicado — a fonte do `pointer_id` que
 * o POST de inscrição cobra. O GET sem `surface` já exclui os roteiros de
 * atendimento (eles não se inscrevem pelo relógio).
 */
type FlowRow = {
  id: string;
  name: string;
  status: string;
  active_version_id: string | null;
};

/**
 * Os status que OCUPAM A VAGA do contato: a lista do índice único
 * `idx_followup_enrollments_one_live` (`baseline.sql`) — a mesma de
 * `STATUS_VIVOS` em `lib/followup/inscricao-viva.ts`, copiada aqui porque aquele
 * módulo é de servidor. Com um deles de pé, iniciar outro volta 409; por isso é
 * esta lista que decide oferecer Iniciar.
 *
 * NÃO é a lista do CANCEL: o Parar pergunta ao servidor por `statusCancelavel`
 * (`lib/followup/vocabulario.ts`), a mesma `STATUS_CANCELAVEIS` que a rota do
 * cancel, a fila e o dossiê leem (#3434). Aquela inclui `coletando` (roteiro de
 * atendimento) e o `dormente`, que mostra Parar sem ocupar a vaga.
 */
const STATUS_QUE_OCUPAM_A_VAGA = ["active", "waiting_reply", "paused_handoff", "paused_manual"];

/**
 * A espera longa (migration 0308): a fila a mostra como viva, mas ela NÃO ocupa
 * a vaga — Iniciar segue oferecido ao lado do Parar. O cancel A ACEITA (o
 * `dormente` está em `STATUS_CANCELAVEIS`, `lib/followup/vocabulario.ts`), então
 * ela aparece com as duas portas: quem opera desiste de uma espera de dias sem
 * sair da conversa.
 */
const STATUS_DORMENTE = "dormente";

interface Props {
  contactId: string;
  /**
   * A conversa em que a seção está montada. Vai no POST de inscrição (#3746):
   * é o escopo de posse que o servidor confere — o Atendente inscreve o cliente
   * cuja conversa está com ele. Ausente (seção montada fora de uma conversa),
   * vale qualquer conversa do contato atribuída a ele.
   */
  conversationId?: string | null;
  /**
   * Sessão de acompanhamento (suporte), em que NADA é escrito: `requireSupportWrite`
   * recusa o POST e o cancel. Não é régua de papel — quem decide "posso inscrever
   * este cliente" é o servidor, no `meta.pode_inscrever` do GET.
   */
  somenteLeitura: boolean;
  /**
   * Parar continua `manager`+ (o cancel ficou fora do recorte do #3746). A
   * leitura não depende disto: quem não pode parar ainda vê o que está rodando.
   */
  podeParar: boolean;
}

/**
 * A lista, ou vazio. Se o formato vier diferente do contrato da rota, a seção
 * se oculta em vez de derrubar o painel inteiro — o mesmo princípio do estado
 * `erro` abaixo, e o que permite o painel ser montado por telas que só conhecem
 * o `crm-summary` (os dublês de um só `get` dos testes do painel).
 */
function listaDe<T>(valor: unknown): T[] {
  return Array.isArray(valor) ? (valor as T[]) : [];
}

/**
 * A PORTA DE FOLLOW-UP no painel da conversa (#3178).
 *
 * Qual fluxo está rodando neste contato, e as duas portas: iniciar um e parar o
 * que está de pé — sem sair do painel. Antes, isso só existia na fila de
 * follow-ups, longe da conversa onde a decisão é tomada.
 *
 * Lê o painel inteiro pelo MESMO canal (a rota, via `apiClient`), não por
 * react-query: assim o refetch da seção acompanha o do resumo, e os dublês de
 * um só `get` cobrem os dois. Como `RoteirosDoContato`, a seção se AUTO-OCULTA
 * quando não há enrollment vivo nem fluxo ativo — quem não usa o módulo não vê
 * a tela mudar.
 */
export function FollowupDoContato({
  contactId,
  conversationId = null,
  somenteLeitura,
  podeParar,
}: Props) {
  const t = useT();
  const [doContato, setDoContato] = useState<EnrollmentRow[] | null>(null);
  /**
   * A capacidade de INSCREVER, respondida pelo servidor (#3746): a MESMA régua
   * do POST (`lib/carteira/posse.ts`). Antes, o painel comparava
   * `role === "manager"` e negava o botão ao Atendente — inclusive ao dono do
   * cliente, que é justamente quem está atendendo.
   */
  const [podeInscrever, setPodeInscrever] = useState(false);
  const [fluxos, setFluxos] = useState<FlowRow[] | null>(null);
  const [erro, setErro] = useState(false);
  const [tentativa, setTentativa] = useState(0);
  const [escolhido, setEscolhido] = useState("");
  const [salvando, setSalvando] = useState(false);

  useEffect(() => {
    if (!contactId) return;
    let cancelado = false;
    setErro(false);
    async function carregar() {
      try {
        // O recorte por contato é do servidor (`?contact_id=`); sem `status`,
        // porque "vivo" aqui é mais de um estado (ver STATUS_QUE_OCUPAM_A_VAGA).
        const [rEnroll, rFluxos] = await Promise.all([
          apiClient.get<{ data: EnrollmentRow[]; meta?: { pode_inscrever?: boolean } }>(
            `/api/v1/ai/followups/enrollments?contact_id=${encodeURIComponent(contactId)}`,
          ),
          apiClient.get<{ data: FlowRow[] }>("/api/v1/ai/followup-flows"),
        ]);
        if (cancelado) return;
        setDoContato(listaDe<EnrollmentRow>(rEnroll.data).filter((e) => e.contact_id === contactId));
        // Ausente = não pode: a tela não inventa capacidade que o servidor não
        // afirmou, e o POST recusaria de qualquer jeito.
        setPodeInscrever(rEnroll.meta?.pode_inscrever === true);
        setFluxos(listaDe(rFluxos.data));
      } catch {
        if (cancelado) return;
        // Falha de leitura NÃO vira "nada rodando": os dados ficam nulos e a
        // seção some (não afirma nada sobre o negócio em cima de um erro).
        setErro(true);
        setDoContato(null);
        setFluxos(null);
        setPodeInscrever(false);
      }
    }
    void carregar();
    return () => {
      cancelado = true;
    };
  }, [contactId, tentativa]);

  const recarregar = useCallback(() => setTentativa((n) => n + 1), []);

  // A rota ordena por `updated_at` desc: o primeiro achado é o mais recente.
  const vivo = (doContato ?? []).find((e) => STATUS_QUE_OCUPAM_A_VAGA.includes(e.status)) ?? null;
  const dormente = vivo ? null : ((doContato ?? []).find((e) => e.status === STATUS_DORMENTE) ?? null);
  const exibido = vivo ?? dormente;
  // O Parar pergunta à MESMA lista que a rota do cancel lê (#3375): oferecer
  // botão para estado que o POST recusa com 409 é promessa falsa na tela — foi
  // assim que o `dormente` ficou meses sem Parar (#3407). A tela não decide
  // sozinha quem é cancelável; o `dormente` entra e sai daqui com a rota.
  const podeCancelar = exibido !== null && statusCancelavel(exibido.status);
  const fluxosAtivos = (fluxos ?? []).filter((f) => f.status === "active" && f.active_version_id);
  const nomeDoFluxo = (pointerId: string) => (fluxos ?? []).find((f) => f.id === pointerId)?.name ?? null;

  const iniciar = useCallback(async () => {
    if (!escolhido) return;
    setSalvando(true);
    try {
      await apiClient.post("/api/v1/ai/followups/enrollments", {
        pointer_id: escolhido,
        contact_id: contactId,
        // A conversa vai junto (#3746): é por ela que o servidor confere se o
        // cliente está com quem está inscrevendo.
        ...(conversationId ? { conversation_id: conversationId } : {}),
      });
      toast.success(t("Follow-up iniciado."));
      setEscolhido("");
      recarregar();
    } catch (erro) {
      // #3923 — a instalação não tem número conectado. O servidor manda 409 com
      // o código estável `service_channel_not_found`; a frase que o leigo
      // entende é escolhida AQUI, pelo código, e não pela prosa da resposta:
      // assim ela também sai traduzida no idioma de quem está na tela.
      toast.error(
        erro instanceof ApiError && erro.code === "service_channel_not_found"
          ? t("Conecte um número de WhatsApp antes de iniciar o follow-up.")
          : t("Não foi possível iniciar o follow-up."),
      );
    } finally {
      setSalvando(false);
    }
  }, [escolhido, contactId, conversationId, t, recarregar]);

  const parar = useCallback(async () => {
    // A guarda é a mesma da tela e da rota: sem estado cancelável, não há POST.
    if (!exibido || !statusCancelavel(exibido.status)) return;
    setSalvando(true);
    try {
      await apiClient.post(`/api/v1/ai/followups/enrollments/${exibido.id}/cancel`, {});
      toast.success(t("Follow-up encerrado."));
      recarregar();
    } catch {
      toast.error(t("Não foi possível encerrar o follow-up."));
    } finally {
      setSalvando(false);
    }
  }, [exibido, t, recarregar]);

  if (!contactId) return null;
  const carregando = !erro && (doContato === null || fluxos === null);
  if (carregando) return <Skeleton className="h-14 w-full" data-testid="inbox-followup-carregando" />;
  if (erro) return null;
  // Iniciar: a capacidade é do servidor (#3746) e a sessão de suporte não
  // escreve. Parar: régua própria, dita pelo painel (o cancel continua manager+).
  const podeIniciar = !vivo && !somenteLeitura && podeInscrever && fluxosAtivos.length > 0;
  // Nada a mostrar e nada a iniciar: a seção não existe (contrato de RoteirosDoContato).
  if (!exibido && !podeIniciar) return null;

  return (
    <section data-testid="inbox-followup">
      <h3 className="text-xs font-semibold text-text">{t("Follow-up")}</h3>
      {exibido && (
        <div data-testid="cartao-followup" className="mt-2 rounded-md border border-border p-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate font-medium">
              {nomeDoFluxo(exibido.pointer_id) ?? t("Fluxo de follow-up")}
            </span>
            <Badge variant={tomDoStatus(exibido.status)}>{rotuloDoStatus(exibido.status, t)}</Badge>
          </div>
          {/* Parar para o que a rota aceita e a seção mostra — a lista é a do
              cancel (`STATUS_CANCELAVEIS`), via `statusCancelavel`. */}
          {exibido && podeCancelar && podeParar && (
            <Button
              variant="outline"
              size="sm"
              className="mt-2"
              data-testid="parar-followup"
              disabled={salvando}
              onClick={parar}
            >
              {t("Parar follow-up")}
            </Button>
          )}
        </div>
      )}
      {podeIniciar && (
        <div className="mt-2 space-y-2">
          {/* Select nativo (o mesmo idioma do "Desfecho da demanda"): o teste o
              aciona por selectOptions, sem portal. */}
          <select
            aria-label={t("Fluxo de follow-up")}
            data-testid="escolher-fluxo-followup"
            className="h-11 w-full rounded-md border bg-background p-2 text-xs lg:h-auto"
            value={escolhido}
            onChange={(e) => setEscolhido(e.target.value)}
          >
            <option value="">{t("Escolha o fluxo")}</option>
            {fluxosAtivos.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
          <Button
            size="sm"
            data-testid="iniciar-followup"
            disabled={salvando || !escolhido}
            onClick={iniciar}
          >
            {t("Iniciar follow-up")}
          </Button>
        </div>
      )}
    </section>
  );
}
