import { guardServiceEffect } from "@/lib/atendimento/fronteira-server";
import { currentExecutionBoundary } from "@/lib/atendimento/fronteira-server";
import { atualizarFontesDoServico } from "@/lib/agenda/servicos/consulta";
import { execucaoDoServico, FALHA_AO_GRAVAR, falhaDoBanco, reciboDoServico, rpcDoServico } from "@/lib/agenda/servicos/escrita";
import { createAdminClient } from "@/lib/supabase/admin";
import { randomUUID } from "node:crypto";
import type { Json } from "@/lib/database.types";
import { AUTORIDADE_LOCAL, RECUSA_DE_AUTORIDADE_EXTERNA, RECUSA_DE_TIPO_EXTERNO } from "@/lib/agenda/autoridade";
import { agendaAuthority, FEEGOW_AGENDA_PATH, FEEGOW_CONTEXT_REQUIRED, changeAmigoAppointment, createAmigoAppointment, type AmigoBookingContext } from "@/lib/amigo/agenda";
import { moduloLigado } from "@/lib/instalacao/modulos";
/**
 * A REGRA de marcar, remarcar e cancelar — fora da rota, de propósito.
 *
 * ⚠️ UMA FERRAMENTA MCP NÃO CHAMA ROTA NEXT. Não há `request`, não há cookie, e
 * a rota devolve `Response` em vez de dado. Por isso este repo tem o padrão do
 * `_handler` — messages, conversations, contacts, leads e pipelines já o usam: a
 * regra mora aqui, e a ROTA e a TOOL chamam a mesma função. A agenda era a
 * exceção, com a regra inline na rota, e por isso as três ferramentas de escrita
 * do agente não tinham o que embrulhar.
 *
 * ⚠️ A ORGANIZAÇÃO ENTRA POR PARÂMETRO (`ctx.organization_id`), nunca resolvida
 * aqui. Quem chama é que sabe de onde ela vem: a rota tira do cookie validado, a
 * tool tira do contexto do agente. Se este arquivo lesse cookie, deixaria de
 * servir à tool — que é o motivo de ele existir.
 *
 * ⚠️ E O `organization_id` VAI EM TODA QUERY. Pelo MCP o client é service-role e
 * a RLS não vale: sem o filtro explícito, a leitura entregaria ao modelo
 * compromisso de outra organização — e ler não devolve erro, então nada
 * quebraria; o agente só passaria a "saber" coisas que não são da casa dele.
 *
 * A recusa sai como `ApiError`: a rota a traduz em `fail()`, a tool a traduz
 * para o modelo, e nenhum dos dois reimplementa a decisão.
 */
import {
  payloadDoAviso,
  type RecorteDoCompromisso,
  type TipoDoAtendimento,
} from "@/lib/agenda/aviso-do-compromisso";
import { coletaOQueOcupa, horariosLivresDaOrg } from "@/lib/agenda/consulta";
import { normalizarConvidadosDaEquipe, separarConvidadosDaEquipe } from "@/lib/agenda/convidados-da-equipe";
import {
  DURACAO_MAXIMA_MIN,
  DURACAO_MINIMA_MIN,
  duracaoEscolhidaValida,
} from "@/lib/agenda/duracao-escolhida";
import { aposVagaLiberada, fecharEncaixeConfirmado } from "@/lib/agenda/encaixe-supabase";
import {
  liberaAgendaDosColegas,
  regraDosColegasNaAgenda,
  regraTrazSetoresAgregados,
  setoresDoAtorNaRegra,
} from "@/lib/agenda/colegas-na-agenda";
import { colide } from "@/lib/agenda/horarios-livres";
import {
  atividadeDaTransicao,
  autorParaTimeline,
  gatilhoDaTransicao,
  type SituacaoAnterior,
  type Transicao,
} from "@/lib/agenda/laco";
import {
  podeRegistrarComparecimento,
  RECUSA_DO_COMPARECIMENTO,
  tokenTemEscopoDoComparecimento,
} from "@/lib/agenda/comparecimento";
import {
  ERRO_RESPONSAVEIS,
  responsible_user_idsSchema,
  traduzErroResponsaveis,
} from "@/lib/agenda/responsaveis";
import {
  ALVO_DE_VINCULO_DO_AGENDAMENTO,
  ENTIDADE_DO_AGENDAMENTO,
  NOME_GENERICO_DO_TIPO,
  VINCULO_DE_AGENDAMENTO,
} from "@/lib/agenda/tipos";
import { ApiError, FalhaExplicada } from "@/lib/api/types";
import { efeitoComRecibo } from "@/lib/agenda/efeito-com-recibo";
import { comIdempotencia, hashDoCorpo, type ReservaDaChave } from "@/lib/api/idempotency";
import type { Actor, HandlerCtx } from "@/lib/api/handlers/types";
import { audit } from "@/lib/audit";
import { roleAtLeast } from "@/lib/auth/types";
import { contatoEhPessoal } from "@/lib/inbox/contato-e-pessoal";
import { resolveActiveLeadForContact, type LeadCandidate } from "@/lib/leads/active-lead";
import { emitLeadActivity } from "@/lib/leads/activity-emitter";
import { registraFalhaDeAtividade } from "@/lib/leads/activity-write-failure";
import { moverLeadParaEtapaDeAgendamento } from "@/lib/leads/appointment-stage-move";
import { logger } from "@/lib/logger";
import type { SupabaseClient } from "@supabase/supabase-js";

type SB = SupabaseClient;

/**
 * OS CONVIDADOS DA EQUIPE, CONFERIDOS ANTES DE GRAVAR (#4006).
 *
 * A coluna é `uuid[]` e array não aceita FK: sem esta função, um id de outra
 * organização (ou de quem saiu da empresa mês passado) gravaria sem erro e o
 * worker de publicação o resolveria em silêncio — nenhum convite, nenhuma
 * mensagem, o compromisso salvo e a pessoa sem ver nada. É exatamente o defeito
 * que a issue descreve.
 *
 * Devolve os ids já normalizados (sem repetidos, com teto) e RECUSA o resto com
 * 422 nomeando quem ficou de fora: a tela precisa poder dizer o que aconteceu, e
 * "400 sem explicação" faria a pessoa tentar de novo com a mesma lista.
 *
 * `revoked_at is null` é a mesma régua de `usePessoasDaAgenda` — quem saiu da
 * equipe não aparece no seletor e não vira convidado por um id antigo que
 * estivesse salvo na tela de alguém.
 */
async function convidadosDaEquipeConferidos(
  supabase: SB,
  ctx: { organization_id: string; requestId: string },
  ids: readonly string[] | null | undefined,
): Promise<string[]> {
  const pedidos = normalizarConvidadosDaEquipe(ids);
  if (!pedidos.length) return [];
  const { data, error } = await supabase
    .from("user_organizations")
    .select("user_id")
    .eq("organization_id", ctx.organization_id)
    .in("user_id", pedidos)
    .is("revoked_at", null);
  if (error) throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
  const { aceitos, recusados } = separarConvidadosDaEquipe(
    pedidos,
    new Set(((data ?? []) as Array<{ user_id: string }>).map((m) => String(m.user_id).toLowerCase())),
  );
  if (recusados.length) {
    throw new ApiError(
      422,
      "convidado_fora_da_organizacao",
      undefined,
      ctx.requestId,
      `Estas pessoas não fazem parte da equipe desta organização: ${recusados.join(", ")}. Tire-as da lista de convidados para salvar o compromisso.`,
    );
  }
  return aceitos;
}

/**
 * RESPONSÁVEIS ADICIONAIS — conferidos antes de gravar. São membros ATIVOS da
 * organização, livres no horário (o banco revalida), e nenhum pode ser o
 * responsável principal. Retorna os ids normalizados (sem repetidos).
 *
 * O adicional ocupa a agenda de quem é incluído, então segue a MESMA opção
 * "Atendentes podem mexer na agenda dos colegas" do principal (#5280): com ela
 * desligada, o Atendente só inclui a si mesmo. A lista conta inteira, como no
 * banco (`fn_appointment_change_core`, `fn_appointment_insert_with_responsibles`,
 * `fn_calendar_service_book`), que recusa com o mesmo `appointment_do_colega`.
 */
async function responsaveisConferidos(
  supabase: SB,
  ctx: HandlerCtx,
  ids: readonly string[] | null | undefined,
  ownerUserId: string | null | undefined,
): Promise<string[]> {
  const pedidos = responsible_user_idsSchema.parse(ids ?? []);
  if (!pedidos.length) return [];
  if (ownerUserId && pedidos.some((i) => i.toLowerCase() === String(ownerUserId).toLowerCase())) {
    throw new ApiError(
      422,
      ERRO_RESPONSAVEIS.appointment_responsibles_invalid.code,
      undefined,
      ctx.requestId,
      ERRO_RESPONSAVEIS.appointment_responsibles_invalid.message +
        " O responsável principal não entra na lista de adicionais.",
    );
  }
  const { data, error } = await supabase
    .from("user_organizations")
    .select("user_id")
    .eq("organization_id", ctx.organization_id)
    .in("user_id", pedidos)
    .is("revoked_at", null);
  if (error) throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
  const aceites = new Set(((data ?? []) as Array<{ user_id: string }>).map((m) => String(m.user_id).toLowerCase()));
  const faltam = pedidos.filter((i) => !aceites.has(i.toLowerCase()));
  if (faltam.length) {
    throw new ApiError(
      422,
      ERRO_RESPONSAVEIS.appointment_responsibles_invalid.code,
      undefined,
      ctx.requestId,
      ERRO_RESPONSAVEIS.appointment_responsibles_invalid.message +
        ` Estes não são membros ativos desta organização: ${faltam.join(", ")}.`,
    );
  }
  const incluiColega = pedidos.some((i) => ctx.actor.type !== "user" || i.toLowerCase() !== ctx.actor.id.toLowerCase());
  if (incluiColega && aOpcaoPodeRecortar(ctx.actor, false) && !(await colegasPodemMexerNaAgenda(supabase, ctx))) {
    throw new ApiError(403, "appointment_do_colega", undefined, ctx.requestId, RECUSA_DO_COLEGA_ADICIONAL);
  }
  return pedidos;
}


/** A recusa da coleta vira código de wire — um mapa, não `if` espalhado. */
const CODIGO_DA_RECUSA = {
  tipo_desconhecido: { status: 404, code: "not_found" },
  tipo_desativado: { status: 422, code: "agenda_tipo_desativado" },
  tipo_de_sistema_externo: { status: 422, code: "agenda_tipo_de_sistema_externo" },
  amigo_context_required: { status: 422, code: "agenda_amigo_context_required" },
  feegow_context_required: { status: 422, code: "agenda_feegow_context_required" },
  sem_responsavel: { status: 422, code: "agenda_sem_responsavel" },
  jornada_mal_configurada: { status: 422, code: "agenda_disponibilidade_invalida" },
  erro_interno: { status: 500, code: "internal_error" },
} as const;

export interface MarcarInput {
  /** Só com o módulo `amigo` ligado e a agenda da organização no Amigo. */
  amigo?: AmigoBookingContext;
  event_type_id: string;
  starts_at: string;
  owner_user_id?: string;
  contact_id?: string;
  conversation_id?: string;
  title?: string;
  notes?: string;
  /**
   * Observação do compromisso — o campo `description` do calendário externo.
   *
   * Distinto de `notes`: `notes` é anotação INTERNA (numa clínica, queixa) e
   * não entra na revisão publicável (`fn_google_projection_stamp`). Sem este
   * campo a observação gravava em `notes` e o calendário nascia mudo.
   */
  description?: string;
  /**
   * Endereço/local DESTE compromisso. Ausente herda o do tipo; `""` grava
   * vazio — quem apagou o que o tipo sugeria quis apagar, não herdar de novo.
   */
  location_details?: string;
  /**
   * Convidado externo, digitado na tela. `""` limpa; ausente não mexe.
   *
   * NÃO é o e-mail da ficha do contato. O contato (quem é atendido) entra no
   * convite do Google pelo e-mail da ficha, quando existe. Este campo é a outra
   * pessoa — acompanhante, responsável. Quem transforma os dois em `attendees`
   * é o worker de push.
   */
  guest_email?: string;
  /**
   * Convidados da EQUIPE (#4006) — ids de membros ATIVOS desta organização.
   *
   * Vai além do responsável (`owner_user_id`, dono do evento no Google) e do
   * e-mail digitado: quem entra aqui passa a ver o compromisso na PRÓPRIA agenda,
   * no Google e no CRM. O convidado NÃO vira responsável — carteira, distribuição
   * e métricas continuam no dono (ver `calendar_appointments.team_guest_user_ids`).
   *
   * `[]` limpa a lista (desconvida a equipe); ausente não mexe. Id que não é
   * membro ativo desta organização é RECUSA com 422, não descarte silencioso:
   * a tela diria "salvo" e o convite nunca existiria.
   */
  team_guest_user_ids?: string[];
  participant_name?: string;
  participants?: string[];
  /**
   * A duração deste atendimento, em minutos — ausente, a do tipo (issue #3709).
   *
   * ⚠️ ELA É O COMPRIMENTO DO COMPROMISSO (`ends_at`), não uma coluna: em
   * `calendar_appointments` a duração É o intervalo. Um valor fora de 5…1440 é
   * recusado aqui com 422, e não silenciosamente trocado pelo do tipo — quem
   * pediu 3 minutos precisa saber que não marcou 30.
   *
   * É o que muda o TAMANHO DO BLOCO e, com ele, tudo o que depende dele: a
   * checagem de horário livre passa a exigir este tanto de tempo vago
   * (`exigeHorarioLivre`), o Google publica o evento com este fim, e o lembrete
   * continua sendo o do tipo.
   */
  duration_minutes?: number;
  /**
   * O lugar reservado e quantas pessoas vêm (issue #4029). O serviço com
   * lugares recusa sem `space_id` (`space_required`) em vez de escolher a mesa
   * pelo cliente; o serviço sem lugar recusa um `space_id` (`space_not_eligible`).
   * `party_size` conta em PESSOAS também na capacidade do serviço, com ou sem
   * lugar: ausente, a reserva vale uma pessoa, como antes.
   */
  space_id?: string;
  party_size?: number;
  expected_service_revision?: number;
  /**
   * Responsáveis adicionais que CONDUZEM junto com o principal (owner_user_id)
   * e ocupam a agenda: até 9 (teto de 10 conduzindo, contando o principal).
   * São membros ativos da organização, livres no horário; o agente não os
   * escolhe. Ausente não mexe; `[]` limpa a lista. O principal nunca entra aqui.
   */
  responsible_user_ids?: string[];
}

