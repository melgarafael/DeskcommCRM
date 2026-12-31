"use client";
import { TituloDaAgenda } from "@/components/agenda/TituloDaAgenda";
import { AgendasConectadas } from "@/components/agenda/AgendasConectadas";
import { AgendasDoOutlook } from "@/components/agenda/AgendasDoOutlook";
import { PrazosDePresenca } from "@/components/agenda/PrazosDePresenca";
import { AgendaDosColegas } from "@/components/agenda/AgendaDosColegas";
import type { RegraDosColegasNaAgenda } from "@/lib/agenda/colegas-na-agenda";
import { MeetComAcessoAberto } from "@/components/agenda/MeetComAcessoAberto";
import { ClientePelaAgenda } from "@/components/agenda/ClientePelaAgenda";
import { DiasBloqueados } from "@/components/agenda/DiasBloqueados";
import { ConfiguracaoDoServico } from "@/components/agenda/ConfiguracaoDoServico";

import { useMoedaDaOrgAtiva } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { MOEDA_PADRAO, parseReaisToCents } from "@/lib/money";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Button } from "@/components/ui/button";
import { LOCAIS_DE_ATENDIMENTO } from "@/lib/agenda/locais";
import {
  TETO_DE_LEMBRETES_EXTRAS,
  deMinutos,
  desempacotarLembretes,
  empacotarLembretes,
  lerPassosDoFormulario,
  minutosLivres,
  paraMinutos,
  type UnidadeDeAntecedencia,
} from "@/lib/agenda/lembretes";
import { apiClient } from "@/lib/api/client";

export interface TipoRow {
  service_enabled?: boolean;
  booking_mode?: string;
  service_capacity?: number | null;
  id: string;
  name: string;
  slug: string;
  description: string | null;
  category: string;
  duration_minutes: number;
  slot_interval_minutes?: number | null;
  location_kind: string;
  location_details: string | null;
  default_owner_user_id: string | null;
  requires_confirmation: boolean;
  is_active: boolean;
  reminder_enabled: boolean;
  /** Lembrete por e-mail quando não dá pelo WhatsApp (migration 9800). */
  reminder_email_enabled?: boolean;
  /** Bloco do negócio na descrição do evento do Google (migration 9209). Desligado de fábrica. */
  levar_dados_do_negocio?: boolean;
  reminder_channel_session_id?: string | null;
  /** Modelo aprovado para quando a janela de 24 h do cliente fechou (migration 9092). */
  reminder_meta_template_id?: string | null;
  reminder_minutes_before: number;
  reminder_extra_offsets_minutes: number[] | null;
  reminder_body: string | null;
  reminder_bodies: Record<string, string> | null;
  /** Texto da entrega do link do Meet. null = a frase de fábrica (#5062). */
  meeting_delivery_body?: string | null;
  /** Texto da remarcação do Meet. null = a frase de fábrica (#5062). */
  meeting_rescheduled_body?: string | null;
  /** #5154: degraus (minutos) cujo aviso sai sem a linha do link. Vazio = todos levam. */
  reminder_sem_link_offsets_minutes?: number[] | null;
  default_price_cents: number | null;
}

/**
 * As dez do CHECK da tabela, com o nome que o dono do negócio usa.
 *
 * ⚠️ O VALOR é o do banco e o RÓTULO é da tela — e os dois não se misturam. A
 * tabela guarda `reuniao` sem acento porque é chave; quem lê vê "Reunião". Se o
 * rótulo virasse valor, o CHECK recusaria e a recusa apareceria como erro
 * interno para quem está usando.
 */
const CATEGORIAS: Array<{ valor: string; rotulo: string }> = [
  { valor: "consulta", rotulo: "Consulta" },
  { valor: "procedimento", rotulo: "Procedimento" },
  { valor: "retorno", rotulo: "Retorno" },
  { valor: "visita", rotulo: "Visita" },
  { valor: "vistoria", rotulo: "Vistoria" },
  { valor: "reuniao", rotulo: "Reunião" },
  { valor: "call", rotulo: "Call" },
  { valor: "orcamento", rotulo: "Orçamento" },
  { valor: "demonstracao", rotulo: "Demonstração" },
  { valor: "outro", rotulo: "Outro" },
];

// Fonte única: a tela que MARCA precisa do mesmo vocabulário, e copiá-lo para lá
// faria uma das duas mostrar o código cru no dia em que um valor entrasse no
// CHECK do banco. Ver o cabeçalho de `lib/agenda/locais.ts`.
const LOCAIS = LOCAIS_DE_ATENDIMENTO;

const rotuloDe = (lista: ReadonlyArray<{ valor: string; rotulo: string }>, valor: string) =>
  lista.find((c) => c.valor === valor)?.rotulo ?? valor;

interface Rascunho {
  name: string;
  category: string;
  duration_minutes: number;
  location_kind: string;
  default_owner_user_id: string;
}

const VAZIO: Rascunho = {
  name: "",
  category: "consulta",
  duration_minutes: 30,
  location_kind: "in_person",
  default_owner_user_id: "",
};

function CampoDeIntervalo({ testId, valorInicial }: { testId: string; valorInicial?: number | null }) {
  const t = useT();
  const id = React.useId();
  const ajudaId = `${id}-ajuda`;
  // Keep the original interval when a server refresh updates the open form.
  const [intervaloInicial] = React.useState(valorInicial ?? "");
  return (
    <div className="flex min-w-0 flex-col gap-1 text-xs text-text-muted">
      <label htmlFor={id}>{t("Intervalo entre horários disponíveis (minutos)")}</label>
      <input
        id={id}
        name="slot_interval_minutes"
        type="number"
        min={5}
        max={1440}
        defaultValue={intervaloInicial}
        aria-describedby={ajudaId}
        data-testid={testId}
        className="rounded-md border border-border-control bg-surface-elevated p-2 text-sm text-text"
      />
      <span id={ajudaId}>{t("Deixe em branco para usar a duração do atendimento.")}</span>
    </div>
  );
}

function lerIntervaloAlterado(formulario: HTMLFormElement): number | null | undefined {
  const campo = formulario.elements.namedItem("slot_interval_minutes");
  if (!(campo instanceof HTMLInputElement)) return undefined;

  const intervalo = campo.value === "" ? null : campo.valueAsNumber;
  const inicial = campo.defaultValue === "" ? null : Number(campo.defaultValue);
  return intervalo === inicial ? undefined : intervalo;
}