export interface AlterarInput {
  id: string;
  revision?: number;
  outcome_message_id?: string;
  confirmation_next_at?: string;
  starts_at?: string;
  status?: "confirmed" | "completed" | "no_show";
  notes?: string;
  /** Igual ao de `MarcarInput`: `""` desconvida, ausente não mexe. */
  guest_email?: string;
  /** Igual ao de `MarcarInput`: `[]` desconvidava a equipe, ausente não mexe. */
  team_guest_user_ids?: string[];
  /**
   * O texto do bloco na grade (#3776). Ausente não mexe; vazio é RECUSA — a
   * régua da edição, e o porquê, estão em `tituloDoCompromisso` na rota.
   */
  title?: string;
  /**
   * A duração NOVA deste compromisso, em minutos — a SEGUNDA porta do mesmo
   * campo da #3709 (#4450).
   *
   * ⚠️ A DURAÇÃO É O COMPRIMENTO DO BLOCO (`ends_at`), não uma coluna: mudá-la
   * é reescrever o fim a partir do início que o compromisso já tem. Ausente NÃO
   * MEXE — é o que mantém byte a byte o PATCH do cliente antigo, que não conhece
   * o campo, e o de quem só está remarcando: o comprimento que o bloco já tem
   * viaja com ele.
   *
   * A faixa é a MESMA da criação (`lib/agenda/duracao-escolhida.ts`), e num
   * serviço a recusa é a mesma (`agenda_duracao_do_servico`): ali o comprimento
   * é o da agenda publicada, com capacidade e ocorrência.
   */
  duration_minutes?: number;
  /**
   * Responsáveis adicionais que CONDUZEM junto com o principal (owner_user_id)
   * e ocupam a agenda: até 9 (teto de 10 conduzindo, contando o principal).
   * Ausente não mexe; `[]` limpa a lista. O principal nunca entra aqui.
   */
  responsible_user_ids?: string[];
}

export interface CancelarInput {
  id: string;
  revision?: number;
  reason: string;
}

/**
 * A AGENDA DO COLEGA SÓ É DO COLEGA QUANDO A ORGANIZAÇÃO DESLIGA A OPÇÃO.
 *
 * ─── O que era, e por que virou opção ─────────────────────────────────────
 *
 * Qualquer Atendente cancelava e remarcava o compromisso de qualquer colega: a
 * rota nunca perguntou de quem era o compromisso. É o pedido original da issue
 * #978 ("minha agenda seja só minha"), e a decisão do mantenedor no fio
 * (16/09) NÃO foi uma guarda fixa — é uma OPÇÃO POR ORGANIZAÇÃO, LIGADA POR
 * PADRÃO, com rótulo em Configurações › Tipos de agendamento.
 *
 *   LIGADA    (o padrão, e o que já existia): este bloco não faz nada.
 *   DESLIGADA: o Atendente só mexe no compromisso de que é DONO. Gerente e
 *              Administrador seguem mexendo em tudo.
 *   POR SETOR (#5304): quem está num dos setores escolhidos (Equipe →
 *              Atendimento) mexe na agenda de todos; quem está fora fica
 *              exatamente como em DESLIGADA. A comparação usa TODOS os setores
 *              da pessoa (`auth.uid()` → `attendant_sector_members`), e a rota
 *              agrega os mesmos vínculos quando a resposta do banco só traz um
 *              deles (#6434).
 *
 * ─── A MESMA REGRA ESTÁ NO BANCO, E DE PROPÓSITO ──────────────────────────
 *
 * `fn_appointment_change_core` recusa com `appointment_do_colega` (42501) a
 * mudança de compromisso alheio (migration 0343). Aqui a recusa vem ANTES, com
 * a frase em português e o código de wire próprio, porque a rota é o que uma
 * pessoa vê — e porque o handler também atende MCP e webhook. Duas cópias da
 * mesma regra só valem se a régua for UMA: quem lê a opção é
 * `fn_colegas_podem_mexer_na_agenda`, a mesma função que o núcleo consulta.
 *
 * ─── PARA QUEM VALE, E ISSO É DECLARADO ───────────────────────────────────
 *
 *   * `"user"` — sessão de gente — com papel abaixo de `manager`: recortado por
 *     dono quando a opção está desligada. É o caso que a decisão descreve.
 *   * `ai_agent`, `api_token`, `webhook_source`: NÃO são "um atendente" e não
 *     têm agenda própria. O que os governa continua sendo o papel do token, que
 *     a rota já cobra em `requireRole`, e as permissões de cada ferramenta.
 *     Esta opção não acrescenta recorte por dono para eles — mudar isso seria
 *     inventar escopo que o mantenedor não decidiu.
 *   * Compromisso SEM dono (`owner_user_id` nulo): com a opção desligada o
 *     Atendente não mexe, porque não é a agenda dele. É o lado conservador da
 *     mesma frase, e é o que o banco também faz (`is distinct from auth.uid()`).
 *
 * ─── O QUE ESTA OPÇÃO NÃO MUDA ────────────────────────────────────────────
 *
 * A LEITURA. Quem é Atendente continua recebendo a grade da organização inteira
 * — `useAgendamentos()` não manda `owner_user_id` e o recorte da grade só tem
 * `{de, ate}` (`hooks/agenda/useAgendamentos.ts` e `lib/agenda/consulta.ts`).
 * Isso é decisão do mantenedor, em aberto, e está declarado no PR da issue —
 * não é efeito colateral desta migration.
 */
async function colegasPodemMexerNaAgenda(supabase: SB, ctx: HandlerCtx): Promise<boolean> {
  // A REGRA INTEIRA, e não só o booleano: desde a #5304 a opção tem uma terceira
  // posição (setores), e a resposta vale por CHAMADOR — o setor de quem pede é
  // resolvido no banco por `auth.uid()`. Deixar a comparação de setor só na
  // tela faria a rota aceitar quem o banco recusa; ler o booleano pré-mastigado
  // esconderia o modo escolhido de quem precisa explicá-lo.
  const { data, error } = await supabase.rpc("fn_regra_dos_colegas_na_agenda", {
    p_org: ctx.organization_id,
  });
  if (error) throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
  // Corpo ausente ou estranho é LIGADO — o padrão, a mesma régua do banco e de
  // `colegasPodemMexerNaAgendaLigado` (lib/schemas/settings.ts).
  const regra = regraDosColegasNaAgenda(data);
  if (regra.modo !== "setores") return liberaAgendaDosColegas(regra, null);
  // O banco novo devolve `setores_do_ator` (array). Enquanto a resposta traz só
  // o escalar `setor` — que é UMA linha qualquer da tabela —, a rota lê o
  // conjunto pela tabela de vínculos: a permissão não pode mudar com a ordem
  // das linhas devolvidas (#6434).
  const setores = regraTrazSetoresAgregados(data)
    ? setoresDoAtorNaRegra(data)
    : await setoresDoAtorNaOrganizacao(supabase, ctx);
  return liberaAgendaDosColegas(regra, setores);
}

/**
 * TODOS os setores de quem pede — a leitura que o escalar `setor` não faz.
 *
 * Desde a migration 9062 a PK de `attendant_sector_members` é
 * `(organization_id, user_id, sector_id)`: a pessoa pode estar em N setores, e
 * decidir pela primeira linha que o banco devolver (#6434) faz a permissão
 * oscilar com a ordem do plano. Aqui a lista é o CONJUNTO inteiro, sem depender
 * de ordem nenhuma; a decisão de interseção fica na régua pura.
 */
async function setoresDoAtorNaOrganizacao(
  supabase: SB,
  ctx: HandlerCtx,
): Promise<string[]> {
  if (ctx.actor.type !== "user") return [];
  const { data, error } = await supabase
    .from("attendant_sector_members")
    .select("sector_id")
    .eq("organization_id", ctx.organization_id)
    .eq("user_id", ctx.actor.id);
  if (error) throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
  const ids = ((data ?? []) as Array<{ sector_id?: unknown }>)
    .map((linha) => (typeof linha.sector_id === "string" ? linha.sector_id.trim() : ""))
    .filter((sectorId) => sectorId.length > 0);
  return [...new Set(ids)].sort();
}

/** A recusa de mexer na agenda alheia com a opção desligada — uma frase só. */
const RECUSA_DO_COLEGA =
  "Esta empresa está com “Atendentes podem mexer na agenda dos colegas” desligado: " +
  "você mexe só nos compromissos de que é responsável. Peça a um gerente ou administrador.";

/** A mesma recusa, dita para quem tentou incluir um colega como responsável adicional. */
const RECUSA_DO_COLEGA_ADICIONAL =
  "Esta empresa está com “Atendentes podem mexer na agenda dos colegas” desligado: " +
  "você só inclui a si mesmo como responsável adicional. Peça a um gerente ou administrador.";

/**
 * A PERGUNTA QUE VEM ANTES DA LEITURA — e ela é o que evita ler a opção à toa.
 *
 * As duas peças juntas são a régua, exportadas porque o teste as fixa
 * (`tests/unit/agenda-dos-colegas-e-opcao-da-org.test.ts` prova a matriz
 * inteira: as duas posições da opção, os quatro papéis humanos e o compromisso
 * sem dono) e porque as duas chamadas do handler — a mudança e a criação —
 * precisam responder IGUAL. Duas cópias da mesma pergunta divergem no primeiro
 * ajuste.
 *
 * Duas das respostas são conhecidas sem banco nenhum: IA, token de servidor e
 * webhook não são "um atendente" (o que os governa é o papel do token, cobrado
 * na rota), e Gerente ou Administrador mexe em tudo. Só o Atendente de gente,
 * mexendo no compromisso de OUTRA pessoa, depende do que está gravado na
 * organização.
 *
 * Ler a opção quando a resposta já é conhecida custaria uma ida ao banco em TODO
 * cancelamento, remarcação e marcação — inclusive nas da própria agenda — e
 * faria a rota depender de uma função que pode não existir numa instalação
 * antiga para deixar alguém escrever na agenda DELE. A régua continua UMA:
 * `recusaMudancaNaAgendaAlheia` é esta função E a opção.
 */
export function aOpcaoPodeRecortar(actor: Actor, ehDono: boolean): boolean {
  // IA e integração não são "um atendente" e não têm agenda própria: o que as
  // governa é o papel do token, cobrado na rota.
  if (actor.type !== "user") return false;
  // Gerente e Administrador seguem mexendo em tudo — a decisão diz os dois.
  if (roleAtLeast(actor.role, "manager")) return false;
  // O dono mexe no que é dele em QUALQUER posição da opção. Compromisso SEM dono
  // (`ehDono` falso para todo mundo) fica com Gerente e Administrador, acima.
  return !ehDono;
}

export function recusaMudancaNaAgendaAlheia(
  actor: Actor,
  opcaoLigada: boolean,
  ehDono: boolean,
): boolean {
  // LIGADA é o padrão e o comportamento de sempre: nada muda. É a última
  // pergunta, e é por isso que a leitura da opção só acontece quando
  // `aOpcaoPodeRecortar` já disse que ela pode mudar alguma coisa.
  return aOpcaoPodeRecortar(actor, ehDono) && !opcaoLigada;
}

/**
 * A opção está desligada e o compromisso NÃO é de quem está pedindo?
 *
 * Chamada por `alterarAgendamentoHandler` e `cancelarAgendamentoHandler` logo
 * depois de `exigeAgendamento` — antes de qualquer escrita, e é o mesmo ponto
 * em que o banco recusa (`appointment_do_colega`, migration 0343).
 */
async function exigeDonoDoCompromisso(
  supabase: SB,
  ctx: HandlerCtx,
  atual: Record<string, unknown>,
): Promise<void> {
  // Serviço coletivo sem profissional é uma agenda da equipe, não a agenda privada de um colega.
  if (atual.service_occurrence_id && atual.owner_user_id === null) return;
  const ehDono = ctx.actor.type === "user" && atual.owner_user_id === ctx.actor.id;
  if (!aOpcaoPodeRecortar(ctx.actor, ehDono)) return;
  const ligada = await colegasPodemMexerNaAgenda(supabase, ctx);
  if (!recusaMudancaNaAgendaAlheia(ctx.actor, ligada, ehDono)) return;
  throw new ApiError(403, "appointment_do_colega", undefined, ctx.requestId, RECUSA_DO_COLEGA);
}

export const ENDPOINT_IDEMPOTENCIA_AGENDA = "/api/v1/agenda/agendamentos";
/** Outro endpoint que o da criação: a mesma chave numa marcação e numa alteração não se confundem. */
export const ENDPOINT_IDEMPOTENCIA_ALTERACAO = "/api/v1/agenda/agendamentos/:id";

/**
 * Cria o recibo no handler compartilhado, onde REST e MCP chegam ao mesmo
 * efeito persistente. Requests externos fornecem a chave pelo header; o
 * runtime interno deriva uma chave estável do job e do input validado. Claim
 * muda a cada reclaim e boundary delimita autorização, por isso nenhum dos dois
 * identifica a operação.
 */
export async function marcarAgendamentoHandler(
  supabase: SB,
  ctx: HandlerCtx,
  input: MarcarInput,
): Promise<Record<string, unknown>> {
  // Módulo `amigo` ligado e conexão ativa: a agenda da organização é o Amigo, e
  // marcar é marcar lá (etapa 2 do #4227). `agendaAuthority` devolve `local`
  // com o módulo desligado, e então nada abaixo muda.
  const autoridade = await agendaAuthority(supabase, ctx.organization_id);
  if (autoridade.provider === "feegow") {
    throw new ApiError(
      422,
      "agenda_feegow_context_required",
      { provider: "feegow", path: FEEGOW_AGENDA_PATH },
      ctx.requestId,
      FEEGOW_CONTEXT_REQUIRED,
    );
  }
  if (autoridade.provider === "amigo" && autoridade.connection) {
    await guardServiceEffect();
    return createAmigoAppointment(supabase, ctx, input, autoridade.connection);
  }
  // Seleção do Amigo numa agenda local seria ignorada em silêncio, e quem pediu
  // acharia que marcou lá.
  if (input.amigo) {
    throw new ApiError(422, "agenda_amigo_context_required", undefined, ctx.requestId, "A agenda desta organização não está no Amigo. Marque pela agenda local, sem a seleção do Amigo.");
  }
  const chave =
    ctx.idempotencyKey ??
    (ctx.sourceJobId ? `agent-job:${ctx.sourceJobId}:${hashDoCorpo(input)}` : null);
  if (chave === null || ctx.reserva) return executarCriacaoDeAgendamento(supabase, ctx, input);
  return marcarComChave(supabase, ctx, {
    chave,
    pedido: input,
    executar: (reserva) => executarCriacaoDeAgendamento(supabase, { ...ctx, reserva }, input),
  });
}

/** Recibo com status de recusa é recusa: devolver o corpo dele seria dizer que marcou ou remarcou. */
function recusarDeNovo(ctx: HandlerCtx, status: number, guardada: unknown): never {
  const { codigo, mensagem, resposta } = (guardada ?? {}) as { codigo?: string; mensagem?: string; resposta?: unknown };
  throw new ApiError(status, codigo ?? "conflict", resposta === undefined ? undefined : { resposta }, ctx.requestId, mensagem);
}

/** Falam de OUTRO pedido, de um resultado que outro sistema não confirmou ou de agenda que não pôde ser lida: não encerram a chave. */
const NAO_ENCERRAM = new Set(["agenda_amigo_unconfirmed", "idempotency_conflict", "idempotency_in_progress", "erro_interno"]);

/** A recusa que prova que nada foi gravado, na forma em que a chave a guarda. Falha 5xx não prova: `null`. */
function recusaDaAgenda(erro: unknown) {
  if (!(erro instanceof ApiError) || erro.status >= 500 || NAO_ENCERRAM.has(erro.code)) return null;
  const { resposta } = erro.details ?? {};
  return { status: erro.status, resposta: { codigo: erro.code, mensagem: erro.message, ...(resposta === undefined ? {} : { resposta }) } };
}

/**
 * A chave ANTES de qualquer pré-condição, com o hash do pedido COMO CHEGOU.
 *
 * Quem escolhe algo no lugar de quem pediu (a primeira sala livre, a vaga daquele
 * horário) faz a escolha dentro de `executar`. Fora dela, a repetição de uma
 * marcação que gravou acha o horário ocupado por ela mesma, ou escolhe outra sala
 * e vira conflito, e nos dois casos quem chamou ouve que nada foi marcado.
 */
export async function marcarComChave(
  supabase: SB,
  ctx: HandlerCtx,
  entrada: {
    chave: string;
    pedido: unknown;
    executar: (reserva: ReservaDaChave) => Promise<Record<string, unknown>>;
    corpoDaVersaoAnterior?: (resposta: Record<string, unknown>) => Promise<unknown>;
  },
): Promise<Record<string, unknown>> {
  const desfecho = await comIdempotencia({
    organizationId: ctx.organization_id,
    endpoint: ENDPOINT_IDEMPOTENCIA_AGENDA,
    chave: entrada.chave,
    corpo: entrada.pedido,
    exigeReserva: true,
    executar: async (reserva) => ({ resposta: await entrada.executar(reserva), status: 201 }),
    ...(entrada.corpoDaVersaoAnterior ? { corpoDaVersaoAnterior: entrada.corpoDaVersaoAnterior } : {}),
    ...(ctx.recusaEncerraAChave ? { recusaQueEncerra: recusaDaAgenda } : {}),
  });

  if (desfecho.tipo === "replay" && desfecho.status >= 400) recusarDeNovo(ctx, desfecho.status, desfecho.resposta);
  if (desfecho.tipo === "conflito") {
    throw new ApiError(
      409,
      "idempotency_conflict",
      undefined,
      ctx.requestId,
      "Esta chave de idempotência já foi usada com outro conteúdo.",
    );
  }
  if (desfecho.tipo === "em_curso") {
    throw new ApiError(
      409,
      "idempotency_in_progress",
      undefined,
      ctx.requestId,
      "A mesma requisição ainda está em curso. Tente de novo em instantes.",
    );
  }
  if (desfecho.tipo === "replay" && desfecho.resposta.service_occurrence_id) {
    const receipts = Array.isArray(desfecho.resposta.appointments) ? desfecho.resposta.appointments as Record<string, unknown>[] : [desfecho.resposta];
    const ids = receipts.map((r) => String(r.id));
    const { data: rows, error } = await supabase.from("calendar_appointments").select("*")
      .eq("organization_id", ctx.organization_id).in("id", ids);
    if (error || !rows || rows.length !== receipts.length) throw new ApiError(409, "conflict", undefined, ctx.requestId, "O recibo mudou. Consulte as reservas atuais antes de continuar.");
    // O banco devolve em qualquer ordem, e o primeiro do grupo é o principal da resposta.
    rows.sort((a, b) => ids.indexOf(String(a.id)) - ids.indexOf(String(b.id)));
    const current = rows.map((row) => reciboDoServico({ ...row, deduplicated: true }));
    const { agenda_externa_nunca_lida: naHora } = desfecho.resposta;
    return { ...current[0], ...(Array.isArray(desfecho.resposta.appointments) ? { appointments: current } : {}),
      ...(typeof naHora === "boolean" ? { agenda_externa_nunca_lida: naHora } : {}) };
  }
  return desfecho.resposta;
}