/**
 * O LEMBRETE DO COMPROMISSO — a lista que faltava.
 *
 * O cron `agenda-reminder` lê `reminder_enabled` e os degraus desde o
 * `99c33257`, e a tela só deixava UM texto compartilhado e no máximo um extra
 * (mais dois escondidos numa caixa de vírgulas). Cada aviso agora é um cartão:
 * antecedência + mensagem. Quantos o operador quiser (teto de segurança no
 * CHECK, não na operação).
 *
 * ⚠️ **CAMPO DESABILITADO NÃO ENTRA NO `FormData`, e isso é o desenho.** Com o
 * aviso desligado o `PATCH` manda `reminder_enabled: false` e OMITE os degraus:
 * a lista guardada fica intacta para quando alguém religar, em vez de ser
 * sobrescrita por um valor que a tela não deixou ninguém escolher.
 */
type CartaoDeLembrete = {
  id: string;
  quantidade: number;
  unidade: UnidadeDeAntecedencia;
  body: string;
  /**
   * A opção por degrau (#5154). Vive no cartão, e não num mapa parallel, para
   * acompanhar o degrau quando a pessoa muda os minutos ou apaga o aviso.
   */
  comLink: boolean;
};

export interface CanalParaLembrete {
  id: string;
  nome: string;
}

/**
 * Um modelo aprovado que o lembrete consegue mandar — a página só passa os que
 * `modeloServeAoLembrete` aceita, com o número dono no rótulo: o modelo só sai
 * por ele (`lib/agenda/lembrete-por-modelo.ts`).
 */
export interface ModeloParaLembrete {
  id: string;
  nome: string;
}

function LembreteDoCompromisso({
  tipo,
  canais,
  erroCanais,
  modelos,
  erroModelos,
  emailDisponivel,
}: {
  tipo: TipoRow;
  canais: CanalParaLembrete[];
  erroCanais: string | null;
  modelos: ModeloParaLembrete[];
  erroModelos: string | null;
  emailDisponivel: boolean;
}) {
  const t = useT();
  const [ligado, setLigado] = React.useState(tipo.reminder_enabled);
  const [cartoes, setCartoes] = React.useState<CartaoDeLembrete[]>(() =>
    desempacotarLembretes({
      reminder_minutes_before: tipo.reminder_minutes_before,
      reminder_extra_offsets_minutes: tipo.reminder_extra_offsets_minutes,
      reminder_body: tipo.reminder_body,
      reminder_bodies: tipo.reminder_bodies,
      reminder_sem_link_offsets_minutes: tipo.reminder_sem_link_offsets_minutes,
    }).map((p, i) => {
      const u = deMinutos(p.minutes);
      return {
        id: `r${i + 1}`,
        quantidade: u.quantidade,
        unidade: u.unidade,
        body: p.body,
        comLink: p.comLink,
      };
    }),
  );
  // Semente = quantos cartões já nasceram. Passar o valor inicial não lê
  // `.current` no render — é o que o lint recusa em `++seq.current` no
  // inicializador do `useState`.
  const seq = React.useRef(cartoes.length);

  function minutosDe(c: CartaoDeLembrete) {
    return paraMinutos(c.quantidade, c.unidade);
  }

  function atualizar(id: string, patch: Partial<CartaoDeLembrete>) {
    setCartoes((cs) => cs.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  }

  function mudarUnidade(id: string, unidade: UnidadeDeAntecedencia) {
    setCartoes((cs) =>
      cs.map((c) => {
        if (c.id !== id) return c;
        const minutos = minutosDe(c);
        const quantidade =
          unidade === "dias"
            ? Math.max(1, Math.round(minutos / 1440))
            : unidade === "horas"
              ? Math.max(1, Math.round(minutos / 60))
              : minutos;
        return { ...c, unidade, quantidade };
      }),
    );
  }

  const teto = 1 + TETO_DE_LEMBRETES_EXTRAS;
  /**
   * Os dois tipos que têm "link da reunião" para (não) ir: o Meet pendente/
   * pronto e a sala `video_link` que a equipe escreveu. Os demais nunca ganham
   * a linha, e um interruptor ali não mudaria nada — por isso não aparece.
   */
  const temLinkDaReuniao =
    tipo.location_kind === "google_meet" ||
    tipo.location_kind === "microsoft_teams" ||
    tipo.location_kind === "video_link";
  const passos = cartoes.map((c) => ({
    minutes: minutosDe(c),
    body: c.body,
    comLink: c.comLink,
  }));

  return (
    <div className="grid gap-3 border-t border-border pt-3">
      <label className="flex items-center gap-2 text-xs text-text-muted">
        <input
          type="checkbox"
          name="reminder_enabled"
          checked={ligado}
          data-testid={`editar-lembrete-${tipo.id}`}
          onChange={(e) => setLigado(e.target.checked)}
          className="size-4 shrink-0 rounded-sm border-border accent-accent"
        />
        {t("Avisar o cliente antes do compromisso, pelo WhatsApp")}
      </label>
      <label className="grid gap-1 text-xs text-text-muted">
        {t("Canal para enviar os lembretes")}
        <select
          name="reminder_channel_session_id"
          disabled={!ligado || Boolean(erroCanais)}
          defaultValue={tipo.reminder_channel_session_id ?? ""}
          data-testid={`editar-lembrete-canal-${tipo.id}`}
          className="w-full min-w-0 rounded-md border border-border bg-surface p-2 text-sm text-text disabled:opacity-50 max-md:min-h-11"
        >
          <option value="">
            {t("Automático — conversa da reserva ou único canal disponível")}
          </option>
          {tipo.reminder_channel_session_id &&
          !canais.some((c) => c.id === tipo.reminder_channel_session_id) ? (
            <option value={tipo.reminder_channel_session_id}>
              {t("Canal configurado indisponível — escolha outro")}
            </option>
          ) : null}
          {canais.map((c) => (
            <option key={c.id} value={c.id}>
              {c.nome}
            </option>
          ))}
        </select>
        <span>
          {t(
            "O canal escolhido vale para todas as reservas deste tipo, inclusive as criadas manualmente. Se ele não puder enviar, a equipe recebe um aviso; o sistema não troca de número sozinho.",
          )}
        </span>
        {erroCanais ? (
          <span role="alert">
            {t(
              "Não foi possível carregar os canais. A escolha guardada será preservada; tente novamente.",
            )}
          </span>
        ) : null}
      </label>
      {/*
        O MODELO PARA FORA DA JANELA. No número oficial, texto livre só chega a
        quem escreveu nas últimas 24 h, e a reserva feita dias antes cai fora: sem
        modelo, o cron pula o lembrete e avisa a equipe (#2595). Com ele, o
        lembrete sai pelo modelo. Mesmo desenho do canal acima: desabilitado não
        entra no FormData, então falha de leitura preserva a escolha guardada.
      */}
      <label className="grid gap-1 text-xs text-text-muted">
        {t("Se a janela de 24 h do cliente já tiver fechado, mandar este modelo aprovado")}
        <select
          name="reminder_meta_template_id"
          disabled={!ligado || Boolean(erroModelos)}
          defaultValue={tipo.reminder_meta_template_id ?? ""}
          data-testid={`editar-lembrete-modelo-${tipo.id}`}
          className="w-full min-w-0 rounded-md border border-border bg-surface p-2 text-sm text-text disabled:opacity-50 max-md:min-h-11"
        >
          <option value="">
            {t("Nenhum — fora da janela o lembrete não sai e a equipe recebe um aviso")}
          </option>
          {tipo.reminder_meta_template_id &&
          !modelos.some((m) => m.id === tipo.reminder_meta_template_id) ? (
            <option value={tipo.reminder_meta_template_id}>
              {t("Modelo configurado indisponível — escolha outro")}
            </option>
          ) : null}
          {modelos.map((m) => (
            <option key={m.id} value={m.id}>
              {m.nome}
            </option>
          ))}
        </select>
        <span>
          {t(
            "Vale só para o número oficial, que depois de 24 horas sem mensagem do cliente aceita apenas modelo aprovado. O modelo sai pelo número dono dele, e as variáveis recebem, nesta ordem: {{1}} primeiro nome, {{2}} dia e hora, {{3}} título, {{4}} endereço.",
          )}
        </span>
        {erroModelos ? (
          <span role="alert">
            {t(
              "Não foi possível carregar os modelos aprovados. A escolha guardada será preservada; tente novamente.",
            )}
          </span>
        ) : modelos.length === 0 ? (
          <span>
            {t(
              "Nenhum modelo aprovado no WhatsApp ainda. Crie um em Conexões → Modelos e ele aparece aqui quando for aprovado.",
            )}
          </span>
        ) : null}
      </label>
      {/* Só com envio de e-mail configurado. Sem ele a caixa fica desabilitada, e o
          PATCH não manda o campo: a escolha guardada volta a valer quando houver envio. */}
      <div className="grid gap-1 text-xs text-text-muted">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            name="reminder_email_enabled"
            defaultChecked={tipo.reminder_email_enabled === true}
            disabled={!ligado || !emailDisponivel}
            data-testid={`editar-lembrete-email-${tipo.id}`}
            className="size-4 shrink-0 rounded-sm border-border accent-accent"
          />
          {t("Se não der pelo WhatsApp, avisar por e-mail")}
        </label>
        <span>
          {emailDisponivel
            ? t(
                "Vale para o contato com e-mail na ficha, quando a empresa não tem número que possa enviar, o contato não tem telefone ou a reserva veio pelo chat do site, que ele já pode ter fechado. Se o chat for o canal escolhido acima, o lembrete sai por ele. O e-mail leva o mesmo texto do lembrete, com a sua marca.",
              )
            : t("Para usar, configure antes o envio de e-mail desta empresa ou da instalação.")}
        </span>
      </div>
      <input
        type="hidden"
        name="reminder_steps"
        value={JSON.stringify(passos)}
        disabled={!ligado}
      />
      <ul className="grid gap-3">
        {cartoes.map((c, i) => {
          const min = c.unidade === "dias" ? 1 : c.unidade === "horas" ? 1 : 15;
          const max = c.unidade === "dias" ? 7 : c.unidade === "horas" ? 168 : 10080;
          return (
            <li
              key={c.id}
              className="grid gap-2 rounded-md border border-border bg-surface-elevated p-3"
            >
              <div className="flex flex-wrap items-end gap-2">
                <label className="flex min-w-22 flex-col gap-1 text-xs text-text-muted">
                  {t("Quanto antes")}
                  <input
                    type="number"
                    min={min}
                    max={max}
                    disabled={!ligado}
                    value={c.quantidade}
                    onChange={(e) => atualizar(c.id, { quantidade: Number(e.target.value) })}
                    data-testid={
                      i === 0
                        ? `editar-lembrete-minutos-${tipo.id}`
                        : `editar-lembrete-minutos-${tipo.id}-${i}`
                    }
                    className="rounded-md border border-border bg-surface p-2 text-sm text-text disabled:opacity-50"
                  />
                </label>
                <label className="flex min-w-28 flex-col gap-1 text-xs text-text-muted">
                  <span className="sr-only">{t("Unidade")}</span>
                  <select
                    disabled={!ligado}
                    value={c.unidade}
                    onChange={(e) => mudarUnidade(c.id, e.target.value as UnidadeDeAntecedencia)}
                    data-testid={
                      i === 0
                        ? `editar-lembrete-unidade-${tipo.id}`
                        : `editar-lembrete-unidade-${tipo.id}-${i}`
                    }
                    className="rounded-md border border-border bg-surface p-2 text-sm text-text disabled:opacity-50"
                  >
                    <option value="minutos">{t("minutos")}</option>
                    <option value="horas">{t("horas")}</option>
                    <option value="dias">{t("dias")}</option>
                  </select>
                </label>
                <span className="pb-2 text-xs text-text-muted">{t("antes")}</span>
                {ligado && cartoes.length > 1 ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="ml-auto"
                    data-testid={`editar-lembrete-remover-${tipo.id}-${i}`}
                    onClick={() => setCartoes((cs) => cs.filter((x) => x.id !== c.id))}
                  >
                    {t("Remover")}
                  </Button>
                ) : null}
              </div>
              <label className="flex flex-col gap-1 text-xs text-text-muted">
                {t("Mensagem deste lembrete")}
                <textarea
                  rows={3}
                  maxLength={1000}
                  disabled={!ligado}
                  value={c.body}
                  onChange={(e) => atualizar(c.id, { body: e.target.value })}
                  placeholder={t(
                    "Oi {{nome}}! Passando pra lembrar: {{titulo}}, {{dia}} às {{hora}}.",
                  )}
                  data-testid={
                    i === 0
                      ? `editar-lembrete-texto-${tipo.id}`
                      : `editar-lembrete-texto-${tipo.id}-${i}`
                  }
                  className="rounded-md border border-border bg-surface p-2 text-sm text-text disabled:opacity-50"
                />
              </label>
              {/* #5154: só os tipos com link da reunião ganham o interruptor.
                  Noutro tipo ele não mudaria nada, e controle que não muda nada
                  ensina a não confiar nos que mudam. */}
              {temLinkDaReuniao ? (
                <label className="flex items-start gap-2 text-xs text-text-muted">
                  <input
                    type="checkbox"
                    checked={c.comLink}
                    disabled={!ligado}
                    onChange={(e) => atualizar(c.id, { comLink: e.target.checked })}
                    data-testid={
                      i === 0
                        ? `editar-lembrete-link-${tipo.id}`
                        : `editar-lembrete-link-${tipo.id}-${i}`
                    }
                    className="mt-0.5 size-4 shrink-0 rounded-sm border-border accent-accent disabled:opacity-50"
                  />
                  <span className="grid gap-0.5">
                    <span>{t("Incluir o link da reunião neste lembrete")}</span>
                    <span className="text-[11px]">
                      {t(
                        "Desligado, este aviso sai sem a linha do link e sem a frase de que ele chega pela conversa.",
                      )}
                    </span>
                  </span>
                </label>
              ) : null}
            </li>
          );
        })}
      </ul>
      {ligado && cartoes.length < teto ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="w-fit"
          data-testid={`editar-lembrete-adicionar-${tipo.id}`}
          onClick={() => {
            const u = deMinutos(minutosLivres(cartoes.map(minutosDe)));
            setCartoes((cs) => [
              ...cs,
              {
                id: `r${++seq.current}`,
                quantidade: u.quantidade,
                unidade: u.unidade,
                body: "",
                comLink: true,
              },
            ]);
          }}
        >
          {t("Adicionar lembrete")}
        </Button>
      ) : null}
      <p className="text-[11px] text-text-muted">
        {t(
          "Deixe a mensagem em branco para o texto padrão. Variáveis: {{nome}}, {{titulo}}, {{dia}}, {{hora}}, {{endereco}}, {{lugar}}.",
        )}
      </p>
    </div>
  );
}