async function executarCriacaoDeAgendamento(
  supabase: SB,
  ctx: HandlerCtx,
  input: MarcarInput,
): Promise<Record<string, unknown>> {
  const inicio = new Date(input.starts_at);

  // A DURAÇÃO ESCOLHIDA NA MARCAÇÃO (issue #3709). Fora da faixa dos moldes é
  // recusa NOMEADA, não troca silenciosa pelo padrão: quem digitou 3 ou 5000
  // minutos precisa saber que não marcou o que pediu. A faixa é a mesma dos
  // `check` de `calendar_event_types` e de `calendar_service_schedule`
  // (`lib/agenda/duracao-escolhida.ts`).
  if (input.duration_minutes !== undefined && !duracaoEscolhidaValida(input.duration_minutes)) {
    throw new ApiError(
      422,
      "agenda_duracao_invalida",
      undefined,
      ctx.requestId,
      `A duração precisa ser um número inteiro de minutos entre ${DURACAO_MINIMA_MIN} e ${DURACAO_MAXIMA_MIN}.`,
    );
  }

  const { data: tipo, error: erroTipo } = await supabase
    .from("calendar_event_types")
    .select(
      "id, name, is_active, duration_minutes, default_owner_user_id, requires_confirmation, location_kind, location_details, service_enabled, external_provider",
    )
    .eq("organization_id", ctx.organization_id)
    .eq("id", input.event_type_id)
    .maybeSingle();
  if (erroTipo) throw new ApiError(500, "internal_error", undefined, ctx.requestId, erroTipo.message);
  if (!tipo) {
    throw new ApiError(404, "not_found", undefined, ctx.requestId, "Tipo de agendamento não encontrado.");
  }
  if (tipo.external_provider) {
    throw new ApiError(422, "agenda_tipo_de_sistema_externo", undefined, ctx.requestId, RECUSA_DE_TIPO_EXTERNO);
  }
  if (!tipo.is_active) {
    throw new ApiError(422, "agenda_tipo_desativado", undefined, ctx.requestId, `"${tipo.name}" está desativado.`);
  }

  if (tipo.service_enabled) {
    // ⚠️ NUM SERVIÇO A DURAÇÃO NÃO É DA MARCAÇÃO. Ela vem da agenda publicada
    // (`calendar_service_schedule.duration_minutes`, por faixa ou por horário) e
    // é ela que a reserva confere contra a capacidade. Deixar passar em silêncio
    // gravaria um bloco com um comprimento que a vaga anunciada não conhece —
    // recusar com o motivo é a única resposta honesta (issue #3709).
    if (input.duration_minutes !== undefined) {
      throw new ApiError(
        422,
        "agenda_duracao_do_servico",
        undefined,
        ctx.requestId,
        "Neste serviço a duração é definida na agenda do serviço e não pode ser trocada na marcação.",
      );
    }
    // A reserva de serviço não grava `team_guest_user_ids` (`fn_calendar_service_book`
    // lista as colunas uma a uma): sem esta recusa a equipe marcada sumiria com um
    // 201, e um id de fora da organização nem chegaria a ser conferido (#4006).
    if (input.team_guest_user_ids?.length) {
      throw new ApiError(
        422,
        "agenda_equipe_no_servico",
        undefined,
        ctx.requestId,
        "Neste serviço não dá para convidar a equipe na marcação.",
      );
    }
    // Refresh de servidor explícito. A mutação humana abaixo continua pela sessão e pelo escritor nativo.
    await atualizarFontesDoServico(ctx.actor.type === "user" ? createAdminClient() : supabase, ctx.organization_id, tipo.id, input.owner_user_id);
    const booking = tipo.location_kind === "google_meet" ? ctx.meetingBooking : undefined;
    if (booking && (booking.boundary.organization_id !== ctx.organization_id || booking.boundary.contact_id !== input.contact_id || ctx.actor.type !== "ai_agent"))
      throw new ApiError(403, "forbidden", undefined, ctx.requestId, "A conversa deste atendimento mudou.");
    await guardServiceEffect();
    // Equipe adicional conferida com a mesma régua do caminho sem serviço. Ausente = não
    // vai ao banco (na sessão coletiva, herda a equipe de quem abriu); `[]` = equipe vazia
    // explícita. O principal ainda não é conhecido aqui (o banco escolhe o profissional):
    // "não é o principal" é recusado no SQL, depois da ocupação.
    const responsaveisDoServico = input.responsible_user_ids !== undefined
      ? await responsaveisConferidos(supabase, ctx, input.responsible_user_ids, input.owner_user_id ?? null)
      : undefined;
    const serviceInput = { ...input, ...(responsaveisDoServico !== undefined ? { responsible_user_ids: responsaveisDoServico } : { responsible_user_ids: undefined }), expected_revision: input.expected_service_revision,
        operation_key: ctx.idempotencyKey ?? (ctx.sourceJobId ? `agent-job:${ctx.sourceJobId}:${hashDoCorpo(input)}` : randomUUID()),
        conversation_id: currentExecutionBoundary()?.conversation_id ?? input.conversation_id ?? null,
        meeting_delivery: booking ? { state: "waiting_for_link", generation: randomUUID(), service_boundary: booking.boundary,
          source_operation_id: booking.sourceJobId, booking_claim: booking.claim, authorized_by: { kind: ctx.actor.type, id: ctx.actor.id } } : { state: "none" } };
    const raw = ctx.actor.type === "user"
      ? await rpcDoServico(supabase, ctx, "fn_appointment_change", { p_id: null, p_revision: null, p_patch: { create_service_booking: serviceInput } }, false)
      : await rpcDoServico(supabase, ctx, input.participants ? "fn_calendar_service_book_group" : "fn_calendar_service_book", { p_input: serviceInput, p_execution: execucaoDoServico() });
    const rows = (Array.isArray(raw) ? raw : [raw]).map(reciboDoServico);
    for (const row of rows.filter((r) => !r.deduplicated)) {
      const transicao: Transicao = row.status === "pending" ? "pending" : "confirmed";
      await fecharOLaco(supabase, ctx, { appointmentId: String(row.id), contactId: input.contact_id ?? null,
        atividade: atividadeDaTransicao(null, transicao), gatilho: gatilhoDaTransicao(null, transicao), transicao,
        fusoDoCompromisso: String(row.time_zone), nomeDoTipo: tipo.name });
      void audit({ action: "agenda.appointment_created", actorUserId: ctx.actor.type === "user" ? ctx.actor.id : null,
        organizationId: ctx.organization_id, resourceType: "calendar_appointment", resourceId: row.id, requestId: ctx.requestId,
        metadata: { event_type_id: tipo.id, service: true, participant_count: rows.length } });
      // A equipe que o BANCO gravou (fn_calendar_service_book), não a que o pedido trouxe.
      const equipeGravada = row.responsible_user_ids ?? [];
      if (equipeGravada.length) {
        void audit({ action: "agenda.appointment_responsibles_changed", actorUserId: ctx.actor.type === "user" ? ctx.actor.id : null,
          organizationId: ctx.organization_id, resourceType: "calendar_appointment", resourceId: row.id, requestId: ctx.requestId,
          metadata: { responsaveis: equipeGravada.map((user_id) => ({ user_id })) } });
      }
    }
    // A equipe sai pelo campo `responsaveis`, só quando o pedido a mandou.
    const semEquipe = <T extends object>(r: T) => ({ ...r, responsible_user_ids: undefined });
    const primeira = rows[0];
    if (!primeira) throw new ApiError(500, "internal_error", undefined, ctx.requestId, "A reserva não devolveu a consulta.");
    const equipeDaReserva = primeira.responsible_user_ids ?? [];
    return { ...semEquipe(primeira), ...(input.participants ? { appointments: rows.map(semEquipe) } : {}),
      ...(input.responsible_user_ids !== undefined ? { responsaveis: equipeDaReserva.map((user_id) => ({ user_id })) } : {}) };
  }

  const donoId = input.owner_user_id ?? tipo.default_owner_user_id;
  if (!donoId) {
    throw new ApiError(
      422,
      "agenda_sem_responsavel",
      undefined,
      ctx.requestId,
      `"${tipo.name}" não tem responsável definido, e sem responsável não há agenda.`,
    );
  }

  // ─── A CRIAÇÃO: O RESPONSÁVEL RESOLVIDO, E O ACHADO DO MANTENEDOR ─────────
  //
  // A recusa existe só quando as TRÊS coisas valem juntas: (a) quem pede é
  // pessoa e está abaixo de `manager` — a régua é `aOpcaoPodeRecortar` —, (b) o
  // responsável resolvido NÃO é quem pede, e (c) a opção está DESLIGADA.
  //
  // ⚠️ A régua aqui é o `donoId` JÁ RESOLVIDO, e não só o que veio no corpo — é
  // pedido textual do mantenedor no fio da issue #978 (16/09): "escolher o tipo
  // de outra pessoa não pode virar atalho". `donoId` sai de `input.owner_user_id`
  // quando o campo vem e do responsável PADRÃO DO TIPO
  // (`calendar_event_types.default_owner_user_id`) quando não vem; com a opção
  // desligada os DOIS caminhos escrevem na agenda de um colega, então os dois
  // recusam. Sem esta simetria, bastaria escolher o tipo cujo responsável padrão
  // é a outra pessoa para contornar a opção.
  //
  // ⚠️ Só a ROTA cobra isto na criação: o INSERT abaixo é direto na tabela (com
  // service role), então não passa por `fn_appointment_change_core`, que é onde
  // o banco cobra a mesma regra na alteração e no cancelamento.
  const ehDonoDoQueVaiNascer = ctx.actor.type === "user" && donoId === ctx.actor.id;
  if (aOpcaoPodeRecortar(ctx.actor, ehDonoDoQueVaiNascer)) {
    const agendaDosColegasLigada = await colegasPodemMexerNaAgenda(supabase, ctx);
    if (recusaMudancaNaAgendaAlheia(ctx.actor, agendaDosColegasLigada, ehDonoDoQueVaiNascer)) {
      throw new ApiError(403, "appointment_do_colega", undefined, ctx.requestId, RECUSA_DO_COLEGA);
    }
  }

  // O `contact_id` É INPUT EXTERNO E PRECISA SER RESOLVIDO, não repassado.
  //
  // ⚠️ Ele atravessava a borda cru: `lib/mcp/tools/agendamento.ts:259` aceita
  // `z.string().uuid()` livre do modelo, e o INSERT abaixo o gravava sem
  // perguntar de quem é. Este handler roda com service role e filtra
  // `organization_id` em toda query — `contact_id` era o ÚNICO campo de entrada
  // que não era resolvido. Pela rota HTTP bastava um `agent` da org A.
  //
  // Hoje não vaza PII (a tela lê contatos com a sessão do usuário, sob RLS, e
  // volta nulo) e não permite enumerar (o par 201/404 só confirma um uuid que
  // quem chamou já tem). O que preocupa é o DEPOIS: o cabeçalho da migration
  // 0177 diz que `contact_id` é "quem recebe o LEMBRETE". No dia em que o worker
  // de lembrete nascer, esta linha vira a organização A mandando WhatsApp para o
  // cliente da B — e `on delete restrict` faz a linha ficar presa numa org que
  // não a enxerga nem consegue soltá-la.
  //
  // O molde é o de `app/api/v1/messages/_handler.ts:333` — resolver contra a org
  // e recusar com 404, sem dizer se o id existe noutro lugar.
  if (input.contact_id) {
    const { data: contato, error: erroContato } = await supabase
      .from("contacts")
      .select("id")
      .eq("id", input.contact_id)
      .eq("organization_id", ctx.organization_id)
      .maybeSingle();
    if (erroContato) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, erroContato.message);
    }
    if (!contato) {
      throw new ApiError(404, "not_found", undefined, ctx.requestId, "Contato não encontrado.");
    }
  }

  // O FIM nasce da duração ESCOLHIDA quando ela veio, e do molde quando não.
  // Tudo o que depende do tamanho do bloco sai daqui: a checagem de horário
  // livre (que precisa exigir ESTE tanto de tempo vago), o `ends_at` gravado, o
  // evento do Google e a altura do bloco na grade.
  const duracaoMin = input.duration_minutes ?? Number(tipo.duration_minutes);
  const fim = new Date(inicio.getTime() + duracaoMin * 60_000);
  const consulta = await exigeHorarioLivre(supabase, ctx, {
    eventTypeId: tipo.id,
    donoId,
    inicio,
    fim,
    duracaoMin,
  });

  const booking = tipo.location_kind === "google_meet" ? ctx.meetingBooking : undefined;
  if (booking && (booking.boundary.organization_id !== ctx.organization_id || booking.boundary.contact_id !== input.contact_id || ctx.actor.type !== "ai_agent")) {
    throw new ApiError(403,"forbidden",undefined,ctx.requestId,"A conversa deste atendimento mudou.");
  }
  const delivery = booking ? { state:"waiting_for_link",generation:randomUUID(),service_boundary:booking.boundary,source_operation_id:booking.sourceJobId,
    booking_claim:booking.claim,authorized_by:{kind:ctx.actor.type,id:ctx.actor.id} } : {state:"none"};
  // A consulta pode esperar rede. Revalidar o turno depois dela, antes da escrita.
  await guardServiceEffect();
  const convidadosDaEquipe = await convidadosDaEquipeConferidos(
    supabase,
    ctx,
    input.team_guest_user_ids,
  );
  // Responsáveis adicionais são conferidos aqui (membro ativo, sem repetir, sem ser o
  // principal) para devolver erro nomeado. Sem adicionais, a criação é EXATAMENTE a de
  // sempre (INSERT direto). Com adicionais, o RPC grava o compromisso e a equipe numa
  // transação só: a falha de um adicional desfaz o compromisso inteiro.
  const responsaveis = await responsaveisConferidos(supabase, ctx, input.responsible_user_ids, donoId);
  const registro = {
    event_type_id: tipo.id,
    title: input.title ?? tipo.name,
    starts_at: inicio.toISOString(),
    ends_at: fim.toISOString(),
    // O fuso do compromisso é campo de primeira classe: é o da JORNADA, onde
    // o horário foi decidido, e ele viaja até o lembrete (ACHADO 09).
    time_zone: consulta.fusoDaRegra,
    status: tipo.requires_confirmation ? "pending" : "confirmed",
    owner_user_id: donoId,
    contact_id: input.contact_id ?? null,
    conversation_id: booking?.boundary.conversation_id ?? input.conversation_id ?? null,
    meeting_delivery: delivery as unknown as Json,
    location_kind: tipo.location_kind,
    location_details:
      input.location_details !== undefined
        ? input.location_details.trim() || null
        : tipo.location_details,
    description: input.description !== undefined ? input.description.trim() || null : null,
    notes: input.notes ?? null,
    // `|| null` e não `?? null`: a rota deixa passar `""` (o campo limpo na
    // tela), e string vazia gravada seria um convidado sem e-mail — que faz o
    // Google recusar o EVENTO INTEIRO, não só o convidado.
    guest_email: input.guest_email || null,
    // Sempre um array: a coluna é `not null default '{}'`, e mandar `null`
    // seria trocar o default por ausência em toda marcação sem equipe.
    team_guest_user_ids: convidadosDaEquipe,
    created_by_kind: autorParaCriacao(ctx.actor),
    created_by_user_id: ctx.actor.type === "user" ? ctx.actor.id : null,
    source: ctx.actor.type === "user" ? "ui" : "mcp",
  };

  let criado: {
    id: string;
    starts_at: string;
    ends_at: string;
    status: string;
    time_zone: string;
    revision: number;
    meeting_state: string | null;
    meeting_url: string | null;
  };
  if (responsaveis.length === 0 && !ctx.reserva) {
    const { data, error: erroInsert } = await supabase
      .from("calendar_appointments")
      .insert({ organization_id: ctx.organization_id, ...registro })
      .select("id, starts_at, ends_at, status, time_zone, revision, meeting_state, meeting_url")
      .single();
    if (erroInsert) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, erroInsert.message);
    }
    criado = data as typeof criado;
  } else {
    const { data: criadoBruto, error: erroRpc } = responsaveis.length === 0
      ? await efeitoComRecibo(supabase, ctx, "insert", registro, 201)
      : await efeitoComRecibo(
          supabase,
          ctx,
          "fn_appointment_insert_with_responsibles",
          { p_f: { id: randomUUID(), ...registro }, p_responsibles: responsaveis },
          201,
        );
    // Nunca ignorar erro de gravação: a exceção nomeada vira o código da recusa; o resto, 500.
    if (erroRpc) {
      throw (
        traduzErroResponsaveis(erroRpc, ctx.requestId) ??
        new ApiError(500, "internal_error", undefined, ctx.requestId, erroRpc.message)
      );
    }
    const linha = criadoBruto as unknown as typeof criado;
    // A mesma forma de resposta do INSERT: só as colunas que o select devolvia.
    criado = {
      id: linha.id,
      starts_at: linha.starts_at,
      ends_at: linha.ends_at,
      status: linha.status,
      time_zone: linha.time_zone,
      revision: linha.revision,
      meeting_state: linha.meeting_state,
      meeting_url: linha.meeting_url,
    };
  }

  const transicao: Transicao = criado.status === "pending" ? "pending" : "confirmed";
  await fecharOLaco(supabase, ctx, {
    appointmentId: criado.id,
    contactId: input.contact_id ?? null,
    atividade: atividadeDaTransicao(null, transicao),
    gatilho: gatilhoDaTransicao(null, transicao),
    transicao,
    fusoDoCompromisso: criado.time_zone,
    nomeDoTipo: tipo.name,
  });

  void audit({
    action: "agenda.appointment_created",
    actorUserId: ctx.actor.type === "user" ? ctx.actor.id : null,
    organizationId: ctx.organization_id,
    resourceType: "calendar_appointment",
    resourceId: criado.id,
    requestId: ctx.requestId,
    metadata: { event_type_id: tipo.id, owner_user_id: donoId, time_zone: criado.time_zone },
  });

  // A equipe gravada pelo RPC (já conferida acima). Auditada só quando há adicionais.
  if (responsaveis.length > 0) {
    void audit({
      action: "agenda.appointment_responsibles_changed",
      actorUserId: ctx.actor.type === "user" ? ctx.actor.id : null,
      organizationId: ctx.organization_id,
      resourceType: "calendar_appointment",
      resourceId: criado.id,
      requestId: ctx.requestId,
      metadata: { responsaveis: responsaveis.map((u) => ({ user_id: u })) },
    });
  }

  return {
    ...(criado as Record<string, unknown>),
    ...(input.responsible_user_ids !== undefined
      ? { responsaveis: responsaveis.map((user_id) => ({ user_id })) }
      : {}),
  };
}

/**
 * ⚠️ REMARCAR NÃO É CANCELAR MAIS CRIAR — é a MESMA linha mudando de horário.
 *
 * 1. A TIMELINE conta a história certa. Cancelar+criar emitiria
 *    `appointment_cancelled` seguido de `appointment_scheduled`: duas linhas
 *    dizendo que o cliente desistiu e voltou, quando ele só mudou de horário.
 * 2. O ESPELHO NO GOOGLE é atualizado, não destruído e refeito — recriar exigiria
 *    casar o evento antigo lá fora, e casar por janela de horário erra nos dois
 *    sentidos (barrado até haver identificador próprio no espelho).
 * 3. O `id` que o cliente já recebeu continua valendo.
 *
 * `rescheduled_from_id` fica VAZIO: ele é do fluxo em que a remarcação gera
 * compromisso NOVO (auto-agendamento), que não existe. Usá-lo aqui seria
 * inventar encadeamento onde há uma linha só.
 */
export async function alterarAgendamentoHandler(
  supabase: SB,
  ctx: HandlerCtx,
  input: AlterarInput,
): Promise<Record<string, unknown>> {
  // Com chave (hoje só `crm_reschedule_appointment` a repassa), o recibo cobre
  // os DOIS caminhos, local e Amigo: a repetição devolve a resposta gravada e a
  // mesma chave com outro pedido é recusada antes de qualquer efeito. No Amigo a
  // mesma chave também chega à operação (`key()` em `lib/amigo/agenda.ts`).
  // Sem chave, nada muda (DES-1952).
  const chave = ctx.idempotencyKey;
  if (chave === undefined) return executarAlteracaoDeAgendamento(supabase, ctx, input);
  const desfecho = await comIdempotencia({
    organizationId: ctx.organization_id,
    endpoint: ENDPOINT_IDEMPOTENCIA_ALTERACAO,
    chave,
    corpo: input,
    exigeReserva: true,
    executar: async (reserva) => ({
      resposta: await executarAlteracaoDeAgendamento(supabase, { ...ctx, reserva }, input),
      status: 200,
    }),
    ...(ctx.recusaEncerraAChave ? { recusaQueEncerra: recusaDaAgenda } : {}),
  });
  if (desfecho.tipo === "replay" && desfecho.status >= 400) recusarDeNovo(ctx, desfecho.status, desfecho.resposta);
  if (desfecho.tipo === "conflito") {
    throw new ApiError(409, "idempotency_conflict", undefined, ctx.requestId, "Esta chave de idempotência já foi usada com outro conteúdo.");
  }
  if (desfecho.tipo === "em_curso") {
    throw new ApiError(409, "idempotency_in_progress", undefined, ctx.requestId, "A mesma requisição ainda está em curso. Tente de novo em instantes.");
  }
  // O recibo gravado com o efeito, quando a queda veio antes da resposta, é a linha do serviço como o banco a devolve.
  return desfecho.tipo === "replay" && desfecho.resposta.service_occurrence_id && "google_local_revision" in desfecho.resposta
    ? reciboDoServico(desfecho.resposta)
    : desfecho.resposta;
}

async function executarAlteracaoDeAgendamento(
  supabase: SB,
  ctx: HandlerCtx,
  input: AlterarInput,
): Promise<Record<string, unknown>> {
  const atual = await exigeAgendamento(supabase, ctx, input.id, [
    "id",
    "revision",
    "event_type_id",
    "owner_user_id",
    "contact_id",
    "starts_at",
    // `ends_at` entrou com a #3709: remarcar PRESERVA o comprimento do bloco.
    // Sem ele o novo fim saía do molde do tipo, e um atendimento de 90 minutos
    // voltava a ter 30 no primeiro arrasto — em silêncio, e com a grade
    // desenhando um bloco que já não é o combinado.
    "ends_at",
    "status",
    "time_zone",
    "service_occurrence_id",
  ], { caminhoDoModulo: true });

  if (input.revision !== undefined && input.revision !== Number(atual.revision)) throw new ApiError(409,"conflict",undefined,ctx.requestId,"O compromisso mudou. Recarregue antes de confirmar.");
  // Espelho de uma consulta do Amigo, com o módulo ligado: remarcar ou confirmar
  // é feito lá, e a linha daqui é reescrita pela resposta. Sem dono local.
  if (atual.authority === "amigo") {
    await guardServiceEffect();
    return changeAmigoAppointment(supabase, ctx, atual, { ...input }, "change");
  }
  await exigeDonoDoCompromisso(supabase, ctx, atual);
  if (atual.status === "cancelled") {
    throw new ApiError(
      422,
      "agenda_ja_cancelado",
      undefined,
      ctx.requestId,
      "Este agendamento foi cancelado. Marque um novo em vez de reabrir este.",
    );
  }

  // Responsáveis adicionais atuais, para saber se a lista mudou e emitir audit
  // só então. `organization_id` vem da fonte confiável (ctx), nunca do body.
  let responsaveisAtuaisIds = new Set<string>();
  if (input.responsible_user_ids !== undefined) {
    const { data: responsaveisAtuais, error: erroAtuais } = await supabase
      .from("calendar_appointment_responsibles")
      .select("user_id")
      .eq("organization_id", ctx.organization_id)
      .eq("appointment_id", atual.id);
    if (erroAtuais) throw new ApiError(500, "internal_error", undefined, ctx.requestId, erroAtuais.message);
    responsaveisAtuaisIds = new Set(
      ((responsaveisAtuais ?? []) as Array<{ user_id: string }>).map((m) => m.user_id),
    );
  }

  const mudanca: Record<string, unknown> = {};
  if (input.status === "completed" || input.status === "no_show") {
    // ⚠️ A PORTA DO DESFECHO (#4515). Pessoa na tela entra sempre; token entra
    // com o escopo `agenda:attendance`; agente de IA segue sem, por omissão — o
    // token do runtime não nasce com esse escopo. A recusa nomeia o escopo
    // porque é o que quem emitiu o token precisa ler para consertar.
    if (!podeRegistrarComparecimento(ctx.actor, ctx.escoposDoToken)) {
      throw new ApiError(403, "forbidden", undefined, ctx.requestId, RECUSA_DO_COMPARECIMENTO);
    }
    if (input.outcome_message_id) mudanca.outcome_message_id=input.outcome_message_id;
  }
  if(input.confirmation_next_at) mudanca.confirmation_next_at=input.confirmation_next_at;
  if (input.notes !== undefined) mudanca.notes = input.notes;
  /**
   * O TÍTULO ENTRA PELO MESMO `mudanca` — e o vazio morre aqui TAMBÉM.
   *
   * A rota já recusa `""` no schema, mas o handler é a mesma porta da
   * ferramenta MCP (`lib/mcp/tools/agendamento.ts`) e de qualquer chamador
   * interno. Deixar a recusa só na rota faria o título em branco chegar à RPC
   * por um caminho que não foi medido — e lá o resultado seria um erro de
   * constraint (`not null`), em inglês, sem apontar o campo.
   */
  if (input.title !== undefined) {
    const titulo = input.title.trim();
    if (!titulo) {
      throw new ApiError(
        422,
        "agenda_titulo_vazio",
        undefined,
        ctx.requestId,
        "O título do compromisso não pode ficar vazio. Escreva um nome ou desmarque e marque de novo com o título do tipo.",
      );
    }
    mudanca.title = titulo;
  }
  // Trocar SÓ o convidado não é remarcação nem mudança de situação, então não
  // produz `transicao` — e não deveria: a timeline do lead não ganha notícia
  // por causa de um e-mail digitado. Quem leva a mudança ao Google é a coluna
  // gerada `needs_google_push` (migration 0225), que compara a revisão
  // publicável com o último aceite; notes e metadata não criam intenção.
  if (input.guest_email !== undefined) mudanca.guest_email = input.guest_email || null;
  // Mesma régua da criação: id fora da organização é RECUSA, e `[]` desconvidava
  // a equipe (o "tirar todo mundo" é uma edição legítima, não um campo vazio).
  if (input.team_guest_user_ids !== undefined) {
    mudanca.team_guest_user_ids = await convidadosDaEquipeConferidos(
      supabase,
      ctx,
      input.team_guest_user_ids,
    );
  }
  // Responsáveis adicionais que ocupam a agenda: conferir membro ativo, teto e
  // que nenhum é o principal, antes de deixar o banco gravar (e revalidar).
  if (input.responsible_user_ids !== undefined) {
    mudanca.responsible_user_ids = await responsaveisConferidos(
      supabase,
      ctx,
      input.responsible_user_ids,
      typeof atual.owner_user_id === "string" ? atual.owner_user_id : null,
    );
  }
  let transicao: Transicao | null = null;

  /**
   * A DURAÇÃO NOVA (#4450) — a MESMA régua da criação.
   *
   * Fora de 5…1440 é recusa NOMEADA, não troca silenciosa pelo molde: quem
   * digitou 3 ou 5000 minutos precisa saber que não mudou o que pediu. A
   * conferência vem antes de qualquer leitura ou escrita.
   */
  if (input.duration_minutes !== undefined && !duracaoEscolhidaValida(input.duration_minutes)) {
    throw new ApiError(
      422,
      "agenda_duracao_invalida",
      undefined,
      ctx.requestId,
      `A duração precisa ser um número inteiro de minutos entre ${DURACAO_MINIMA_MIN} e ${DURACAO_MAXIMA_MIN}.`,
    );
  }

  /**
   * REMARCAR (início novo) E MUDAR O TEMPO (duração nova) SÃO A MESMA PERGUNTA:
   * quanto do horário este compromisso ocupa, a partir de quando.
   *
   * `duration_minutes` AUSENTE não é zero nem o molde — é o comprimento que o
   * bloco JÁ TEM (`duracaoDoBloco`). É o que mantém idêntico o PATCH do cliente
   * antigo, que não conhece o campo, e o de quem só remarcou: o comprimento
   * viaja com o horário.
   */
  if (input.starts_at || input.duration_minutes !== undefined) {
    const novoInicio = input.starts_at ? new Date(input.starts_at) : new Date(atual.starts_at as string);
    const { data: tipo, error: erroTipo } = await supabase
      .from("calendar_event_types")
      .select("id, duration_minutes, service_enabled")
      .eq("organization_id", ctx.organization_id)
      .eq("id", (atual.event_type_id as string | null) ?? "")
      .maybeSingle();
    if (erroTipo) throw new ApiError(500, "internal_error", undefined, ctx.requestId, erroTipo.message);
    if (!tipo) {
      throw new ApiError(404, "not_found", undefined, ctx.requestId, "O tipo deste agendamento não existe mais.");
    }

    // Num SERVIÇO o comprimento é o da agenda publicada — a MESMA recusa da
    // criação. Não é zelo: `fn_appointment_change_core` recalcula `ends_at` pelo
    // `service_fact` quando há ocorrência, então aceitar aqui seria devolver
    // "mudou" para um valor que o banco descartou em silêncio.
    if (input.duration_minutes !== undefined && (tipo.service_enabled || atual.service_occurrence_id)) {
      throw new ApiError(
        422,
        "agenda_duracao_do_servico",
        undefined,
        ctx.requestId,
        "Neste serviço a duração é definida na agenda do serviço e não muda pelo compromisso.",
      );
    }

    /**
     * O COMPRIMENTO DO BLOCO QUE JÁ EXISTE — ele viaja com a remarcação.
     *
     * ⚠️ A duração é do COMPROMISSO, não do molde: quem marcou 90 minutos porque
     * o atendimento é longo não pode ver o bloco virar 30 ao arrastá-lo de
     * terça para quinta. O molde do tipo é só o PADRÃO de quem está marcando do
     * zero (issue #3709). Um intervalo ilegível (linha antiga, fim antes do
     * começo) cai no molde, que é o comportamento anterior.
     */
    const duracaoAtualMin = duracaoDoBloco(
      atual.starts_at as string,
      atual.ends_at as string | null,
      Number(tipo.duration_minutes),
    );
    // A escolha da tela vence o que o bloco tinha; ausente, o bloco é a régua.
    const duracaoDoBlocoMin = input.duration_minutes ?? duracaoAtualMin;
    const novoFim = new Date(novoInicio.getTime() + duracaoDoBlocoMin * 60_000);

    // ⚠️ O PRÓPRIO COMPROMISSO OCUPA O HORÁRIO DELE. Remarcar para o mesmo
    // instante, com o mesmo comprimento, é no-op — sem esta guarda ele se veria
    // como conflito e recusaria a si mesmo.
    const mesmoHorario = new Date(atual.starts_at as string).getTime() === novoInicio.getTime();
    const mesmaDuracao = duracaoDoBlocoMin === duracaoAtualMin;
    if (!mesmoHorario || !mesmaDuracao) {
      // REMARCAR segue a mesma assimetria de marcar (`exigeHorarioLivre`): a
      // pessoa que combinou o encaixe por fora da grade precisa poder movê-lo
      // também, senão o compromisso nasce possível e fica preso.
      if (atual.service_occurrence_id) {
        await atualizarFontesDoServico(ctx.actor.type === "user" ? createAdminClient() : supabase, ctx.organization_id, tipo.id, atual.owner_user_id as string | null);
        if (input.starts_at) mudanca.starts_at = novoInicio.toISOString();
      } else {
      const consulta = await exigeHorarioLivre(supabase, ctx, {
        eventTypeId: tipo.id,
        donoId: atual.owner_user_id as string,
        inicio: novoInicio,
        fim: novoFim,
        // A grade confere o tamanho do bloco que ESTE compromisso passa a ter —
        // a duração nova, quando veio; senão, a que ele já tinha. Conferir o
        // molde deixaria remarcar um atendimento de 90 minutos por cima de outro
        // de 30 (issue #3709), e mudar o tempo sem conferir marcaria 90 em cima
        // de um bloco de 30 (#4450).
        duracaoMin: duracaoDoBlocoMin,
        ignorarAgendamentoId: atual.id as string,
      });
      // O INÍCIO só é reescrito quando o pedido trouxe início: mudar só o tempo
      // não é remarcação.
      if (input.starts_at) {
        mudanca.starts_at = novoInicio.toISOString();
        mudanca.time_zone = consulta.fusoDaRegra;
      }
      mudanca.ends_at = novoFim.toISOString();
      }
      if (input.starts_at) transicao = "rescheduled";
    }
  }

  if (input.status && input.status !== atual.status) {
    // ⚠️ DESFECHO É SOBRE O PASSADO. `completed` e `no_show` respondem "o que
    // aconteceu?", e num compromisso que ainda não começou não aconteceu nada.
    //
    // Isto não era guardado, e o buraco ficou barato enquanto só gente marcava
    // pela tela — os botões Realizado/Faltou vivem no histórico. Deixa de ser
    // barato agora que `crm_set_appointment_outcome` põe a mesma escrita na mão
    // de um modelo, que decide por texto e não por onde clicou.
    //
    // O dano do `no_show` prematuro é concreto e não é só um registro errado:
    // `no_show` está em `LIBERAM_O_HORARIO` (`lib/agenda/ocupados.ts`), então
    // ele DEVOLVE ao pool um horário que o cliente ainda espera. Outro cliente
    // pega, e os dois aparecem na mesma hora.
    //
    // O `completed` prematuro tem outro dano: grava `appointment_completed` na
    // timeline e some com os botões da tela, tirando de quem atendeu a chance de
    // registrar o que de fato aconteceu.
    //
    // A guarda é AQUI, no handler, e não na ferramenta: a regra não é sobre quem
    // chama. Recusa de negócio com o código do repo — a tool a traduz em resposta
    // ao modelo, sem derrubar o turno.
    if (
      (input.status === "completed" || input.status === "no_show") &&
      new Date(atual.starts_at as string).getTime() > Date.now()
    ) {
      throw new ApiError(
        422,
        "agenda_ainda_nao_aconteceu",
        undefined,
        ctx.requestId,
        "Este compromisso ainda não começou — não dá para registrar se a pessoa veio ou faltou. " +
          "Se ela avisou que não vem, desmarque em vez de registrar falta.",
      );
    }
    mudanca.status = input.status;
    // Remarcar vence: se vieram os dois, a notícia da timeline é a remarcação.
    transicao = transicao ?? input.status;
  }

  if (Object.keys(mudanca).length === 0) return { id: atual.id, inalterado: true };

  const tokenDoDesfecho =
    ctx.actor.type === "api_token" &&
    (input.status === "completed" || input.status === "no_show") &&
    tokenTemEscopoDoComparecimento(ctx.escoposDoToken)
      ? ctx.actor.id
      : null;
  const salvo = tokenDoDesfecho
    ? await registraDesfechoComToken(supabase,ctx,input.id,input.revision ?? Number(atual.revision),mudanca,tokenDoDesfecho)
    : await alteraComRevisao(supabase,ctx,input.id,input.revision ?? Number(atual.revision),mudanca);

  if (transicao) {
    await fecharOLaco(supabase, ctx, {
      appointmentId: atual.id as string,
      contactId: (atual.contact_id as string | null) ?? null,
      atividade: atividadeDaTransicao(atual.status as SituacaoAnterior, transicao),
      gatilho: gatilhoDaTransicao(atual.status as SituacaoAnterior, transicao),
      transicao,
      fusoDoCompromisso: String(salvo.time_zone),
      nomeDoTipo: await nomeDoTipoDoCompromisso(supabase, ctx, atual.event_type_id as string | null),
      outcome: {revision:salvo.revision,source_kind:salvo.outcome_source_kind,message_id:salvo.outcome_message_id,recorded_at:salvo.outcome_recorded_at},
    });

    void audit({action: transicao === "rescheduled" ? "agenda.appointment_rescheduled" : transicao === "completed" || transicao === "no_show" ? "agenda.appointment_outcome_recorded" : "agenda.appointment_updated",
      actorUserId:ctx.actor.type === "user" ? ctx.actor.id : null,organizationId:ctx.organization_id,
      // #4515: o desfecho registrado por token precisa dizer QUAL token — é o
      // campo que separa "a equipe confirmou" de "a integração marcou por mim".
      ...(ctx.actor.type === "api_token" ? {actorApiTokenId: ctx.actor.id} : {}),
      resourceType:"calendar_appointment",resourceId:input.id,requestId:ctx.requestId,
      metadata:{status:salvo.status,revision:salvo.revision,outcome_source_kind:salvo.outcome_source_kind,outcome_message_id:salvo.outcome_message_id,actor_kind:ctx.actor.type}});

  }

  // A vaga segurada da lista de espera pode ser confirmada por qualquer porta da
  // agenda (tela, `crm_confirm_appointment`): a inscrição fecha aqui, numa só.
  if (String(salvo.status ?? "") === "confirmed" && String(atual.status) !== "confirmed") {
    await fecharEncaixeConfirmado({ organizationId: ctx.organization_id, appointmentId: input.id });
  }

  if (!transicao) void audit({action:"agenda.appointment_updated",actorUserId:ctx.actor.type==="user"?ctx.actor.id:null,
    organizationId:ctx.organization_id,resourceType:"calendar_appointment",resourceId:input.id,requestId:ctx.requestId,
    metadata:{revision:salvo.revision,confirmation_next_at:salvo.confirmation_next_at}});

  // Responsáveis: o que vale é o que o BANCO gravou, não o que a rota pediu. Relê a
  // tabela depois do PATCH; a auditoria sai só quando a lista mudou de fato. Sem
  // `responsible_user_ids` no pedido, a resposta não ganha `responsaveis`.
  let responsaveisDepois: string[] | undefined;
  if (input.responsible_user_ids !== undefined) {
    const { data: depois, error: erroDepois } = await supabase
      .from("calendar_appointment_responsibles")
      .select("user_id")
      .eq("organization_id", ctx.organization_id)
      .eq("appointment_id", input.id);
    // A alteração já foi gravada: não há estado real a devolver, então 500 nomeado.
    if (erroDepois) {
      throw new FalhaExplicada(500, "internal_error", undefined, ctx.requestId,
        "A alteração foi salva, mas não foi possível reler os responsáveis. Consulte o compromisso.");
    }
    responsaveisDepois = ((depois ?? []) as Array<{ user_id: string }>).map((m) => m.user_id);
    const mudou =
      responsaveisDepois.length !== responsaveisAtuaisIds.size ||
      responsaveisDepois.some((id) => !responsaveisAtuaisIds.has(id));
    if (mudou) {
      void audit({
        action: "agenda.appointment_responsibles_changed",
        actorUserId: ctx.actor.type === "user" ? ctx.actor.id : null,
        organizationId: ctx.organization_id,
        resourceType: "calendar_appointment",
        resourceId: input.id,
        requestId: ctx.requestId,
        metadata: { responsaveis: responsaveisDepois.map((user_id) => ({ user_id })) },
      });
    }
  }

  return {
    ...(salvo as Record<string, unknown>),
    ...(responsaveisDepois !== undefined
      ? { responsaveis: responsaveisDepois.map((user_id) => ({ user_id })) }
      : {}),
  };
}