export function TiposDeAgendamentoClient({
  tiposIniciais,
  canais = [],
  erroCanais = null,
  modelos = [],
  erroModelos = null,
  emailDisponivel = false,
  tituloDaAgenda = null,
  pessoas,
  podeEditar,
  usuarioAtualId,
  podeConfigurarGoogle,
  outlook,
  erroDeLeitura = null,
  clientePelaAgendaLigado,
  podeLigarClientePelaAgenda,
  colegasPodemMexerNaAgendaLigado,
  regraDosColegas,
  setoresDaOrg = [],
  podeMudarAgendaDosColegas,
  meetAbertoLigado,
  podeMudarMeetAberto,
}: {
  tiposIniciais: TipoRow[];
  canais?: CanalParaLembrete[];
  erroCanais?: string | null;
  /** Modelos aprovados que o lembrete consegue mandar fora da janela de 24 h. */
  modelos?: ModeloParaLembrete[];
  erroModelos?: string | null;
  /** A organização tem por onde mandar e-mail (conta própria ou a da instalação). */
  emailDisponivel?: boolean;
  tituloDaAgenda?: string | null;
  pessoas: Array<{ id: string; papel: string; nome: string }>;
  podeEditar: boolean;
  usuarioAtualId: string;
  podeConfigurarGoogle: boolean;
  /** Ausente = a instalação não tem Outlook e a pessoa não tem conta conectada. */
  outlook?: { configurado: boolean };
  /** Mensagem do banco quando a consulta FALHOU. `null` = a consulta rodou. */
  erroDeLeitura?: string | null;
  /** `organizations.settings.crm.cliente_pela_agenda`, lido pela página. */
  clientePelaAgendaLigado: boolean;
  podeLigarClientePelaAgenda: boolean;
  /** `organizations.settings.colegas_podem_mexer_na_agenda` (migration 0343). */
  colegasPodemMexerNaAgendaLigado: boolean;
  /** A regra inteira (#5304), já lida da organização pela página. */
  regraDosColegas?: RegraDosColegasNaAgenda;
  /** Setores de Equipe → Atendimento, para o modo por setor. */
  setoresDaOrg?: Array<{ id: string; nome: string }>;
  podeMudarAgendaDosColegas: boolean;
  /** `organizations.settings.google_meet_acesso_aberto` (migration 0648, issue #2063). */
  meetAbertoLigado: boolean;
  podeMudarMeetAberto: boolean;
}) {
  const t = useT();
  const router = useRouter();
  // A moeda da organização é a régua do preço padrão digitado aqui (#3367).
  // O leitor de sessão devolve a MESMA coluna que `moedaDaOrganizacao` lê no
  // servidor (`organizations.currency`), e cai no padrão fora do provider —
  // mesma degradação das outras telas de dinheiro.
  const moeda = useMoedaDaOrgAtiva() ?? MOEDA_PADRAO;
  const [criando, setCriando] = React.useState(false);
  const [serviceDraft, setServiceDraft] = React.useState(false);
  /**
   * O RASCUNHO NASCE COM QUEM ESTÁ CRIANDO.
   *
   * O tipo nascia sem dono por padrão DA PRÓPRIA TELA: `VAZIO` trazia
   * `default_owner_user_id: ""`, o POST omitia o campo, a coluna não tem default
   * no banco — e a lista passava a acusar "sem responsável — não aparece para
   * marcar", um estado que a tela mesma fabricou. Foi assim que "Call
   * Estratégica" nasceu inútil na instalação do dono do produto.
   *
   * A migration 0195 não alcança este caso por construção: o trigger dela é
   * `after insert on user_organizations`, guardado ao PRIMEIRO membro ativo. Ele
   * dispara quando entra MEMBRO, nunca quando entra TIPO — e a org do dono já
   * tinha membro havia tempo.
   *
   * O default vive AQUI e não no POST de propósito: forçar o criador na rota
   * transformaria "Definir depois" num controle decorativo, e deixar um tipo sem
   * dono continua sendo escolha legítima de quem opera.
   */
  const novoRascunho = (): Rascunho => ({
    ...VAZIO,
    default_owner_user_id: usuarioAtualId,
  });
  const [rascunho, setRascunho] = React.useState(novoRascunho);
  const [salvando, setSalvando] = React.useState(false);
  const [editandoId, setEditandoId] = React.useState<string | null>(null);
  const [servicoId, setServicoId] = React.useState<string | null>(null);

  async function comErro(acao: () => Promise<unknown>, mensagem: string) {
    setSalvando(true);
    try {
      await acao();
      toast.success(mensagem);
      // `refresh` e não estado local: quem sabe o que ficou gravado é o servidor.
      router.refresh();
      return true;
    } catch (err) {
      showApiError(err);
      return false;
    } finally {
      setSalvando(false);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4" data-testid="tipos-de-agendamento-config">
      {podeEditar && servicoId && <ConfiguracaoDoServico key={servicoId} typeId={servicoId} name={tiposIniciais.find((x) => x.id === servicoId)?.name ?? ""} pessoas={pessoas} onClose={() => setServicoId(null)} onEditType={() => { setEditandoId(servicoId); setServicoId(null); }}/>}
      {podeEditar ? (
        <div>
          {criando ? (
            <form
              data-testid="form-novo-tipo"
              className="grid gap-3 rounded-lg border border-border bg-surface p-4 sm:grid-cols-2"
              onSubmit={async (e) => {
                e.preventDefault();
                const intervalo = new FormData(e.currentTarget).get("slot_interval_minutes");
                const feito = await comErro(
                  () =>
                    apiClient.post("/api/v1/agenda/tipos", {
                      name: rascunho.name.trim(),
                      category: rascunho.category,
                      duration_minutes: Number(rascunho.duration_minutes),
                      ...(intervalo ? { slot_interval_minutes: Number(intervalo) } : {}),
                      location_kind: rascunho.location_kind,
                      ...(serviceDraft ? { service_draft: true } : {}),
                      ...(rascunho.default_owner_user_id
                        ? { default_owner_user_id: rascunho.default_owner_user_id }
                        : {}),
                    }),
                  t("Tipo de agendamento criado."),
                );
                if (feito) {
                  setCriando(false);
                  setRascunho(novoRascunho());
                  setServiceDraft(false);
                }
              }}
            >
              <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
                {t("Nome")}
                <input
                  data-testid="novo-tipo-nome"
                  required
                  minLength={2}
                  value={rascunho.name}
                  onChange={(e) => setRascunho((r) => ({ ...r, name: e.target.value }))}
                  placeholder={t("Retorno")}
                  className="rounded-md border border-border-control bg-surface-elevated p-2 text-sm text-text"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
                {t("Categoria")}
                <select
                  data-testid="novo-tipo-categoria"
                  value={rascunho.category}
                  onChange={(e) => setRascunho((r) => ({ ...r, category: e.target.value }))}
                  className="rounded-md border border-border-control bg-surface-elevated p-2 text-sm text-text"
                >
                  {CATEGORIAS.map((c) => (
                    <option key={c.valor} value={c.valor}>
                      {t(c.rotulo)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
                {t("Duração (minutos)")}
                <input
                  data-testid="novo-tipo-duracao"
                  type="number"
                  min={5}
                  max={1440}
                  value={rascunho.duration_minutes}
                  onChange={(e) =>
                    setRascunho((r) => ({ ...r, duration_minutes: Number(e.target.value) }))
                  }
                  className="rounded-md border border-border-control bg-surface-elevated p-2 text-sm text-text"
                />
              </label>
              <CampoDeIntervalo testId="novo-tipo-intervalo" />
              <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
                {t("Onde acontece")}
                <select
                  data-testid="novo-tipo-local"
                  value={rascunho.location_kind}
                  onChange={(e) => setRascunho((r) => ({ ...r, location_kind: e.target.value }))}
                  className="rounded-md border border-border-control bg-surface-elevated p-2 text-sm text-text"
                >
                  {LOCAIS.map((l) => (
                    <option key={l.valor} value={l.valor}>
                      {t(l.rotulo)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-xs font-medium text-text-muted sm:col-span-2">
                {/* ⚠️ SEM RESPONSÁVEL NÃO HÁ AGENDA. `lib/agenda/consulta.ts` exige
                    dono para saber de QUEM é a jornada; sem ele a rota devolve
                    `sem_responsavel` e a tela de marcar não oferece horário nenhum.
                    Era exatamente o estado dos três tipos semeados. */}
                {t("Quem atende (sem isto, não há horário para oferecer)")}
                <select
                  data-testid="novo-tipo-dono"
                  value={rascunho.default_owner_user_id}
                  onChange={(e) =>
                    setRascunho((r) => ({ ...r, default_owner_user_id: e.target.value }))
                  }
                  className="rounded-md border border-border-control bg-surface-elevated p-2 text-sm text-text"
                >
                  <option value="">{t("Definir depois")}</option>
                  {pessoas.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.nome}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={serviceDraft} onChange={(e) => setServiceDraft(e.target.checked)}/>{t("Criar como serviço em rascunho")}</label>
              {serviceDraft && <p className="text-sm text-text-muted">{t("Depois de criar, abra Serviço e horários para configurar e ativar. Nenhuma reserva é oferecida antes da ativação.")}</p>}
              <div className="flex justify-end gap-2 sm:col-span-2">
                <Button type="button" variant="ghost" size="sm" onClick={() => setCriando(false)}>
                  {t("Cancelar")}
                </Button>
                <Button type="submit" size="sm" data-testid="salvar-novo-tipo" disabled={salvando}>
                  {salvando ? t("Criando…") : t("Criar tipo")}
                </Button>
              </div>
            </form>
          ) : (
            <Button size="sm" data-testid="abrir-novo-tipo" onClick={() => setCriando(true)}>
              {t("Novo tipo de agendamento")}
            </Button>
          )}
        </div>
      ) : null}

      <ul className="flex flex-col gap-2" data-testid="lista-de-tipos">
        {/*
          TRÊS ESTADOS, NÃO DOIS. "A consulta falhou" nunca pode ser desenhada
          como "não há nada": foi assim que esta tela disse "nenhum tipo" com
          quatro tipos ativos no banco, enquanto a API recusava criar um deles
          por duplicidade. Quem lê "ainda não existe" vai CRIAR — e leva um erro
          que não explica nada.
        */}
        {erroDeLeitura ? (
          <li
            data-testid="erro-ao-ler-tipos"
            role="alert"
            className="rounded-lg border border-destructive/50 bg-destructive/5 p-4 text-sm"
          >
            <p className="font-medium text-destructive">
              {t("Não consegui carregar os tipos de agendamento.")}
            </p>
            <p className="mt-1 text-text-muted">
              {t(
                "Isto é uma falha de leitura, não uma lista vazia — pode haver tipos cadastrados que não estão aparecendo. Recarregue a página; se continuar, avise quem cuida da instalação.",
              )}
            </p>
            <p className="mt-1 font-mono text-xs text-text-muted">{erroDeLeitura}</p>
          </li>
        ) : tiposIniciais.length === 0 ? (
          <li
            data-testid="sem-tipos"
            className="rounded-lg border border-border bg-surface p-4 text-sm text-text-muted"
          >
            {t(
              "Nenhum tipo de agendamento ainda. Crie o primeiro para que a Agenda tenha o que oferecer.",
            )}
          </li>
        ) : null}
        {tiposIniciais.map((tipo) => (
          <li
            key={tipo.id}
            data-testid={`tipo-${tipo.id}`}
            className={`rounded-lg border border-border bg-surface p-3 ${tipo.is_active ? "" : "opacity-60"}`}
          >
            <div className="flex flex-wrap items-center gap-2">
              {/* Sem t(): é o nome que quem opera digitou no campo acima, não
                  rótulo do sistema — traduzir trocaria "Retorno" por
                  "Seguimiento" (chave existente, de outro contexto). */}
              <span className="text-sm font-medium text-text">{tipo.name}</span>
              <span className="rounded-full border border-border px-2 py-0.5 text-[11px] text-text-muted">
                {t(rotuloDe(CATEGORIAS, tipo.category))}
              </span>
              <span className="text-xs tabular-nums text-text-muted">{tipo.duration_minutes} {t("min")}</span>
              <span className="text-xs text-text-muted">{t(rotuloDe(LOCAIS, tipo.location_kind))}</span>
              {tipo.service_enabled && <span className="text-xs text-text-muted">{tipo.booking_mode === "collective_limited" ? `${t("Coletivo com capacidade")} · ${tipo.service_capacity}` : tipo.booking_mode === "collective_unlimited" ? t("Coletivo sem limite automático") : t("Individual por profissional")}</span>}
              {!tipo.default_owner_user_id && !tipo.service_enabled ? (
                // O aviso existe porque o sintoma é MUDO: sem dono, a tela de
                // marcar simplesmente não mostra horário, sem dizer por quê.
                //
                // E ele É A PORTA quando há como resolver. Antes era um `<span>`
                // inerte: acusava o estado e a única saída era descobrir sozinho
                // que o botão "Editar" abre um seletor de responsável. Acusar sem
                // oferecer caminho é o mesmo defeito do aviso da Agenda que não
                // levava aos horários — dito duas vezes no mesmo produto.
                //
                // Mesmo `data-testid` nos dois ramos: ele é contrato de quem lê a
                // tela, e trocá-lo faria a cerca existente parar de encontrar o
                // aviso sem nada acusar.
                podeEditar ? (
                  <button
                    type="button"
                    data-testid={`sem-dono-${tipo.id}`}
                    onClick={() => setEditandoId(tipo.id)}
                    className="text-xs text-warning underline underline-offset-2"
                  >
                    {t("sem responsável — definir quem atende")}
                  </button>
                ) : (
                  <span data-testid={`sem-dono-${tipo.id}`} className="text-xs text-warning">
                    {t("sem responsável — não aparece para marcar")}
                  </span>
                )
              ) : null}
              {tipo.reminder_enabled ? (
                // O estado tem de aparecer SEM abrir o formulário: um aviso que
                // sai sozinho para o telefone do cliente é a última coisa que
                // pode viver escondida atrás de um clique em "Editar".
                <span
                  data-testid={`lembrete-ligado-${tipo.id}`}
                  className="text-xs text-text-muted tabular-nums"
                >
                  {t("avisa o cliente")}{" "}
                  {[tipo.reminder_minutes_before, ...(tipo.reminder_extra_offsets_minutes ?? [])]
                    .sort((a, b) => b - a)
                    .join(", ")}{" "}
                  {t("min")} {t("antes")}
                  {tipo.reminder_body || Object.keys(tipo.reminder_bodies ?? {}).length > 0
                    ? ` · ${t("texto próprio")}`
                    : ""}
                </span>
              ) : null}
              {!tipo.is_active ? <span className="text-xs text-text-subtle">{tipo.service_enabled ? t("Rascunho: novas reservas estão desativadas.") : t("desativado")}</span> : null}
              {podeEditar ? (
                <span className="ml-auto flex flex-wrap gap-1">
                  {(tipo.is_active || !tipo.service_enabled) && <Button variant="outline" size="sm" className="h-auto min-h-11 whitespace-normal text-left" onClick={() => { setServicoId(servicoId === tipo.id ? null : tipo.id); window.scrollTo({ top: 0, behavior: "smooth" }); }}>{t("Configurar")} {tipo.name}</Button>}
                  <Button
                    variant="ghost"
                    size="sm"
                    data-testid={`editar-${tipo.id}`}
                    onClick={() => setEditandoId(editandoId === tipo.id ? null : tipo.id)}
                  >
                    {editandoId === tipo.id ? t("Fechar") : t("Editar")}
                  </Button>
                  {tipo.is_active ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      data-testid={`desativar-${tipo.id}`}
                      disabled={salvando}
                      onClick={() =>
                        void comErro(
                          () => apiClient.delete("/api/v1/agenda/tipos", { id: tipo.id }),
                          "Tipo desativado.",
                        )
                      }
                    >
                      {t("Desativar")}
                    </Button>
                  ) : tipo.service_enabled ? (
                    <Button variant="outline" size="sm" className="h-auto min-h-11 whitespace-normal text-left" onClick={() => { setServicoId(tipo.id); window.scrollTo({ top: 0, behavior: "smooth" }); }}>{t("Configurar")} {tipo.name}</Button>
                  ) : (
                    <Button
                      variant="ghost"
                      size="sm"
                      data-testid={`reativar-${tipo.id}`}
                      disabled={salvando}
                      onClick={() =>
                        void comErro(
                          // Rota PRÓPRIA, e o `as never` que estava aqui saiu.
                          //
                          // Este botão nunca funcionou: mandava `is_active` num
                          // PATCH cujo schema é `criarSchema.partial()`, onde
                          // esse campo não existe. Zod descarta chave
                          // desconhecida em silêncio, o corpo chegava vazio e a
                          // resposta era 422 "Nenhum campo para alterar.". O
                          // cast era o que impedia o typecheck de acusar.
                          () => apiClient.post("/api/v1/agenda/tipos/reativar", { id: tipo.id }),
                          "Tipo reativado.",
                        )
                      }
                    >
                      {t("Reativar")}
                    </Button>
                  )}
                </span>
              ) : null}
            </div>

            {editandoId === tipo.id ? (
              <form
                data-testid={`form-editar-${tipo.id}`}
                className="mt-3 flex flex-col gap-3 border-t border-border pt-3"
                onSubmit={async (e) => {
                  e.preventDefault();
                  const dados = new FormData(e.currentTarget);
                  const intervalo = lerIntervaloAlterado(e.currentTarget);
                  const feito = await comErro(
                    () =>
                      apiClient.patch("/api/v1/agenda/tipos", {
                        id: tipo.id,
                        name: String(dados.get("name") ?? "").trim(),
                        category: String(dados.get("category") ?? tipo.category),
                        duration_minutes: Number(
                          dados.get("duration_minutes") ?? tipo.duration_minutes,
                        ),
                        ...(intervalo === undefined ? {} : { slot_interval_minutes: intervalo }),
                        // `|| null`, e NÃO omitir quando vazio.
                        //
                        // A tela oferece `<option value="">{t("Sem responsável")}</option>`
                        // logo abaixo, e omitir o campo fazia essa escolha não
                        // chegar ao servidor: depois de definido, o responsável não
                        // podia mais ser removido. Controle que a tela oferece e o
                        // código ignora é o pior dos dois — pior que não existir,
                        // porque quem clica conclui que salvou.
                        //
                        // `alterarSchema` aceita `nullish()`, então o nulo é
                        // contrato, não contorno. O efeito de limpar é a agenda
                        // daquele tipo parar de oferecer horário e o aviso amarelo
                        // voltar — que é o laço de retorno correto.
                        default_owner_user_id:
                          String(dados.get("default_owner_user_id") ?? "") || null,
                        // Caixa desmarcada não aparece no `FormData` — daí a
                        // comparação, e não um `Boolean(...)` do valor ausente.
                        // Vazio é uma ESCOLHA (voltar a digitar na hora), e
                        // por isso vira `null` em vez de sumir do corpo: omitir
                        // deixaria o preço antigo gravado e a tela mentindo.
                        default_price_cents: (() => {
                          const bruto = String(dados.get("default_price_cents") ?? "").trim();
                          if (bruto === "") return null;
                          // Lido pela régua da moeda da organização (#3367): em
                          // dólar `1,300` é mil e trezentos, e o preço sugerido
                          // que a comanda recebe nasce no mesmo centavo.
                          const cents = parseReaisToCents(bruto, moeda);
                          return cents === null ? null : cents;
                        })(),
                        reminder_enabled: dados.get("reminder_enabled") === "on",
                        // Vazio vira `null` para o tipo VOLTAR à frase de
                        // fábrica — o mesmo contrato de `reminder_body`. Se o
                        // campo sumisse do corpo, apagar o texto não teria
                        // efeito e a tela mentiria.
                        meeting_delivery_body:
                          String(dados.get("meeting_delivery_body") ?? "").trim() || null,
                        meeting_rescheduled_body:
                          String(dados.get("meeting_rescheduled_body") ?? "").trim() || null,
                        levar_dados_do_negocio: dados.get("levar_dados_do_negocio") === "on",
                        // O campo desabilitado também não aparece, e omitir é o
                        // certo: desligar o aviso não pode apagar a lista que
                        // alguém escolheu (ver `LembreteDoCompromisso`).
                        ...(dados.get("reminder_enabled") === "on"
                          ? (() => {
                              const emp = empacotarLembretes(
                                lerPassosDoFormulario(String(dados.get("reminder_steps") ?? "")),
                              );
                              return {
                                ...(emailDisponivel
                                  ? { reminder_email_enabled: dados.get("reminder_email_enabled") === "on" }
                                  : {}),
                                ...(dados.has("reminder_channel_session_id")
                                  ? {
                                      reminder_channel_session_id:
                                        String(dados.get("reminder_channel_session_id") || "") ||
                                        null,
                                    }
                                  : {}),
                                ...(dados.has("reminder_meta_template_id")
                                  ? {
                                      reminder_meta_template_id:
                                        String(dados.get("reminder_meta_template_id") || "") ||
                                        null,
                                    }
                                  : {}),
                                reminder_minutes_before: emp.principal,
                                reminder_extra_offsets_minutes: emp.extras,
                                reminder_body: emp.corpoPrincipal,
                                reminder_bodies: emp.corposExtras,
                                reminder_sem_link_offsets_minutes: emp.degrausSemLink,
                              };
                            })()
                          : {}),
                      }),
                    "Tipo alterado.",
                  );
                  if (feito) setEditandoId(null);
                }}
              >
                <div className="grid min-w-0 gap-3 sm:grid-cols-[minmax(0,1fr)_8rem_minmax(0,18rem)]">
                  <label className="flex flex-col gap-1 text-xs text-text-muted">
                    {t("Nome")}
                    <input
                      name="name"
                      defaultValue={tipo.name}
                      data-testid={`editar-nome-${tipo.id}`}
                      className="rounded-md border border-border bg-surface-elevated p-2 text-sm text-text"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-text-muted">
                    {t("Duração")}
                    <input
                      name="duration_minutes"
                      type="number"
                      min={5}
                      max={1440}
                      defaultValue={tipo.duration_minutes}
                      data-testid={`editar-duracao-${tipo.id}`}
                      className="rounded-md border border-border bg-surface-elevated p-2 text-sm text-text"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-text-muted">
                    {t("Quem atende")}
                    <select
                      name="default_owner_user_id"
                      defaultValue={tipo.default_owner_user_id ?? ""}
                      data-testid={`editar-dono-${tipo.id}`}
                      className="rounded-md border border-border bg-surface-elevated p-2 text-sm text-text"
                    >
                      <option value="">{t("Sem responsável")}</option>
                      {pessoas.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.nome}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-text-muted">
                    {t("Preço padrão")}
                    <input
                      name="default_price_cents"
                      type="text"
                      inputMode="decimal"
                      placeholder={t("digite na hora")}
                      defaultValue={
                        tipo.default_price_cents === null
                          ? ""
                          : (tipo.default_price_cents / 100).toFixed(2)
                      }
                      data-testid={`editar-preco-${tipo.id}`}
                      className="rounded-md border border-border bg-surface-elevated p-2 text-sm text-text"
                    />
                    <span className="text-[11px] text-text-muted">
                      {t("Opcional. Vira o valor sugerido na comanda, e pode ser mudado lá.")}
                    </span>
                  </label>
                </div>
                <div className="sm:max-w-xs">
                  <CampoDeIntervalo testId={`editar-intervalo-${tipo.id}`} valorInicial={tipo.slot_interval_minutes} />
                </div>
                {/* Doc 272 = B: desligado de fábrica. No Google todo convidado lê
                    a descrição — inclusive o cliente com e-mail na ficha. */}
                <label className="flex items-start gap-2 border-t border-border pt-3 text-xs text-text-muted">
                  <input
                    type="checkbox"
                    name="levar_dados_do_negocio"
                    defaultChecked={tipo.levar_dados_do_negocio === true}
                    data-testid={`editar-levar-negocio-${tipo.id}`}
                    className="mt-0.5 size-4 shrink-0 rounded-sm border-border accent-accent"
                  />
                  <span className="grid gap-0.5">
                    <span>{t("Levar os dados do negócio para o Google")}</span>
                    <span className="text-[11px]">
                      {t("Negócio, etapa, produtos, cliente e telefone entram na descrição do evento. Todo convidado lê, inclusive o cliente.")}
                    </span>
                  </span>
                </label>
                {/* A mensagem que acompanha o link do Meet (#5062). Fica fora
                    da grade de identidade de propósito: é texto ao CLIENTE,
                    como os cartões de lembrete logo abaixo. */}
                <div
                  data-testid={`form-meet-${tipo.id}`}
                  className="flex flex-col gap-3 border-t border-border pt-3"
                >
                  <span className="text-xs font-medium text-text">
                    {t("Mensagem do link do Google Meet")}
                  </span>
                  <label className="flex flex-col gap-1 text-xs text-text-muted">
                    {t("Quando o compromisso é marcado")}
                    <textarea
                      name="meeting_delivery_body"
                      rows={2}
                      defaultValue={tipo.meeting_delivery_body ?? ""}
                      placeholder={t("Vazio = a mensagem padrão")}
                      data-testid={`editar-meet-entrega-${tipo.id}`}
                      className="rounded-md border border-border bg-surface-elevated p-2 text-sm text-text"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-text-muted">
                    {t("Quando o horário muda")}
                    <textarea
                      name="meeting_rescheduled_body"
                      rows={2}
                      defaultValue={tipo.meeting_rescheduled_body ?? ""}
                      placeholder={t("Vazio = a mensagem padrão")}
                      data-testid={`editar-meet-remarcacao-${tipo.id}`}
                      className="rounded-md border border-border bg-surface-elevated p-2 text-sm text-text"
                    />
                  </label>
                  <span className="text-[11px] text-text-muted">
                    {t(
                      "Vazio usa a mensagem padrão. Variáveis: {{data}}, {{hora}}, {{dia_da_semana}}, {{quando}}, {{link}}, {{fuso}}.",
                    )}
                  </span>
                </div>
                <LembreteDoCompromisso
                  tipo={tipo}
                  canais={canais}
                  erroCanais={erroCanais}
                  modelos={modelos}
                  erroModelos={erroModelos}
                  emailDisponivel={emailDisponivel}
                />
                <div className="flex justify-end">
                  <Button
                    type="submit"
                    size="sm"
                    data-testid={`salvar-${tipo.id}`}
                    disabled={salvando}
                  >
                    {salvando ? t("Salvando…") : t("Salvar")}
                  </Button>
                </div>
              </form>
            ) : null}
          </li>
        ))}
      </ul>
      {podeConfigurarGoogle && <details className="rounded-lg border border-border bg-surface p-4"><summary className="cursor-pointer font-semibold">{t("Contas e calendários Google")}</summary><div className="mt-4"><AgendasConectadas /></div></details>}
      {podeConfigurarGoogle && outlook && <details className="rounded-lg border border-border bg-surface p-4"><summary className="cursor-pointer font-semibold">{t("Contas e calendários do Outlook")}</summary><div className="mt-4"><AgendasDoOutlook configurado={outlook.configurado} /></div></details>}
      <details className="rounded-lg border border-border bg-surface p-4"><summary className="cursor-pointer font-semibold">{t("Regras gerais da agenda")}</summary><div className="mt-4 space-y-4">
        <TituloDaAgenda tituloInicial={tituloDaAgenda} podeEditar={podeEditar}/>
      <PrazosDePresenca podeEditar={podeEditar}/>
      <ClientePelaAgenda
        ligadoInicial={clientePelaAgendaLigado}
        podeLigar={podeLigarClientePelaAgenda}
      />
      {/* A opção da issue #978 fica ao lado das outras regras de comportamento
          da agenda: é a mesma pergunta ("como a agenda se comporta nesta
          empresa?"), e separá-la noutra tela esconderia de quem configura que
          ela existe. */}
      <AgendaDosColegas
        ligadoInicial={colegasPodemMexerNaAgendaLigado}
        regraInicial={regraDosColegas}
        setoresDisponiveis={setoresDaOrg}
        podeMudar={podeMudarAgendaDosColegas}
      />
      <MeetComAcessoAberto ligadoInicial={meetAbertoLigado} podeMudar={podeMudarMeetAberto}/>
      <DiasBloqueados podeEditar={podeEditar} usuarioAtualId={usuarioAtualId} pessoas={pessoas} />
      </div></details>
    </div>
  );
}