/**
 * Cancela de verdade (status), não apaga a linha: o histórico do que foi marcado
 * e desmarcado é o que deixa o Radar distinguir lead que desistiu de lead que
 * nunca marcou, e o agente não reoferecer o horário que a pessoa recusou.
 *
 * ⚠️ O MOTIVO É OBRIGATÓRIO — é o que a equipe lê ao ver o horário vago. Sem ele,
 * alguém liga para o cliente perguntando o que houve, ou não liga e o lead esfria
 * sem ninguém saber por quê.
 */
export async function cancelarAgendamentoHandler(
  supabase: SB,
  ctx: HandlerCtx,
  input: CancelarInput,
): Promise<Record<string, unknown>> {
  const atual = await exigeAgendamento(supabase, ctx, input.id, [
    "id",
    "revision",
    // `owner_user_id` entrou com a opção "agenda dos colegas" (migration 0343,
    // issue #978): é a coluna que a recusa lê. Sem ela, o cancelamento era a
    // ÚNICA das duas mudanças que não sabia de quem era o compromisso — e o
    // caminho mais fácil de apagar a agenda de um colega.
    "owner_user_id",
    "contact_id",
    "event_type_id",
    "status",
    "time_zone",
  ], { caminhoDoModulo: true });

  // Idempotente: cancelar o que já está cancelado devolve o estado, não erro —
  // quem chamou queria o compromisso desmarcado, e ele está.
  if (input.revision !== undefined && input.revision !== Number(atual.revision)) throw new ApiError(409,"conflict",undefined,ctx.requestId,"O compromisso mudou. Recarregue antes de confirmar.");
  if (atual.authority === "amigo") {
    await guardServiceEffect();
    return changeAmigoAppointment(supabase, ctx, atual, { ...input }, "cancel");
  }
  await exigeDonoDoCompromisso(supabase, ctx, atual);
  if (atual.status === "cancelled") {
    return { id: atual.id, status: "cancelled", ja_estava: true };
  }

  const salvo = await alteraComRevisao(supabase,ctx,input.id,input.revision ?? Number(atual.revision),{
    status:"cancelled",cancellation_reason:input.reason,
  });

  await fecharOLaco(supabase, ctx, {
    appointmentId: atual.id as string,
    contactId: (atual.contact_id as string | null) ?? null,
    atividade: atividadeDaTransicao(atual.status as SituacaoAnterior, "cancelled"),
    gatilho: gatilhoDaTransicao(atual.status as SituacaoAnterior, "cancelled"),
    transicao: "cancelled",
    fusoDoCompromisso: atual.time_zone as string,
    nomeDoTipo: await nomeDoTipoDoCompromisso(supabase, ctx, atual.event_type_id as string | null),
  });

  void audit({
    action: "agenda.appointment_cancelled",
    actorUserId: ctx.actor.type === "user" ? ctx.actor.id : null,
    organizationId: ctx.organization_id,
    resourceType: "calendar_appointment",
    resourceId: atual.id as string,
    requestId: ctx.requestId,
    metadata: { reason: input.reason },
  });

  // A vaga abriu: com o módulo de lista de espera ligado, ela passa adiante agora,
  // e não numa varredura minutos depois. `aposVagaLiberada` não lança.
  await aposVagaLiberada({
    organizationId: ctx.organization_id,
    appointmentId: atual.id as string,
    agora: new Date(),
  });

  return salvo as Record<string, unknown>;
}

/** O compromisso, ou 404 — sempre com o filtro de organização. */
/**
 * O NOME DO TIPO DE ATENDIMENTO — lido da linha, nunca digitado aqui.
 *
 * Ele viaja no payload do gatilho de automação (`event.event_type_name`) e é o
 * ÚNICO campo por onde uma regra distingue "Limpeza" de "Avaliação": a linha do
 * compromisso guarda `event_type_id`, um uuid que ninguém digita numa condição.
 * O editor de regras oferece exatamente essa condição ("Tipo de atendimento
 * contém …").
 *
 * ⚠️ ISTO JÁ FOI UM LITERAL, e o literal é o defeito. `alterar` e `cancelar`
 * passavam `"Agendamento"` cravado, então três dos quatro gatilhos
 * (`confirmed`, `rescheduled`, `cancelled`) emitiam sempre a mesma palavra —
 * a condição aparecia na tela, o operador a salvava, e ela não casava nunca.
 * Controle decorativo é pior que controle ausente: a pessoa acredita que
 * configurou.
 *
 * Uma consulta a mais por transição, e só quando há transição. `marcar` não
 * chama esta função porque já tem a linha do tipo em mãos.
 */
async function nomeDoTipoDoCompromisso(
  supabase: SB,
  ctx: HandlerCtx,
  eventTypeId: string | null,
): Promise<string> {
  if (!eventTypeId) return NOME_GENERICO_DO_TIPO;
  const { data } = await supabase
    .from("calendar_event_types")
    .select("name")
    .eq("organization_id", ctx.organization_id)
    .eq("id", eventTypeId)
    .maybeSingle();
  const nome = (data as { name?: string | null } | null)?.name;
  // O tipo apagado depois do compromisso é o único caminho até aqui. Falhar a
  // leitura NÃO pode desfazer um cancelamento já gravado.
  return nome?.trim() ? nome : NOME_GENERICO_DO_TIPO;
}

async function exigeAgendamento(
  supabase: SB,
  ctx: HandlerCtx,
  id: string,
  colunas: string[],
  opcoes: { caminhoDoModulo?: boolean } = {},
): Promise<Record<string, unknown>> {
  const { data, error } = await supabase
    .from("calendar_appointments")
    .select([...new Set([...colunas, "contact_id", "service_occurrence_id", "service_block", "authority", "external_status", "external_connection_id"])].join(", "))
    .eq("organization_id", ctx.organization_id)
    .eq("id", id)
    .maybeSingle();
  if (error) throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
  if (!data) {
    throw new ApiError(404, "not_found", undefined, ctx.requestId, "Agendamento não encontrado.");
  }
  const row = data as unknown as Record<string, unknown>;
  // Compromisso de contato pessoal: quem não é pessoa recebe a resposta de compromisso inexistente.
  if (
    ctx.actor.type !== "user" &&
    typeof row.contact_id === "string" &&
    (await contatoEhPessoal(supabase, ctx.organization_id, row.contact_id))
  ) {
    throw new ApiError(404, "not_found", undefined, ctx.requestId, "Agendamento não encontrado.");
  }
  if (row.service_block) throw new ApiError(403, "forbidden", undefined, ctx.requestId, "Gerencie este bloqueio em Configurações da Agenda, com seu alcance explícito.");
  // Autoridade de fora (migration 9392): a linha daqui é espelho, e remarcar ou
  // cancelar por aqui divergiria do sistema que manda. Com o módulo `amigo`
  // ligado, quem pediu `caminhoDoModulo` (remarcar e cancelar) recebe a linha e
  // segue pelo Amigo; sem o módulo, ou de outro provedor, a recusa fica. A coluna
  // é `not null default 'local'`: ausente, só num retrato que não a leu.
  if (
    opcoes.caminhoDoModulo &&
    row.authority === "amigo" &&
    (await moduloLigado(createAdminClient(), "amigo"))
  ) {
    return row;
  }
  if (row.authority != null && row.authority !== AUTORIDADE_LOCAL) throw new ApiError(409, "agenda_autoridade_externa", undefined, ctx.requestId, RECUSA_DE_AUTORIDADE_EXTERNA);
  return row;
}

/**
 * Quem pode marcar FORA da grade de horários.
 *
 * A grade (início da jornada + múltiplos da duração) é o que o sistema OFERECE.
 * Uma pessoa da equipe precisa poder marcar o que combinou por fora dela — o
 * cliente que só pode 10:30, o encaixe, o atendimento que começa mais cedo. Era
 * o que o sistema anterior deste negócio permitia, e a falta disso obrigaria a
 * equipe a mudar o horário do cliente para caber numa régua interna.
 *
 * ⚠️ A IA NÃO PODE, e essa é a assimetria inteira. Ela oferece o que a agenda
 * publicou; escolher um horário que ninguém publicou é decisão de quem responde
 * pelo negócio. É a mesma separação que o envio já faz — pessoa passa por cima
 * do modo de teste do canal, agente não.
 *
 * Integração por token também não: `deriveActor` (`lib/mcp/auth.ts`) devolve
 * `api_token` para token sem escopo de agente, e `webhook_source` não é gente.
 * Só `"user"` — a sessão de alguém da equipe — escolhe o encaixe.
 */
export function podeMarcarForaDaGrade(actor: Actor): boolean {
  return actor.type === "user";
}

/**
 * QUANTO DURA O BLOCO QUE JÁ EXISTE, em minutos — o comprimento que a
 * remarcação carrega junto (issue #3709).
 *
 * A duração de um compromisso não é coluna: é `ends_at - starts_at`. Aqui ela é
 * lida do par, com três guardas: datas ilegíveis, `ends_at` ausente e um
 * intervalo fora da faixa dos moldes caem no PADRÃO do tipo — que é exatamente
 * o comportamento anterior a esta entrega. Preferir o padrão a um número
 * absurdo é a escolha segura: um fim inventado pode encavalar com o próximo
 * paciente.
 */
function duracaoDoBloco(inicioISO: string, fimISO: string | null, padraoMin: number): number {
  if (!fimISO) return padraoMin;
  const minutos = Math.round((new Date(fimISO).getTime() - new Date(inicioISO).getTime()) / 60_000);
  return duracaoEscolhidaValida(minutos) ? minutos : padraoMin;
}

/**
 * O horário pedido pode ser marcado por QUEM está pedindo?
 *
 * ⚠️ Pela MESMA coleta que responde o GET e as ferramentas de leitura
 * (`horariosLivresDaOrg`), nunca por uma segunda. Duas coletas divergem no
 * primeiro ajuste: se a regra do que OCUPA mudar, uma muda e a outra não — e aí
 * a tela oferece horário que a escrita recusa, ou a escrita aceita um que a tela
 * não ofereceu e alguém chega numa hora que já tinha dono.
 *
 * Duas perguntas, conforme o ator (`podeMarcarForaDaGrade`):
 *
 * - **A grade** (IA, token, webhook): o horário é um dos slots que
 *   `horariosLivres` calcula para a janela `[inicio, fim]` DO PRÓPRIO PEDIDO —
 *   não para o dia. Essa conta segura o alinhamento ao expediente, o aviso
 *   mínimo, a janela de reserva e a ocupação que CRUZA o pedido.
 *
 *   Alguns furos em que esta conta deixava passar o que o GET do dia esconde,
 *   anteriores ao encaixe, foram medidos em 2026-09-15 chamando este handler
 *   com a coleta de verdade sobre o banco em memória de
 *   `tests/unit/pessoa-marca-fora-da-grade.test.ts`. Os três estão fechados:
 *   · **buffer contra vizinho** (issue #876, PR #1027) — `coletaOQueOcupa` só
 *     trazia o que cruza `[inicio, fim]`, e com `buffer_before_minutes = 30` o
 *     pedido de 13:00Z não via o vizinho que termina 12:45Z. `horariosLivresDaOrg`
 *     agora alarga a coleta por `buffer_before`/`buffer_after`. Vigiado pelos
 *     casos de intervalo antes do atendimento no mesmo arquivo de teste.
 *
 *   · **remarcar contando a si mesmo** (issue #1084) — o efeito colateral do
 *     alargamento acima: a coleta passou a ver também o PRÓPRIO compromisso de
 *     saída. Com 30 min de intervalo antes, a IA remarcando 13:00Z → 14:00Z
 *     levava 422 `agenda_horario_indisponivel`; sem intervalo, o mesmo movimento
 *     era aceito. A grade agora repassa `ignorarAgendamentoId` a
 *     `horariosLivresDaOrg`. Vigiado pelos casos de remarcação com intervalo no
 *     mesmo arquivo de teste — inclusive um CONTROLE de que o intervalo segue
 *     valendo contra OUTRO compromisso.
 *
 *   · **exceção de data à noite** foi fechada (issue #878, PR #882): era colhida
 *   pela data UTC de `inicio`/`fim`, e em São Paulo 21:00 do dia 07 é 00:00Z do
 *   dia 08 — o pedido era ACEITO num dia inteiro bloqueado. `horariosLivresDaOrg`
 *   agora a busca no dia LOCAL do fuso da jornada, com um dia de margem de cada
 *   lado. Vigiado por "a exceção de data é do dia LOCAL" em
 *   `tests/unit/pessoa-marca-fora-da-grade.test.ts`.
 * - **O encaixe** (pessoa): as regras da grade são dispensadas — é a escolha
 *   explícita de quem atende —, mas a OCUPAÇÃO REAL não
 *   (`exigeSemSobreposicao`).
 *
 * ⚠️ A decisão mora AQUI DENTRO, e não em quem chama, de propósito: quando cada
 * chamador relaxava a grade e lembrava de chamar a sobreposição ao lado, nada
 * impedia um terceiro caminho de relaxar e esquecer. Um chamador novo desta
 * função não tem como dispensar a grade sem levar a conferência junto.
 *
 * A leitura de `horariosLivresDaOrg` acontece nos dois ramos porque é dela que
 * sai `fusoDaRegra`, que vira `time_zone` do compromisso e viaja até o lembrete.
 */
async function exigeHorarioLivre(
  supabase: SB,
  ctx: HandlerCtx,
  args: {
    eventTypeId: string;
    donoId: string;
    inicio: Date;
    fim: Date;
    /**
     * O comprimento que este pedido exige livre, em minutos — o mesmo de
     * `fim - inicio`, quando quem chama quer a grade calculada para ele.
     *
     * ⚠️ SEM ISTO A GRADE MENTE. Ela confere o horário pedido contra os slots
     * que `horariosLivres` calcula para a janela do pedido, e o slot tem o
     * comprimento do MOLDE: um atendimento de 90 minutos sobre um de 30 às 09:30
     * passava, porque a colisão checada era de 30 (issue #3709). Ausente, o
     * motor usa a duração do tipo, como sempre.
     */
    duracaoMin?: number;
    /**
     * O compromisso sendo remarcado: ocupa o horário de ONDE SAI, não o de DESTINO.
     *
     * Vale para os DOIS ramos. A pergunta é a mesma nos dois — "o que já está
     * tomado?" — e a resposta tem de excluir este compromisso. No encaixe quem
     * exclui é `exigeSemSobreposicao`; na grade o id vai a `horariosLivresDaOrg`,
     * que o repassa à coleta. Sem isso, com intervalo configurado, o próprio
     * compromisso cruzava a janela alargada e a IA remarcando para logo depois do
     * próprio fim levava 422 `agenda_horario_indisponivel` por causa de si mesma
     * (issue #1084).
     */
    ignorarAgendamentoId?: string;
  },
): Promise<{ fusoDaRegra: string }> {
  const consulta = await horariosLivresDaOrg(supabase, ctx.organization_id, {
    eventTypeId: args.eventTypeId,
    ownerUserId: args.donoId,
    de: args.inicio,
    ate: args.fim,
    agora: new Date(),
    ignorarAgendamentoId: args.ignorarAgendamentoId,
    duracaoMin: args.duracaoMin ?? null,
  });

  if (!consulta.ok) {
    const { status, code } = CODIGO_DA_RECUSA[consulta.codigo];
    throw new ApiError(status, code, undefined, ctx.requestId, consulta.motivoParaOperador);
  }
  if (!consulta.publicouHorarios) {
    throw new ApiError(
      422,
      "agenda_fora_da_jornada",
      undefined,
      ctx.requestId,
      "Este responsável ainda não publicou horários de atendimento.",
    );
  }

  const foraDaGrade = podeMarcarForaDaGrade(ctx.actor);
  if (foraDaGrade) {
    await exigeSemSobreposicao(supabase, ctx, args);
  } else if (!consulta.slots.some((s) => s.inicio.getTime() === args.inicio.getTime())) {
    throw new ApiError(
      422,
      "agenda_horario_indisponivel",
      undefined,
      ctx.requestId,
      "Este horário não está disponível. Consulte os horários livres e escolha outro.",
    );
  }
  return { fusoDaRegra: consulta.fusoDaRegra };
}

/**
 * O encaixe não cruza a OCUPAÇÃO REAL do dono — a metade da grade que vale para
 * todo mundo.
 *
 * Ocupação real é o que `coletaOQueOcupa` devolve, a mesma coleta da grade:
 * outro agendamento que não liberou o horário (`LIBERAM_O_HORARIO`, em
 * `lib/agenda/ocupados.ts`) e evento do Google Agenda selecionado que ocupa. SEM
 * buffer, sem exceção de data e sem expediente — essas são regras de oferta, e o
 * encaixe existe para passar por cima delas. Ignorar a ocupação, ao contrário,
 * produz duas pessoas na mesma cadeira.
 *
 * Existe porque não há nada no schema que impeça a sobreposição: sem `exclude`
 * com `tstzrange` nem índice, a única guarda do produto é esta leitura.
 *
 * O GOOGLE QUE ELA VÊ NÃO DEPENDE DE QUEM PERGUNTA (issue #879, PR #883). Até
 * aqui dependia: a coleta chegava aos eventos pelo embed
 * `calendar_connections!inner`, tabela cuja RLS só mostra a conexão ao próprio
 * dono e a `manager`+, e para um `agent` marcando na agenda de OUTRA pessoa o
 * Google dela ficava fora da conta — medido num Postgres descartável com o
 * `baseline.sql`: dono 1 evento, gerente 1, atendente 0. `coletaOQueOcupa` lê
 * agora por `fn_agenda_ocupacao_google_do_dono` (migration 0260), `security
 * definer` que confere o pertencimento e devolve só ocupação — e a rota continua
 * passando o client de SESSÃO. Vigiado no banco por
 * `tests/invariants/agenda-ocupacao-google-do-dono.test.ts` e aqui por "o
 * ENCAIXE do atendente em cima do Google do dono é RECUSADO".
 */
async function exigeSemSobreposicao(
  supabase: SB,
  ctx: HandlerCtx,
  args: { donoId: string; inicio: Date; fim: Date; ignorarAgendamentoId?: string },
): Promise<void> {
  const oQueOcupa = await coletaOQueOcupa(supabase, ctx.organization_id, {
    donoId: args.donoId,
    de: args.inicio,
    ate: args.fim,
    ignorarAgendamentoId: args.ignorarAgendamentoId,
  });
  if (!oQueOcupa.ok) {
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, "Não foi possível conferir a agenda.");
  }
  const pedido = { inicio: args.inicio.getTime(), fim: args.fim.getTime() };
  const cruza = oQueOcupa.ocupados.some((o) => colide(o.inicio.getTime(), o.fim.getTime(), pedido));
  if (cruza) {
    throw new ApiError(
      422,
      "agenda_horario_indisponivel",
      undefined,
      ctx.requestId,
      "Este horário já está ocupado na agenda de quem atende — por outro compromisso ou pelo Google Agenda.",
    );
  }
}

/**
 * `Actor` → o vocabulário de `calendar_appointments.created_by_kind`.
 *
 * ⚠️ O TOKEN DE SERVIDOR NÃO É A IA. Este ternário dizia `ai` para TUDO que não
 * fosse pessoa, e a MESMA ação saía com duas autorias no MESMO request: a
 * timeline, logo abaixo, grava `autorParaTimeline(ctx.actor.type)` — que manda
 * `api_token` para `system` —, e a coluna do compromisso dizia `ai`. A tela
 * (`ROTULO_DO_AUTOR`) anunciava "Marcado pelo atendente de IA" para compromisso
 * que algoritmo nenhum escreveu (issue #866). Fora daqui, `actorParaAtividade`
 * (lib/leads/activity-emitter.ts) e `especieDe` (lib/operacao/autoria.ts) já
 * diziam o mesmo: quem age por token é o PRODUTO, não a IA.
 *
 * `webhook_source` continua `ai` — e isso é divergência CONHECIDA, não
 * esquecimento: a automação do motor se apresenta como IA no balão da conversa
 * (`components/inbox/MessageBubble.tsx`), e mover as duas colunas juntas é
 * decisão de produto com efeito de leitura (as telas que contam "o que a IA
 * marcou/falou" passam a excluir automação). Fica para issue própria, com o
 * mesmo argumento escrito no mapeamento de `messages.sent_via`.
 */
function autorParaCriacao(actor: Actor): string {
  if (actor.type === "user") return "user";
  if (actor.type === "api_token" || actor.type === "module") return "system";
  return "ai";
}

/**
 * Vínculo e atividade no mesmo fluxo da mutação.
 *
 * `crm_lead_links` faz o compromisso PERTENCER ao negócio (é por ele que o
 * dossiê o lista); `crm_lead_activities` aparece na timeline. A pendência Google
 * vem da revisão publicável persistida. Só o vínculo e nada aparece na tela; só
 * a atividade e o dossiê não acha o compromisso.
 *
 * ⚠️ `crm_lead_activities.lead_id` é NOT NULL: agendamento de contato que ainda
 * não virou lead não tem onde ancorar, e o rastro vira `event_log` por
 * `registraFalhaDeAtividade` em vez de sumir. Não se inventa um terceiro caminho.
 */
async function fecharOLaco(
  supabase: SB,
  ctx: HandlerCtx,
  args: {
    appointmentId: string;
    contactId: string | null;
    atividade: string | null;
    /** Gatilho de automação, ou `null` quando a transição não é notícia para uma regra. */
    gatilho: string | null;
    transicao: Transicao;
    fusoDoCompromisso: string;
    nomeDoTipo: string;
    outcome?: Record<string,unknown>;
  },
): Promise<void> {
  // Pendência Google é derivada da revisão publicável; não emite evento sem consumer.

  // O gatilho de automação, ANTES de qualquer early-return. Ele não depende de
  // haver negócio aberto: uma regra de "avise a cliente que confirmou" vale
  // igual para quem não tem lead nenhum — e todo o resto desta função é sobre a
  // timeline do lead, que é outra pergunta.
  //
  // Fire-and-forget, como a atividade: falhar em emitir NÃO pode desfazer um
  // compromisso que já está gravado. O consumidor é o motor de regras
  // (`lib/automation/engine.ts`), que casa por `trigger_event`.
  //
  // POR `emit_event`, E NUNCA POR INSERT EM `event_log` (issue #877). O
  // `event_log` não tem policy PERMISSIVA de INSERT para `authenticated` — a
  // `support_write_insert` é RESTRITIVA, só estreita. Pela tela o `supabase`
  // daqui é o cliente da SESSÃO, então o INSERT direto voltava `new row
  // violates row-level security policy` em TODA marcação e confirmação, o
  // compromisso era gravado e nenhuma automação da Agenda rodava. A tool MCP
  // não via o defeito porque chega com service role.
  //
  // `emit_event` é o caminho de evento de domínio do produto: security definer,
  // executável por `authenticated`, e confere que quem chama é membro da
  // organização (`fn_role_at_least`, que também cobre a sessão de suporte).
  // Serve igual aos dois chamadores — o mesmo `registraFalhaDeAtividade` logo
  // abaixo já emite assim. A organização vem do contexto autenticado.
  // O NEGÓCIO do contato LIDO ANTES do emit — é o mesmo que a timeline vai
  // ancorar logo abaixo, e `lead_ids` no corpo do aviso quer exatamente ele.
  // Ler a mesma pergunta duas vezes seria uma pergunta a mais por evento.
  const leadId = args.contactId ? await leadAtivoDoContato(supabase, ctx, args.contactId) : null;

  if (args.gatilho) {
    // As linhas que o corpo do aviso carrega (#1612): o horário, a situação, o
    // local e o tipo. A linha é LIDA AQUI, depois de gravada, e não repassada
    // pelo chamador — `marcarAgendamento` devolve um recorte de colunas para a
    // resposta HTTP, e confiar nele daria um payload que muda de forma conforme
    // quem chamou. O banco é a fonte, depois da escrita.
    const compromisso = await compromissoParaOAviso(supabase, ctx, args.appointmentId);
    const tipo = compromisso?.event_type_id
      ? await tipoDoCompromisso(supabase, ctx, compromisso.event_type_id)
      : null;
    const leadIds = await leadIdsDoCompromisso(supabase, ctx, args.appointmentId, leadId);

    const { error } = await supabase.rpc("emit_event", {
      p_organization_id: ctx.organization_id,
      p_event_type: args.gatilho,
      p_entity_kind: ENTIDADE_DO_AGENDAMENTO,
      p_entity_id: args.appointmentId,
      p_payload: payloadDoAviso({
        appointmentId: args.appointmentId,
        contactId: args.contactId,
        transicao: args.transicao,
        fuso: args.fusoDoCompromisso,
        nomeDoTipo: args.nomeDoTipo,
        compromisso,
        tipo,
        leadIds,
        // Quem fez ESTA mudança — a mesma régua da coluna `created_by_kind`.
        autor: autorParaCriacao(ctx.actor),
      }),
      // `request_id` sem o prefixo `rule:` de propósito: ele correlaciona com o
      // audit log e NÃO aciona o anti-loop do motor, que só barra o que uma
      // regra causou.
      p_metadata: { request_id: ctx.requestId },
    });
    if (error) {
      logger.error("[agenda] gatilho de automação não foi emitido", {
        appointment_id: args.appointmentId,
        organization_id: ctx.organization_id,
        gatilho: args.gatilho,
        error: error.message,
      });
    }
  }

  // ⚠️ ANTES do early-return de `!args.atividade`. Confirmar um agendamento
  // pendente é `atividade: null` (nada novo pra timeline — `atividadeDaTransicao`
  // já contou "foi marcado" quando ele nasceu), mas é EXATAMENTE a transição que
  // move o card de "Agendamento solicitado" pra "Agendado". Um early-return
  // antes disto pularia o mirror no caso que mais importa para ele.
  if (leadId) {
    await moverLeadParaEtapaDeAgendamento(supabase, {
      organizationId: ctx.organization_id,
      leadId,
      transicao: args.transicao,
    }).catch((err) => {
      logger.error("[agenda] mirror de estágio falhou", {
        lead_id: leadId,
        organization_id: ctx.organization_id,
        transicao: args.transicao,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }

  if (!args.atividade) return;

  if (!leadId) {
    if (args.contactId) {
      await registraFalhaDeAtividade(supabase, {
        organizationId: ctx.organization_id,
        // Sem negócio não há âncora; o contato é o que se sabe, e vai no lugar
        // do id para o alerta não sair mudo sobre QUEM ficou sem rastro.
        leadId: args.contactId,
        tipo: args.atividade,
        origem: "agenda (sem negócio aberto para ancorar)",
        erro: undefined,
      });
    }
    return;
  }

  // `ignoreDuplicates` (on conflict do nothing): o vínculo nasce na marcação e as
  // transições seguintes não o reescrevem, preservando `created_by_user_id` de quem o
  // criou e sem depender de policy de UPDATE. `contatos-relacionados` sobrescreve de
  // propósito, porque lá o segundo POST é "dar papel".
  const { error: linkErr } = await supabase.from("crm_lead_links").upsert(
    {
      organization_id: ctx.organization_id,
      lead_id: leadId,
      target_kind: ALVO_DE_VINCULO_DO_AGENDAMENTO,
      target_id: args.appointmentId,
      link_kind: VINCULO_DE_AGENDAMENTO,
      created_by_user_id: ctx.actor.type === "user" ? ctx.actor.id : null,
    },
    { onConflict: "lead_id,target_kind,target_id,link_kind", ignoreDuplicates: true },
  );
  if (linkErr) {
    logger.error("[agenda] falha ao vincular compromisso ao negócio", {
      appointment_id: args.appointmentId,
      lead_id: leadId,
      organization_id: ctx.organization_id,
      error: linkErr.message,
    });
  }

  await emitLeadActivity(supabase, {
    organizationId: ctx.organization_id,
    leadId,
    contactId: args.contactId,
    type: args.atividade as never,
    sourceModule: "agenda",
    sourceId: args.appointmentId,
    actor: ctx.actor,
    reason: `${args.nomeDoTipo} — ${args.atividade}`,
    payload: args.outcome ? {outcome:args.outcome} : {},
    // ⚠️ `sync` não existe no CHECK de `actor_kind`; `autorParaTimeline` mapeia.
    actorKind: autorParaTimeline(ctx.actor.type),
  } as never);
}

/**
 * O recorte da linha que o corpo do aviso carrega (#1612) — lido DEPOIS da
  * gravação, com o filtro de organização do resto do handler.
  *
  * Falha não é erro: devolver `null` deixa os campos novos do payload em `null`
  * e o evento SAI MESMO ASSIM. O aviso já existia antes destes campos; perder a
  * emissão inteira por causa de uma coluna seria trocar um payload pobre por
  * nenhum payload.
  */
 async function compromissoParaOAviso(
   supabase: SB,
   ctx: HandlerCtx,
   appointmentId: string,
 ): Promise<RecorteDoCompromisso | null> {
   const { data } = await supabase
     .from("calendar_appointments")
     .select("starts_at, ends_at, status, location_kind, event_type_id")
     .eq("organization_id", ctx.organization_id)
     .eq("id", appointmentId)
     .maybeSingle();
   return (data as RecorteDoCompromisso | null) ?? null;
 }

 /**
  * O TIPO de atendimento — `slug` e `name` de `calendar_event_types`.
  *
  * O `slug` entra agora no payload (#1612): é o identificador estável que
  * renomear não muda (migration do `calendar_event_types`), e é o que um
  * sistema do lado de fora usa para casar "Manutenção" sem depender do nome
  * que alguém digitou. O `event_type_name` continua saindo — é o que as
  * condições de regra existentes leem.
  */
 async function tipoDoCompromisso(
   supabase: SB,
   ctx: HandlerCtx,
   eventTypeId: unknown,
 ): Promise<TipoDoAtendimento | null> {
   if (typeof eventTypeId !== "string" || !eventTypeId) return null;
   const { data } = await supabase
     .from("calendar_event_types")
     .select("slug, name")
     .eq("organization_id", ctx.organization_id)
     .eq("id", eventTypeId)
     .maybeSingle();
   return (data as TipoDoAtendimento | null) ?? null;
 }

 /**
  * Os negócios do compromisso, em `lead_ids` (#1612).
  *
  * Duas fontes, e as duas existem de verdade: os VÍNCULOS já gravados (um
  * compromisso pode estar ligado a mais de um negócio) e o negócio ATIVO do
  * contato, que no nascer do compromisso ainda não tem vínculo — o `crm_lead_links`
  * é escrito logo abaixo, DEPOIS do emit. Sem a segunda fonte,
  * `appointment.created` sairia sempre com a lista vazia, que é o campo mais
  * útil de todos justamente no gatilho mais usado.
  */
 async function leadIdsDoCompromisso(
   supabase: SB,
   ctx: HandlerCtx,
   appointmentId: string,
   leadAtivo: string | null,
 ): Promise<string[]> {
   const { data } = await supabase
     .from("crm_lead_links")
     .select("lead_id")
     .eq("organization_id", ctx.organization_id)
     .eq("target_kind", ALVO_DE_VINCULO_DO_AGENDAMENTO)
     .eq("target_id", appointmentId);

   const vinculados = (Array.isArray(data) ? data : [])
     .map((linha) => (linha as { lead_id?: unknown }).lead_id)
     .filter((id): id is string => typeof id === "string" && !!id);
   const todos = leadAtivo ? [...vinculados, leadAtivo] : vinculados;
   // Sem duplicata: o vínculo e o ativo costumam ser o MESMO negócio, e uma
   // lista com o id duas vezes faz o receptor somar dois sistemas do mesmo lead.
   return todos.filter((id, i) => todos.indexOf(id) === i);
}

/**
 * O negócio ativo do contato — pela MESMA régua do resto do produto.
 *
 * `resolveActiveLeadForContact` distingue três desfechos que um `limit(2)` não
 * distingue: roteou, `no_open_lead` e `ambiguous_open_leads`. Os dois últimos
 * NÃO são erro: o agendamento existe e a atividade não nasce, porque não há
 * negócio a que ancorar.
 */
async function leadAtivoDoContato(
  supabase: SB,
  ctx: HandlerCtx,
  contactId: string,
): Promise<string | null> {
  const [{ data: candidatos }, { data: padrao }] = await Promise.all([
    supabase
      .from("crm_leads")
      .select("id, organization_id, pipeline_id, status, last_activity_at, created_at")
      .eq("organization_id", ctx.organization_id)
      .eq("contact_id", contactId),
    supabase
      .from("crm_pipelines")
      .select("id")
      .eq("organization_id", ctx.organization_id)
      .eq("is_default", true)
      .eq("is_archived", false)
      .maybeSingle(),
  ]);

  const rota = resolveActiveLeadForContact((candidatos ?? []) as LeadCandidate[], {
    defaultPipelineId: (padrao as { id: string } | null)?.id ?? null,
  });
  return rota.routed ? rota.leadId : null;
}

/**
 * A escrita do desfecho quando quem chama é TOKEN (#4515).
 *
 * Não é um `fn_appointment_change` disfarçado: o banco recusa o desfecho sem
 * pessoa (`appointment_human_confirmation_required`, 42501) porque a regra é de
 * schema, não de handler. Este RPC confere o token — organização, revogação,
 * validade e o escopo `agenda:attendance` — e delega para a MESMA
 * `fn_appointment_change`, então revisão otimista, recálculo de serviço, evento
 * `appointment.outcome_confirmed` e o carimbo do desfecho saem idênticos aos da
 * tela. A única diferença é a coluna `outcome_api_token_id`, que guarda qual
 * token registrou.
 */
async function registraDesfechoComToken(supabase:SB,ctx:HandlerCtx,id:string,revision:number,patch:Record<string,unknown>,tokenId:string):Promise<Record<string,unknown>> {
  await guardServiceEffect();
  const execution = execucaoDoServico();
  const {data,error}=await supabase.rpc("fn_appointment_record_attendance",{
    p_org:ctx.organization_id,p_id:id,p_revision:revision,p_api_token:tokenId,
    p_patch:{...patch,...(execution ? {_service_execution:execution} : {})},
  });
  if(error) {
    const conflito=error?.code === "PT409" || error?.code === "40001";
    // O banco revalida o escopo: se a rota e a ferramenta liberaram e o RPC
    // recusou, a frase precisa dizer o mesmo que a recusa de cima — quem lê o
    // 403 é quem emitiu o token.
    const escopo = error.message.includes("attendance_scope_required") || error.message.includes("attendance_token_required");
    throw new ApiError(conflito ? 409 : error.code === "42501" ? 403 : error.code === "P0002" ? 404 : 422,
      conflito ? "conflict" : error.code === "42501" ? "forbidden" : error.code === "P0002" ? "not_found" : "validation_failed",undefined,ctx.requestId,
      conflito ? "Este compromisso mudou. Atualize os dados antes de confirmar novamente." : escopo ? RECUSA_DO_COMPARECIMENTO : error.message.includes("appointment_human_confirmation_required") ? RECUSA_DO_COMPARECIMENTO : "Não foi possível registrar o comparecimento. Confira o horário e a mensagem vinculada.");
  }
  return data as Record<string,unknown>;
}

async function alteraComRevisao(supabase:SB,ctx:HandlerCtx,id:string,revision:number,patch:Record<string,unknown>):Promise<Record<string,unknown>> {
  await guardServiceEffect();
  const execution = execucaoDoServico();
  const {data,error}=await efeitoComRecibo(supabase,ctx,"fn_appointment_change",{p_id:id,p_revision:revision,p_patch:{...patch,...(execution ? {_service_execution:execution} : {})}},200);
  // Preserve upstream PT409 and the backward-compatible 40001 conflict mapping.
  const conflito=error?.code === "PT409" || error?.code === "40001";
  if (error && falhaDoBanco(error.code)) {
    logger.error("[agenda] a alteração falhou no banco", { requestId: ctx.requestId, code: error.code ?? null, error: error.message });
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, FALHA_AO_GRAVAR);
  }
  if (error) {
    // Erro nomeado de responsáveis (teto, membro, principal, ocupação, equipe) vence o genérico.
    const nomeado = traduzErroResponsaveis(error, ctx.requestId);
    if (nomeado) throw nomeado;
  }
  if(error) throw new ApiError(conflito ? 409 : error.code === "42501" ? 403 : error.code === "P0002" ? 404 : 422,
    conflito ? "conflict" : error.code === "42501" ? "forbidden" : error.code === "P0002" ? "not_found" : "validation_failed",undefined,ctx.requestId,
    conflito ? "Este compromisso mudou. Atualize os dados antes de confirmar novamente." : error.message.includes("service_human_confirmation_required") ? "A confirmação deste serviço depende da equipe. A reserva continua aguardando." : "Não foi possível alterar este compromisso. Confira a presença, o horário e a mensagem vinculada.");
  const row = data as Record<string,unknown>;
  return row.service_occurrence_id ? reciboDoServico(row) : row;
}
