/**
 * As ferramentas de AGENDA — a IA consulta horário e (adiante) marca compromisso.
 *
 * ⚠️ FACHADA FINA. Nenhuma regra nasce aqui: o cálculo é de
 * `lib/agenda/horarios-livres.ts` e a coleta é de `lib/agenda/consulta.ts` — a
 * MESMA que `GET /api/v1/agenda/horarios-livres` usa. Duas coletas dariam à IA e
 * à tela respostas diferentes sobre o mesmo horário, e o sintoma seria a IA
 * oferecendo um horário que a tela não mostra.
 *
 * ⚠️ COMPROMISSO NÃO É RETORNO, e o catálogo tem as duas famílias com os MESMOS
 * verbos (`crm_schedule_followup` × marcar consulta). A `description` de cada
 * lado abre pelo discriminante — *a outra pessoa combinou e sabe?* e *isso ocupa
 * o tempo de alguém?* — antes de dizer o que a ferramenta faz. Contrato inteiro
 * em `cal-briefings/CONTRATO-MCP-agenda.md`.
 *
 * ⚠️ `ctx.supabase` É SERVICE ROLE e bypassa a RLS: `horariosLivresDaOrg` recebe
 * `ctx.organizationId` e filtra `organization_id` em toda query. Está escrito lá
 * dentro, e é o que separa esta chamada de um vazamento entre organizações.
 */
import { z } from "zod";
import { AMIGO_CONTEXT_REQUIRED } from "@/lib/amigo/agenda";

import {
  horariosLivresDaOrg,
  idDoTipoPorSlug,
  listaAgendamentos,
  listaTiposDeAtendimento,
  MAXIMO_DE_DIAS,
} from "@/lib/agenda/consulta";
import { rotuloDoLocal } from "@/lib/agenda/locais";
import { diaLocalISO } from "@/lib/agenda/fuso";
import { somarDias } from "@/lib/automation/gatilho-de-data-do-funil";
import { lerServico, primeiroLugarLivre, lugaresDoServico, type DadosDoServico } from "@/lib/agenda/servicos/consulta";
import { MOTIVOS_DO_SERVICO } from "@/lib/agenda/servicos/motivos";
import { rotuloLocal } from "@/lib/tempo/agora";
import {
  alterarAgendamentoHandler,
  cancelarAgendamentoHandler,
  marcarAgendamentoHandler,
  marcarComChave,
} from "@/app/api/v1/agenda/agendamentos/_handler";
import { negociosDoCompromisso } from "@/lib/agenda/negocios-do-compromisso";
import {
  podeRegistrarComparecimento,
  RECUSA_DO_COMPARECIMENTO,
} from "@/lib/agenda/comparecimento";
import type { ReservaDaChave } from "@/lib/api/idempotency";
import { ApiError, FalhaExplicada } from "@/lib/api/types";
import { SITUACOES_DO_AGENDAMENTO } from "@/lib/agenda/tipos";
import { contatoDoNegocio } from "@/lib/operacao/modelos-de-mensagem";
import type { McpContext, McpToolDefinition } from "@/lib/mcp/types";
import { falhaInterna } from "@/lib/mcp/falha-interna";
import { nomesDosAtendentesCom } from "@/lib/users/nome-do-atendente";

/** Teto do horizonte pedido — espelha o da rota, e o excesso é erro de chamada. */
const DIAS_PADRAO = 14;

/**
 * Quantos horários voltam ao modelo, e por que existe um teto.
 *
 * ⚠️ NÃO HAVIA NENHUM. Medido no formato atual, a chamada PADRÃO de 14 dias
 * devolve 177 horários — cerca de 3.600 tokens de lista, todos entrando inteiros
 * no contexto do turno; no teto de 62 dias são 788. Isso é caro e é pior que
 * caro: um modelo que recebe 177 opções escolhe mal, e a lista empurra para fora
 * do contexto o que a pessoa disse.
 *
 * A irmã `crm_list_appointments` já tinha teto (`limite`, máx. 50). Esta não —
 * a assimetria era descuido, não decisão.
 */
const HORARIOS_PADRAO = 24;
const HORARIOS_MAX = 50;

/**
 * ⚠️ CORTAR PELA CABEÇA ENVIESA. 24 horários numa grade de 30 minutos sobre um
 * expediente de 9h são um dia e meio: um pedido de "semana que vem" voltaria só
 * com amanhã, e o modelo concluiria que não há vaga na semana que vem.
 *
 * Espalhar pega os primeiros de CADA dia até o teto, o que preserva a forma da
 * janela pedida — a pessoa vê opções ao longo do período que ela citou.
 */
function espalhaPorDia(
  slots: readonly { inicio: Date; fim: Date }[],
  fuso: string,
  teto: number,
): { inicio: Date; fim: Date }[] {
  const porDia = new Map<string, { inicio: Date; fim: Date }[]>();
  for (const s of slots) {
    const dia = rotuloLocal(s.inicio, fuso).slice(0, 20);
    const lista = porDia.get(dia);
    if (lista) lista.push(s);
    else porDia.set(dia, [s]);
  }
  const escolhidos: { inicio: Date; fim: Date }[] = [];
  // Rodadas: um de cada dia por vez, na ordem em que os dias aparecem.
  for (let rodada = 0; escolhidos.length < teto; rodada += 1) {
    let achouAlgum = false;
    for (const lista of porDia.values()) {
      const s = lista[rodada];
      if (s === undefined) continue;
      achouAlgum = true;
      escolhidos.push(s);
      if (escolhidos.length >= teto) break;
    }
    if (!achouAlgum) break;
  }
  return escolhidos.sort((a, b) => a.inicio.getTime() - b.inicio.getTime());
}

/**
 * ⚠️ SEM INPUT, e o precedente é `crm_list_team_members` (`operacao.ts`). Um
 * filtro aqui só criaria como errar: o modelo passaria o nome que o paciente
 * disse ("botox") e receberia lista vazia de uma organização que atende
 * exatamente isso sob outro nome ("HOF e Botox").
 */
const tiposShape = {};

export const crmListEventTypes: McpToolDefinition<typeof tiposShape> = {
  name: "crm_list_event_types",
  description:
    "Lista o que esta organização atende — os tipos de atendimento que dá para marcar, quanto cada " +
    "um dura e como é feito. " +
    "CHAME ANTES de oferecer horário ou marcar qualquer coisa: `crm_find_free_slots` e " +
    "`crm_book_appointment` exigem `event_type_slug`, e ele tem de ser um `slug` que voltou daqui. " +
    "NUNCA invente um slug nem traduza o que a pessoa disse por conta própria: ela fala 'botox' e o " +
    "atendimento pode se chamar outra coisa — é você que faz a ponte, olhando esta lista. " +
    "Lista vazia significa que ninguém cadastrou o que a organização atende: não invente atendimento, " +
    "avise que alguém da equipe confirma. " +
    "`precisa_confirmacao: true` muda o que você diz depois de marcar — o horário fica reservado " +
    "AGUARDANDO a pessoa confirmar, não confirmado.",
  inputSchema: tiposShape,
  category: "read",
  requiresRole: "agent",
  requiresScope: "mcp:read",
  handler: async (_input, ctx) => {
    const r = await listaTiposDeAtendimento(ctx.supabase, ctx.organizationId);
    if (!r.ok) {
      return { tipos: [], motivo: r.codigo, mensagem: r.motivoParaCliente };
    }
    return {
      ...(r.provider !== "local" && r.provider ? { provider: r.provider, provider_context: r.provider_context } : {}),
      tipos: r.tipos.map((t) => ({
        // O SLUG vem primeiro, e o `id` NÃO vem: o slug existe para dar à IA um
        // handle que ela não alucina, e devolver o uuid ao lado convidaria o
        // modelo a mandá-lo onde slug é esperado.
        slug: t.slug,
        nome: t.nome,
        descricao: t.descricao,
        duracao_minutos: t.duracaoMin,
        // Traduzido: `in_person` é vocabulário de banco e o modelo repassa o que
        // recebe. `rotuloDoLocal` é o MESMO tradutor que a tela usa.
        onde: rotuloDoLocal(t.localKind, t.localDetalhes) ?? null,
        // O preço que a RECEPÇÃO cobra por este tipo, em CENTAVOS e cru: é a
        // MESMA coluna (`calendar_event_types.default_price_cents`) que a
        // comanda lê para sugerir o valor. Formatar em reais aqui faria o
        // modelo repassar o texto formatado e errar a conta em qualquer
        // reajuste; `null` é "a clínica não definiu preço", e zero seria um
        // preço — grátis — que ninguém cadastrou.
        preco_padrao_cents: t.precoPadraoCents ?? null,
        precisa_confirmacao: t.precisaConfirmacao,
        ...(t.external_provider
          ? { external_provider: t.external_provider, external_id: t.external_id, external_connection_id: t.external_connection_id }
          : {}),
        ...(t.servico ? { servico: t.servico } : {}),
      })),
    };
  },
};

const horariosLivresShape = {
  event_type_slug: z
    .string()
    .min(1)
    .describe("o identificador legível do tipo de atendimento (ex.: 'consulta-inicial')"),
  /**
   * ⚠️ O MODELO NÃO SABE QUE DIA É HOJE — medido neste repo, num turno real: pedido
   * "daqui a três dias", ele mandou a data do treino dele. Por isso o caminho
   * PADRÃO é relativo, e a data absoluta é a exceção de quem realmente a conhece.
   * Mesma decisão de `crm_schedule_followup` (`lib/mcp/tools/retencao.ts`).
   */
  dias_a_frente: z
    .number()
    .int()
    .min(1)
    .max(MAXIMO_DE_DIAS)
    // Mesma razão do `dia`: o GPT manda `null` no opcional que não usa, e a
    // recusa de validação mataria o turno antes do handler (#2889).
    .nullish()
    .describe(
      `quantos dias olhar a partir de agora (padrão ${DIAS_PADRAO}). Use ESTE campo se você não sabe a data de hoje. ` +
        `Se 'dia' também for informado, o período começa em 'dia' e cobre ESTE número de dias.`,
    ),
  /**
   * A data civil é deliberadamente diferente de um ISO com offset. O modelo sabe
   * que o cliente pediu "dia 13", mas não sabe onde começa esse dia no fuso da
   * agenda. Receber `de`/`ate` em UTC fez 13/09 terminar às 19:59 em Manaus e
   * descartou um horário das 21h que a própria ferramenta tinha oferecido.
   */
  dia: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "dia deve estar em YYYY-MM-DD")
    // `nullish` e não `optional`: modelos GPT preenchem TODO campo opcional, e
    // a forma de "não tenho esse dado" deles é `null` — não a omissão. Com
    // `.optional()` puro o zod recusa a chamada inteira antes do handler
    // ("expected string, received null") e o turno perde a consulta (#2889).
    // O handler normaliza `null` para ausência; a descrição segue dizendo o
    // formato porque é o que o modelo deve mandar quando tem a data.
    .nullish()
    .describe(
      "dia civil pedido pelo cliente, em YYYY-MM-DD. Use para uma data específica; o servidor aplica o fuso da agenda. " +
        "Sozinho, recorta a resposta nesse dia; junto com 'dias_a_frente', é o PRIMEIRO dia do período. " +
        "Em pedido aberto, OMITA este campo — não mande null nem a data de hoje.",
    ),
  owner_user_id: z.string().uuid().optional(),
  limite: z
    .number()
    .int()
    .min(1)
    .max(HORARIOS_MAX)
    .optional()
    .describe(`quantos horários no máximo (padrão ${HORARIOS_PADRAO})`),
};

/** O ramo BOM da coleta — o que as DUAS ferramentas de agenda publicam. */
type ConsultaOk = Extract<Awaited<ReturnType<typeof horariosLivresDaOrg>>, { ok: true }>;

/**
 * A faixa UTC LARGA que CONTÉM um dia civil em qualquer fuso.
 *
 * Existe como função porque as DUAS ferramentas que OLHAM a agenda precisam
 * perguntar a mesma coisa: o dia que o cliente nomeou, sem converter "13/09" em
 * meia-noite UTC e perder a noite de Manaus (é isto que `-14h/+38h` cobre).
 */
function faixaAmplaDoDia(dia: string): { de: Date; ate: Date } {
  const inicioDoDiaUtc = new Date(`${dia}T00:00:00.000Z`);
  return {
    de: new Date(inicioDoDiaUtc.getTime() - 14 * 60 * 60 * 1000),
    ate: new Date(inicioDoDiaUtc.getTime() + 38 * 60 * 60 * 1000),
  };
}

/**
 * O dia pedido JÁ PASSOU no fuso da regra? Então a resposta diz isso (#5620).
 *
 * A coleta corta tudo antes de `agora`, e um dia passado voltava `horarios: []`
 * com `publicou_horarios: true` — idêntico a agenda cheia. Num caso real o modelo
 * mandou `2026-01-09` para um "09/01" dito em dezembro e respondeu ao cliente que
 * a data estava "reservada por outro cliente". As DUAS ferramentas que olham um
 * `dia` passam por aqui: a que consulta e marca respondia "horário indisponível".
 *
 * `hoje` é o do fuso da REGRA, o mesmo em que os horários são calculados: na
 * noite de 31/12 em São Paulo o UTC já virou o ano, e o dia 31 ainda não passou.
 *
 * `ultimoDia` é o fim do PERÍODO pedido (`dia` + `dias_a_frente` − 1). Período
 * que alcança hoje é pedido legítimo: a janela já começa em `agora` e a lista
 * traz horários de verdade. Só o período INTEIRO no passado — o "09/01" com o
 * ano errado e `dias_a_frente` pequeno — leva o aviso.
 */
function avisoDeDataNoPassado(dia: string, agora: Date, fusoDaRegra: string, ultimoDia: string = dia) {
  const hoje = diaLocalISO(agora, fusoDaRegra);
  if (ultimoDia >= hoje) return null;
  // A próxima vez que esse dia/mês chega: neste ano se ainda não passou, senão no
  // seguinte. 29/02 de um ano sem ele não existe — aí não há o que sugerir.
  const anoDeHoje = Number(hoje.slice(0, 4));
  const diaMes = dia.slice(5);
  const candidato = `${anoDeHoje}-${diaMes}`;
  const proxima = candidato >= hoje ? candidato : `${anoDeHoje + 1}-${diaMes}`;
  const existe = new Date(`${proxima}T00:00:00.000Z`).toISOString().slice(0, 10) === proxima;
  const [a, m, d] = hoje.split("-");
  return {
    motivo: "data_no_passado" as const,
    hoje,
    ...(existe ? { proxima_ocorrencia: proxima } : {}),
    mensagem:
      // O período inteiro no passado consulta de `agora` em diante: a lista pode
      // vir com horários, mas nenhum é da data pedida.
      `${dia} já passou: hoje é ${d}/${m}/${a}. Nenhum horário desta resposta é de ${dia} — ` +
      "lista vazia NÃO quer dizer reservado nem lotado, e horário listado é de outra data: não diga ao cliente " +
      "que o dia está cheio nem ofereça esses horários como se fossem dele. " +
      (existe
        ? `Se ele disse só dia e mês, é a próxima vez que a data chega: consulte de novo com \`dia\` = ${proxima}.`
        : "Confirme com ele a data, com o ano."),
  };
}

/** "Seg 01/09 às 14:00" → "14:00": a hora local, na MESMA régua que o modelo fala. */
function horaLocalDoRotulo(rotulo: string): string {
  const marca = rotulo.lastIndexOf(" às ");
  return marca === -1 ? "" : rotulo.slice(marca + 4);
}

/** "9:00" e "09:00" são a mesma hora — o modelo escreve das duas formas. */
function normalizarHorario(horario: string): string {
  const [h = "", m = ""] = horario.split(":");
  return `${h.padStart(2, "0")}:${m.padStart(2, "0")}`;
}

/**
 * O que uma resposta de CONSULTA publica — usado por `crm_find_free_slots` E pela
 * ferramenta que consulta e marca numa chamada só (issue #831).
 *
 * Está aqui, e não copiado em cada handler, pela MESMA razão de a coleta ser uma
 * só: duas cópias divergem, e a divergência apareceria como a IA oferecendo um
 * horário que `quando`/`fuso_da_regra` desmentem.
 */
function payloadDeHorarios(
  consulta: ConsultaOk,
  slotsDoPeriodo: ConsultaOk["slots"],
  limite: number,
) {
  // O fuso é o DA REGRA (a jornada do atendente), nunca o da organização: é nele
  // que os horários foram calculados, e é o que esta resposta já publica.
  // Rotular com outro faria `quando` discordar de `fuso_da_regra` na mesma
  // resposta.
  const escolhidos = espalhaPorDia(slotsDoPeriodo, consulta.fusoDaRegra, limite);
  return {
    horarios: escolhidos.map((s) => ({
      /**
       * A DATA CIVIL COMPLETA do horário (#2889), no fuso da REGRA — a mesma
       * régua de `quando` e do filtro de `dia` sozinho.
       *
       * ⚠️ Não é redundância com `inicio`/`quando`, e a falta dele custou
       * caro: `inicio` é instante UTC (o modelo teria de converter para o fuso
       * da agenda antes de dizer o dia — exatamente o cálculo que ele erra) e
       * `quando` é FALA ("quinta-feira 04/09 às 14:00"), sem ano, porque se
       * repete uma vez por horário. Numa janela de 62 dias, "04/09" pode ser
       * deste ano ou do próximo; modelos GPT, que releem o payload em vez de
       * raciocinar sobre `inicio`, devolviam à pessoa um dia sem data.
       *
       * `YYYY-MM-DD` é o MESMO formato que `dia` aceita na entrada: o modelo
       * copia daqui para perguntar de novo, ou fala a data completa.
       */
      dia: diaLocalISO(s.inicio, consulta.fusoDaRegra),
      // `inicio` é o que volta em `starts_at` — copie, não reescreva.
      inicio: s.inicio.toISOString(),
      fim: s.fim.toISOString(),
      // `quando` é para FALAR com a pessoa. Um só, e do início: o fim não
      // responde pergunta nenhuma (a duração é do tipo) e dobraria o custo.
      quando: rotuloLocal(s.inicio, consulta.fusoDaRegra),
    })),
    // Sem estes dois, uma lista cortada é indistinguível de uma agenda que
    // acabou — o mesmo modo de falha que `publicou_horarios` existe para
    // evitar.
    total_de_horarios: slotsDoPeriodo.length,
    ha_mais: slotsDoPeriodo.length > escolhidos.length,
    fuso_da_regra: consulta.fusoDaRegra,
    /** false = o atendente NÃO publicou jornada. Diferente de "sem vaga" (DECISÃO 1.1). */
    publicou_horarios: consulta.publicouHorarios,
    /** true = o fuso veio do padrão, ninguém escolheu (DECISÃO 20.2). */
    fuso_suposto: consulta.fusoSuposto,
    /** Agendas externas que não estão saudáveis: o horário pode estar defasado. */
    fontes_defasadas: consulta.fontesDefasadas,
    /**
     * NENHUMA conexão viva jamais sincronizou — a lista de ocupados pode estar
     * vazia porque ninguém perguntou, não porque a agenda está livre.
     *
     * O campo existia em `ResultadoDaConsulta` desde sempre e chegava SÓ à rota
     * REST (`app/api/v1/agenda/horarios-livres`): as duas tools MCP publicavam
     * `fontes_defasadas` e engoliam este, que é o mais grave dos dois. O próprio
     * comentário que o declara (lib/agenda/consulta.ts) diz que quem mais precisa
     * dele é a IA — "um agente que o oferece MARCA por cima da cirurgia e confirma
     * ao cliente" —, e com a ferramenta conjunta da #831 isso deixou de ser uma
     * segunda decisão do modelo: virou escrita na mesma chamada.
     */
    agenda_externa_nunca_lida: consulta.agendaExternaNuncaLida,
    ...(consulta.servico ? {
      servico: {
        modo: consulta.servico.booking_mode,
        revisao: consulta.servico.revision,
        horarios: consulta.servico.availability.map((a) => ({
          inicio: a.starts_at,
          fim: a.ends_at,
          disponivel: a.available,
          motivo: a.reason,
          capacidade: a.capacity_limit,
          vagas: a.remaining_capacity,
          duracao_minutos: a.duration_minutes,
          cobertura_verificada: a.coverage_verified,
          ...(a.free_spaces && a.free_spaces.length > 0
            ? { lugares_livres: a.free_spaces.map((fs) => ({ id: fs.id, nome: fs.name })) }
            : {}),
        })),
        reserva: "nao_executada",
      },
    } : {}),
  };
}

/** A ressalva de agenda nunca sincronizada, ACRESCENTADA à mensagem da marcação. */
function comRessalvaDeAgendaNuncaLida(resultado: unknown): string {
  const original = String((resultado as { mensagem?: unknown } | null)?.mensagem ?? "").trim();
  const ressalva =
    "A agenda externa deste atendente nunca foi sincronizada, então pode haver compromisso " +
    "que não aparece aqui. Diga que separou o horário e que a equipe confirma — não afirme " +
    "que está confirmado.";
  return original.length > 0 ? `${original} ${ressalva}` : ressalva;
}

export const crmFindFreeSlots: McpToolDefinition<typeof horariosLivresShape> = {
  name: "crm_find_free_slots",
  description:
    "Mostra os horários livres de um tipo de atendimento, já considerando a jornada de trabalho " +
    "do atendente, folgas, o que ele já tem marcado e a agenda externa dele. " +
    "Use ANTES de oferecer horário ao cliente: oferecer um horário que não existe e depois voltar " +
    "atrás é pior do que demorar um instante a mais para responder. " +
    "Cada horário traz `dia` (data civil completa, AAAA-MM-DD, no fuso da agenda — use com ano ao falar), " +
    "`inicio` (o instante que você COPIA para `starts_at` de `crm_book_appointment`, sem reescrever) " +
    "e `quando` (a hora local, para falar com a pessoa). " +
    "A lista vem cortada no `limite` e espalhada ao longo do período: `total_de_horarios` diz quantos " +
    "existem e `ha_mais` avisa que sobraram — lista cortada NÃO é agenda cheia. " +
    "QUANDO: informe `dias_a_frente` (a partir de agora — ex.: 7 para a próxima semana). " +
    "Para uma data que o cliente nomeou, use `dia` em YYYY-MM-DD; o servidor aplica o fuso da agenda. " +
    "Se mandar os DOIS, o período começa em `dia` e anda `dias_a_frente` dias — `dia` recorta a um dia só quando vier sozinho. " +
    "NUNCA monte um intervalo UTC por conta própria. " +
    "Lista vazia NÃO é erro e NÃO significa que a agenda está cheia: leia `publicou_horarios`. " +
    "Se ele for false, o atendente ainda não publicou os horários dele — não invente horários e " +
    "não diga que está lotado; avise que alguém da equipe confirma. " +
    "`motivo: data_no_passado` = o `dia` já passou: nunca diga reservado; consulte `proxima_ocorrencia`. " +
    "Se `fuso_suposto` for true, o fuso da agenda não foi escolhido por ninguém, veio do padrão: " +
    "ofereça o horário pedindo confirmação em vez de afirmar. " +
    "REMARCAR — a cliente JÁ tem compromisso e pede outro dia ou hora: localize primeiro com " +
    "`crm_list_appointments` (sem `dia` para esta conversa) e, com o horário livre daqui, feche " +
    "com a pergunta de ação — \"Vou mudar sua [serviço] para [dia] às [hora] — posso aplicar?\" — " +
    "nunca \"quer confirmar?\": perguntar de novo transforma o próximo turno em confirmação de " +
    "presença. Quando ela aceitar, MOVE na MESMA resposta com `crm_reschedule_appointment` " +
    "(id do passo 1 + `inicio` copiado daqui) ANTES de falar com ela — oferecer o horário de " +
    "novo deixa a agenda no dia antigo.",
  inputSchema: horariosLivresShape,
  category: "read",
  requiresRole: "agent",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    const agora = new Date();
    // Toleramos os dois campos juntos sem recusa silenciosa (#1436). Com os dois,
    // o período COMEÇA em `dia` e anda `dias_a_frente` dias (#2889).
    //
    // O caso da issue: modelos tipo GPT (OpenRouter) mandaram `dia = HOJE` junto
    // com `dias_a_frente` (auditoria `mcp.tool_called`), e a precedência do dia
    // colapsava a janela em HOJE só — resposta VAZIA, e o agente repetia a
    // chamada até desistir. Ignorar o `dia` também não serve: "tem vaga dia 05?"
    // com `dias_a_frente` pequeno não alcançaria o dia 05. `dia` SOZINHO segue
    // recortando naquele dia civil — o caminho de "o cliente pediu dia 13".

    // A faixa larga contém o dia civil em QUALQUER fuso. Depois de a coleta
    // revelar o fuso da regra, filtramos pelo mesmo dia local. Assim a IA não
    // converte "13/09" em meia-noite UTC e não perde a noite de Manaus.
    //
    // A aritmética é a de `faixaAmplaDoDia`, e é ELA que roda aqui: o helper
    // nasceu declarando que existe porque "as DUAS ferramentas que OLHAM a
    // agenda precisam perguntar a mesma coisa" e ficou com um chamador só,
    // enquanto esta cópia seguia inline — duas fontes para a mesma janela, que
    // divergem no primeiro ajuste.
    const DIA_MS = 86_400_000;
    // `null` (o jeito do GPT de dizer "não tenho esse dado") é ausência, não
    // valor: normalizado UMA vez aqui, para nenhum ramo abaixo comparar com
    // `undefined` e deixar o `null` seguir para `faixaAmplaDoDia` (#2889).
    const diaPedido = input.dia ?? undefined;
    const diasAFrente = input.dias_a_frente ?? undefined;
    const comPeriodo = diasAFrente !== undefined;
    const janela = diaPedido === undefined ? null : faixaAmplaDoDia(diaPedido);
    let de = agora;
    let ate = new Date(agora.getTime() + (diasAFrente ?? DIAS_PADRAO) * DIA_MS);
    if (janela !== null && !comPeriodo) {
      de = janela.de;
      ate = janela.ate;
    } else if (janela !== null && diasAFrente !== undefined) {
      // Começa no dia pedido (nunca antes de agora) e cobre `dias_a_frente` dias
      // CIVIS inteiros a partir dele: o fim da faixa larga do dia mais N−1 dias.
      // O `max` com `de + N` só pesa quando `dia` é hoje e `agora` já passou dele.
      de = new Date(Math.max(janela.de.getTime(), agora.getTime()));
      ate = new Date(
        Math.max(de.getTime() + diasAFrente * DIA_MS, janela.ate.getTime() + (diasAFrente - 1) * DIA_MS),
      );
    }

    const consulta = await horariosLivresDaOrg(ctx.supabase, ctx.organizationId, {
      eventTypeSlug: input.event_type_slug,
      ownerUserId: input.owner_user_id ?? null,
      de,
      ate,
      agora,
    });

    // Recusa de NEGÓCIO volta como RESPOSTA, nunca exceção: exceção mata o turno
    // e o assistente emudece na frente do cliente (`repo-mcp.md` §7.5).
    if (!consulta.ok) {
      return {
        horarios: [],
        motivo: consulta.codigo,
        ...(consulta.provider ? { provider: consulta.provider, provider_context: consulta.provider_context } : {}),
        // A face do CLIENTE, nunca a do operador: `motivoParaOperador` nomeia
        // campo e pessoa, e o modelo repassa o que recebe (DECISÃO 20).
        mensagem: consulta.motivoParaCliente,
      };
    }

    // O fuso é o DA REGRA (a jornada do atendente), nunca o da organização: é
    // nele que os horários foram calculados, e é o que esta resposta já publica.
    // Rotular com outro faria `quando` discordar de `fuso_da_regra` na mesma
    // resposta.
    // `dia` sozinho recorta naquele dia local; com `dias_a_frente`, recorta só o
    // que vem ANTES dele (a faixa larga alcança a véspera em fusos a leste).
    // YYYY-MM-DD compara como string na ordem do calendário.
    const slotsDoPeriodo =
      diaPedido === undefined
        ? consulta.slots
        : consulta.slots.filter((s) => {
            const local = diaLocalISO(s.inicio, consulta.fusoDaRegra);
            return comPeriodo ? local >= diaPedido : local === diaPedido;
          });
    // Aditivo: quem pede data válida recebe exatamente o que recebia.
    const passado =
      diaPedido === undefined
        ? null
        : avisoDeDataNoPassado(
            diaPedido,
            agora,
            consulta.fusoDaRegra,
            diasAFrente === undefined ? diaPedido : somarDias(diaPedido, diasAFrente - 1),
          );
    return {
      ...payloadDeHorarios(consulta, slotsDoPeriodo, input.limite ?? HORARIOS_PADRAO),
      ...(passado ?? {}),
    };
  },
};


const listarShape = {
  // As duas descrições existem porque o modelo escolhia entre os dois campos no
  // escuro — nenhum tinha `.describe()`, e a única pista era o nome do campo no
  // contexto do turno, que chama o CONTATO de `lead_id`. (issue #509)
  contact_id: z
    .string()
    .uuid()
    .optional()
    .describe(
      "o id da PESSOA (o contato da conversa). É este que você quer na quase totalidade dos " +
        "casos: o campo `lead_id` do contexto do turno carrega justamente o id do contato, " +
        "então passe aquele valor AQUI.",
    ),
  lead_id: z
    .string()
    .uuid()
    .optional()
    .describe(
      "o id do NEGÓCIO no funil (a oportunidade), não o da pessoa. Só use quando estiver " +
        "consultando os compromissos vinculados a um negócio específico.",
    ),
  dia: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe(
      "um dia civil, no formato AAAA-MM-DD, contado NO FUSO DA ORGANIZAÇÃO — 22h de São Paulo " +
        "é daquele dia. Para um recorte com hora exata, prefira `de` + `ate`.",
    ),
  /**
   * ⚠️ `de`/`ate` são INSTANTES, e é isso que resolve o fuso na origem: quem
   * chama calcula os limites no fuso em que está olhando e manda o instante,
   * sem o servidor precisar adivinhar. Mesma escolha do `GET` da grade
   * (`app/api/v1/agenda/agendamentos/route.ts`) — duas portas, uma régua.
   */
  de: z
    .string()
    .datetime({ offset: true })
    .optional()
    .describe(
      "início do PERÍODO, como instante ISO com fuso (ex.: 2026-09-01T00:00:00-03:00). Com " +
        "`ate`, lista a agenda INTEIRA da organização no intervalo — nenhum outro recorte é " +
        "preciso. Os dois vêm juntos; a janela aceita no máximo " +
        `${MAXIMO_DE_DIAS} dias.`,
    ),
  ate: z
    .string()
    .datetime({ offset: true })
    .optional()
    .describe(
      `fim do PERÍODO, como instante ISO com fuso. Vem sempre junto com \`de\`, e a janela ` +
        `aceita no máximo ${MAXIMO_DE_DIAS} dias — mais que isso é recusado.`,
    ),
  depois_de: z
    .string()
    .optional()
    .describe(
      "cursor da PRÓXIMA página: é o valor de `proximo` da resposta anterior, passado como " +
        "está. Só use quando `proximo` vier preenchido; sem cursor, a leitura começa do início.",
    ),
  owner_user_id: z.string().uuid().optional(),
  /**
   * ⚠️ A constante, NUNCA os literais. `SITUACOES_DO_AGENDAMENTO` é a fonte
   * (`lib/agenda/tipos.ts`), e o invariante `vocabulario-banco-x-typescript` existe
   * para impedir a terceira lista. Escrevi `scheduled|done|cancelled` no contrato antes
   * de ler a fonte, e estava errado nos três.
   */
  situacao: z.enum(SITUACOES_DO_AGENDAMENTO).optional(),
  limite: z.number().int().min(1).max(50).optional(),
};

export const crmListAppointments: McpToolDefinition<typeof listarShape> = {
  name: "crm_list_appointments",
  description:
    "Lista os compromissos com HORA MARCADA de um cliente, de um dia da equipe ou de um " +
    "PERÍODO, com a situação de cada um. Informe pelo menos um recorte: contact_id, lead_id, " +
    "dia, owner_user_id ou o PAR de+ate — sem recorte a chamada é recusada. O par de+ate é o " +
    "único que dispensa os outros: com os dois informados a listagem cobre a agenda INTEIRA da " +
    `organização no intervalo, em janelas de até ${MAXIMO_DE_DIAS} dias (uma semana por chamada ` +
    "é o que um calendário desenha). A paginação é pelo cursor: quando a resposta trouxer " +
    "`proximo` preenchido, chame de novo passando-o em `depois_de` até ele vir `null`. " +
    "NÃO CONFUNDA COM `crm_list_followups`, que lista os RETORNOS — as vezes em que nós " +
    "decidimos voltar a falar, sem nada combinado com o cliente. Aqui é o que foi combinado " +
    "COM ele e ocupa o tempo de um atendente. O mesmo cliente pode ter os dois. " +
    "USE ANTES DE MARCAR e antes de cobrar: cliente que já tem consulta marcada não deve " +
    "receber oferta de horário como se não tivesse, nem ser cobrado como se estivesse parado." +
    " Em conversa de atendimento, lista apenas os compromissos do contato desta conversa." +
    " Na REMARCAR esta lista é o passo 1, NÃO o fim do turno: siga na mesma resposta com " +
    "`crm_find_free_slots` do dia pedido e `crm_reschedule_appointment`, e SÓ ENTÃO responda à " +
    "cliente — parar aqui com uma mensagem (\"tenho horário, quer confirmar?\") deixa a agenda " +
    "no dia antigo com a conversa parecendo resolvida.",
  inputSchema: listarShape,
  category: "read",
  requiresRole: "agent",
  requiresScope: "mcp:read",
  camposDeFiltro: ["contact_id", "lead_id", "owner_user_id"],
  handler: async (input, ctx) => {
    // ── A AGENDA, DURANTE UM TURNO, É A DO CONTATO DESTA CONVERSA ───────────
    //
    // Com `ctx.contatoDoTurno` (contexto de confiança do runtime), o contato é
    // forçado na consulta — `dia`, `owner_user_id` e `de+ate` seguem valendo,
    // mas só dentro dele. `contact_id` de outro e `lead_id` cujo dono não é o
    // do turno (inexistente e sem contato inclusive) caem na MESMA recusa.
    // `lead_id` igual ao contato do turno é a confusão contato × negócio que o
    // runtime não conseguiu traduzir: o contato já cobre a pergunta. Sem
    // contato do turno (integrador, pessoa), nada muda.
    const doTurno = ctx.contatoDoTurno;
    const leadId = doTurno && input.lead_id === doTurno ? undefined : input.lead_id;
    if (doTurno) {
      const foraDoTurno =
        (input.contact_id !== undefined && input.contact_id !== doTurno) ||
        (leadId !== undefined &&
          (await contatoDoNegocio(
            { supabase: ctx.supabase, organizationId: ctx.organizationId, actor: ctx.actor, requestId: ctx.requestId },
            leadId,
          )) !== doTurno);
      if (foraDoTurno) {
        return {
          permitido: false,
          motivo: "fora_da_conversa",
          mensagem:
            "esta conversa é com outra pessoa — os compromissos de quem não é este cliente não são " +
            "seus para ver; siga a conversa com quem está falando.",
        };
      }
    }
    const r = await listaAgendamentos(ctx.supabase, ctx.organizationId, {
      contactId: doTurno ?? input.contact_id ?? null,
      leadId: leadId ?? null,
      dia: input.dia ?? null,
      ownerUserId: input.owner_user_id ?? null,
      situacao: input.situacao ?? null,
      // O PERÍODO e o CURSOR passam inteiros — quem define teto, fuso e
      // continuidade é a regra, não a porta (issue #1744).
      de: input.de ?? null,
      ate: input.ate ?? null,
      depoisDe: input.depois_de ?? null,
      // O vínculo com o negócio É parte do que um calendário mostra, então esta
      // porta paga a consulta extra que a grade da tela não paga.
      comLeadIds: true,
      limite: input.limite ?? 20,
    });

    // Recusa de negócio é RESPOSTA, e a face que sai é a do CLIENTE (DECISÃO 20).
    if (!r.ok) {
      return { compromissos: [], motivo: r.codigo, mensagem: r.motivoParaCliente };
    }

    // O NOME DO RESPONSÁVEL segue a mesma regra de exposição de #1528: sai pelo
    // helper (`lib/users/nome-do-atendente.ts`), que devolve SÓ o `full_name` — nunca
    // e-mail, telefone ou o `user_metadata` inteiro — e é não-crítico: falha de
    // lookup devolve `null`, não derruba a leitura. Montar nome à mão aqui seria
    // uma segunda fonte de verdade sobre quem é uma pessoa.
    const nomes = await nomesDosAtendentesCom(
      ctx.supabase,
      ctx.organizationId,
      r.agendamentos.map((a) => a.donoId),
    );

    return {
      compromissos: r.agendamentos.map((a) => ({
        id: a.id,
        titulo: a.titulo,
        inicio: a.iniciaEm,
        fim: a.terminaEm,
        fuso: a.fuso,
        quando: rotuloLocal(new Date(a.iniciaEm), a.fuso),
        fim_quando: rotuloLocal(new Date(a.terminaEm), a.fuso),
        situacao: a.situacao,
        ...(a.authority && a.authority !== "local"
          ? { authority: a.authority, external_status: a.external_status, external_connection_id: a.external_connection_id }
          : {}),
        meet_state: a.meetingState,
        meeting_url: a.meetingState === "ready" ? a.meetingUrl : null,
        // O RÓTULO DO CONTATO nunca é montado aqui: vem de `nomeDoContato` por
        // `contatoDoEmbed` (`lib/contacts/rotulo-do-contato.ts`), a mesma decisão
        // de nome que a tela do produto usa.
        // `contato_id`/`atendente_id` ficam AO LADO dos objetos: são a forma que
        // esta ferramenta devolvia antes da #1744, e um integrador que já as lê
        // não pode passar a receber `undefined` em silêncio.
        contato_id: a.contatoId,
        atendente_id: a.donoId,
        contato: { id: a.contatoId, nome: a.contatoNome },
        atendente: {
          id: a.donoId,
          nome: a.donoId ? (nomes.get(a.donoId) ?? null) : null,
        },
        tipo: a.tipo ?? null,
        local: a.local ?? { tipo: null, descricao: null },
        lead_ids: a.leadIds ?? [],
      })),
      proximo: r.proximo ?? null,
    };
  },
};


// ─────────────────────────────────────────────────────────────────────────────
// AS ESCRITAS
//
// ⚠️ OS HANDLERS LANÇAM `ApiError`, E EXCEÇÃO MATA O TURNO. Numa rota HTTP isso é
// certo — o wrapper traduz em status. Numa ferramenta MCP não: exceção sobe pela
// ponte e o assistente EMUDECE na frente do cliente, no meio de uma conversa sobre
// marcar consulta. Por isso toda escrita aqui captura e devolve `{ motivo, mensagem }`,
// que é a regra do repo para limite de negócio (`pesquisa/repo-mcp.md` §7.5).
//
// A tradução é por CÓDIGO, e o texto é a face do CLIENTE: o `message` do ApiError é
// escrito para o operador e pode nomear campo e pessoa (DECISÃO 20).
// ─────────────────────────────────────────────────────────────────────────────

/** O que o modelo ouve em cada recusa — e cada uma diz o que FAZER, não só o que não deu. */
const ENSINO_POR_CODIGO: Record<string, string> = {
  agenda_horario_indisponivel:
    "esse horário acabou de ficar indisponível. Chame `crm_find_free_slots` de novo e ofereça um dos horários que voltarem.",
  agenda_fora_da_jornada:
    "esse horário está fora do expediente do atendente. Chame `crm_find_free_slots` e ofereça um dos que ele devolver — não insista no horário pedido.",
  agenda_tipo_desativado:
    "esse tipo de atendimento não está sendo agendado agora. Pergunte que outro atendimento serve, ou avise que alguém da equipe confirma.",
  agenda_sem_responsavel:
    "esse atendimento ainda não tem responsável definido. Não invente horários: avise que alguém da equipe confirma.",
  agenda_disponibilidade_invalida:
    "não consigo ler a agenda desse atendente agora. Não ofereça horários e não diga que está sem vaga — avise que alguém da equipe confirma.",
  agenda_autoridade_externa:
    "esse compromisso é gerido em outro sistema da equipe e não se muda por aqui. Não tente de novo: avise que alguém da equipe confirma.",
  agenda_tipo_de_sistema_externo:
    "esse atendimento é marcado pela equipe em outro sistema. Não ofereça horários: avise que alguém da equipe confirma.",
  agenda_ja_cancelado:
    "esse compromisso já estava desmarcado. Não é erro: siga sem desmarcar de novo.",
  agenda_ainda_nao_aconteceu:
    "esse compromisso ainda não começou, então não há desfecho a registrar. Se a pessoa avisou que " +
    "não vem, use `crm_cancel_appointment`; se ela quer outro dia, `crm_reschedule_appointment`.",
  not_found: "não encontrei esse compromisso nesta empresa: ele não existe ou é de outra organização. Confirme com `crm_list_appointments` antes de tentar de novo.",
  internal_error: "não consegui completar agora. Avise que alguém da equipe confirma, e não repita a tentativa.",
  idempotency_conflict:
    "essa chave de idempotência já foi usada com outro pedido, e nada mudou. Para um pedido novo, use uma chave nova.",
  idempotency_in_progress:
    "o mesmo pedido, com essa chave, ainda está em curso. Nada foi feito de novo; tente outra vez em instantes, com a mesma chave.",
};

/**
 * Captura o `ApiError` do handler e devolve recusa de NEGÓCIO, nunca exceção.
 *
 * De status 500 ou maior, a mensagem do erro vai ao log por `falhaInterna`, com
 * o nome da ferramenta em `onde`, e a resposta soma ao ensino do código o
 * `request_id`. O ensino vem primeiro porque o agente de voz
 * (`workers/voice-agent/agenda-da-voz.ts`) repassa só as duas primeiras frases
 * da mensagem. `FalhaExplicada` sai com a própria mensagem.
 */
async function semDerrubarOTurno<T>(
  ctx: McpContext,
  ferramenta: string,
  chave: string,
  fn: () => Promise<T>,
): Promise<T | { [k: string]: unknown; motivo: string; mensagem: string }> {
  try {
    return await fn();
  } catch (e) {
    if (!(e instanceof ApiError)) throw e; // infra sobe: não é limite de negócio.
    // A recusa que a própria ferramenta escreveu (`recusar`) já é a resposta.
    if (e.details?.resposta !== undefined) return e.details.resposta as { motivo: string; mensagem: string };
    let mensagem =
      (e.code === "agenda_amigo_context_required"
        ? AMIGO_CONTEXT_REQUIRED
        : e.code === "agenda_amigo_unconfirmed"
          ? "A operação no Amigo precisa de conferência humana. Não confirme a marcação ao paciente nem repita: avise que a equipe confere."
          : ENSINO_POR_CODIGO[e.code]) ??
      "não consegui completar agora. Avise que alguém da equipe confirma o horário.";
    if (e instanceof FalhaExplicada) mensagem = e.message;
    else if (e.status >= 500) {
      falhaInterna(ctx, ferramenta, e);
      mensagem +=
        ` Daqui não dá para saber se algo foi gravado. Para investigar, informe o request_id ${ctx.requestId} ` +
        `a quem administra a instalação (o detalhe fica no log do servidor).`;
    }
    return {
      [chave]: false,
      motivo: e.code,
      ...(e.code === "agenda_amigo_unconfirmed"
        ? {
            resultado_incerto: true,
            ...(typeof e.details?.operation_id === "string" ? { operation_id: e.details.operation_id } : {}),
            provider: "amigo",
          }
        : {}),
      mensagem,
    };
  }
}

/**
 * A recusa que a ferramenta decide DENTRO da operação com chave: sai como exceção
 * para a chave não guardar "marcado", e `semDerrubarOTurno` a devolve como veio.
 */
function recusar(ctx: McpContext, resposta: { motivo: string; mensagem?: unknown; [k: string]: unknown }): never {
  throw new ApiError(409, resposta.motivo, { resposta }, ctx.requestId);
}

/**
 * Quem pode entrar no convite do Google pela mão do agente: só quem é USUÁRIO
 * ATIVO desta organização (decisão do mantenedor no #2077, issue #2062).
 *
 * O agente escreve o que o cliente dita. Um e-mail de cliente ou de terceiro no
 * convite faria o Google mandar, em nome do negócio, um convite a quem o
 * negócio nunca escolheu. O caso que a issue pede — o consultor que conduz a
 * reunião — é sempre alguém da equipe. (Convidado externo com confirmação
 * humana ficou como pedido futuro.)
 *
 * A conferência é contra os membros da organização do TURNO
 * (`ctx.organizationId`), nunca do input, e nunca olha outras organizações: a
 * recusa é a mesma para e-mail desconhecido e para membro de outra empresa.
 */
const DESCRICAO_DO_CONVIDADO =
  "e-mail de alguém DA EQUIPE (usuário desta empresa) que também participa do compromisso — por " +
  "exemplo, o consultor que conduz a reunião. E-mail de cliente ou de terceiro é RECUSADO: o contato " +
  "atendido já entra no convite pelo e-mail da ficha, quando ele existe.";

async function convidadoEhDaEquipe(ctx: McpContext, email: string): Promise<boolean> {
  const { data, error } = await ctx.supabase
    .from("user_organizations")
    .select("user_id")
    .eq("organization_id", ctx.organizationId)
    .is("revoked_at", null);
  if (error) throw new FalhaExplicada(500, "internal_error", undefined, ctx.requestId, falhaInterna(ctx, "crm_book_appointment.convidado", error));
  const alvo = email.trim().toLowerCase();
  // ponytail: uma leitura de auth por membro; equipe de self-host é pequena. Se
  // crescer, troque por uma função que cruze `auth.users` no banco.
  const emails = await Promise.all(
    ((data ?? []) as Array<{ user_id: string }>).map(async (m) => {
      const r = await ctx.supabase.auth.admin.getUserById(m.user_id);
      if (r.error) throw new FalhaExplicada(500, "internal_error", undefined, ctx.requestId, falhaInterna(ctx, "crm_book_appointment.convidado", r.error));
      return r.data.user?.email?.trim().toLowerCase();
    }),
  );
  return emails.includes(alvo);
}

/** A escrita conserva seus instantes; a IA recebe também a hora de parede. */
function compromissoComHorarioLocal(r: Record<string, unknown>): Record<string, unknown> {
  if (typeof r.starts_at !== "string" || typeof r.time_zone !== "string") return r;
  return {
    ...r,
    quando: rotuloLocal(new Date(r.starts_at), r.time_zone),
    ...(typeof r.ends_at === "string"
      ? { fim_quando: rotuloLocal(new Date(r.ends_at), r.time_zone) }
      : {}),
  };
}

const marcarShape = {
  event_type_slug: z.string().min(1).describe("o identificador legível do tipo de atendimento"),
  starts_at: z.string().datetime({ offset: true }).describe("o instante exato do início, vindo de `crm_find_free_slots`"),
  contact_id: z.string().uuid().describe("quem vai ser atendido"),
  owner_user_id: z.string().uuid().optional(),
  participant_name: z.string().trim().min(1).max(120).optional().describe("Nome da pessoa atendida, quando é diferente do contato responsável. Não invente."),
  participants: z.array(z.string().trim().min(1).max(120)).min(1).max(20).optional().describe("Pessoas expressamente solicitadas para o mesmo serviço e horário. Reserva o grupo inteiro ou recusa sem criar parte dele."),
  expected_service_revision: z.number().int().positive().optional().describe("Revisão que voltou da consulta de serviço."),
  title: z.string().min(1).max(200).optional(),
  notes: z
    .string()
    .max(2000)
    .optional()
    .describe("anotação INTERNA da equipe. Não aparece no calendário do cliente."),
  description: z
    .string()
    .max(2000)
    .optional()
    .describe("observação visível no calendário (descrição do compromisso)"),
  location_details: z
    .string()
    .max(300)
    .optional()
    .describe("endereço ou local DESTE compromisso. Vazio apaga o que o tipo sugeriu."),
  guest_email: z
    .string()
    .email()
    .max(320)
    .optional()
    .describe(DESCRICAO_DO_CONVIDADO),
  space_id: z
    .string()
    .uuid()
    .optional()
    .describe(
      "sala/mesa de lugares_livres; omita para escolher uma livre",
    ),
};

export const crmBookAppointment: McpToolDefinition<typeof marcarShape> = {
  name: "crm_book_appointment",
  description:
    "Marca um compromisso com HORA COMBINADA entre o cliente e um atendente — consulta, sessão, " +
    "visita, reunião. Use quando o cliente ESCOLHEU um horário e vai comparecer: isto reserva o " +
    "tempo de uma pessoa da equipe, e o cliente conta com ele. No atendimento atual, marcar Google Meet também agenda a entrega do link nesta conversa quando ficar pronto. " +
    "NÃO use para 'voltar a falar com o cliente depois' — isso é retorno, e a ferramenta é " +
    "a de agendar retorno. A diferença: aqui as DUAS partes combinaram e alguém vai esperar; " +
    "lá é decisão interna nossa e o cliente não sabe de nada. " +
    "⚠️ NÃO é para REMARCAR: se a cliente JÁ tem um compromisso marcado e pede outro dia ou " +
    "hora, isso é `crm_reschedule_appointment` — aqui nasce um SEGUNDO compromisso e o antigo " +
    "fica no lugar, com dois avisos contraditórios. Localize o id do compromisso com " +
    "`crm_list_appointments` (sem `dia`) antes de mover. " +
    "Chame `crm_find_free_slots` ANTES e use um `starts_at` que veio de lá — marcar em horário que " +
    "não está livre é recusado, e a recusa manda você consultar de novo. " +
    "⚠️ Alguns atendimentos exigem que uma pessoa da equipe aprove: nesses, o horário fica " +
    "RESERVADO e o retorno traz `aguarda_confirmacao: true`. Quando vier assim, NÃO diga que está " +
    "confirmado — diga que separou o horário e que a equipe confirma.",
  inputSchema: marcarShape,
  category: "write",
  requiresRole: "ai_operator",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => marcarPelaFerramenta(ctx, input, async () => ({ args: input }), () => input),
};

type ArgsDeMarcar = z.infer<z.ZodObject<typeof marcarShape>>;

/** O que o handler recebe: o hash da versão anterior era deste corpo, e `corpoDaVersaoAnterior` o refaz. */
function corpoDaMarcacao(tipoId: string, input: ArgsDeMarcar, spaceId: string | undefined) {
  return {
    event_type_id: tipoId,
    starts_at: input.starts_at,
    contact_id: input.contact_id,
    ...(input.owner_user_id ? { owner_user_id: input.owner_user_id } : {}),
    ...(input.title ? { title: input.title } : {}),
    ...(input.notes ? { notes: input.notes } : {}),
    ...(input.description ? { description: input.description } : {}),
    ...(input.location_details !== undefined ? { location_details: input.location_details } : {}),
    ...(input.guest_email !== undefined ? { guest_email: input.guest_email } : {}),
    ...(input.participant_name !== undefined ? { participant_name: input.participant_name } : {}),
    ...(input.participants !== undefined ? { participants: input.participants } : {}),
    ...(input.expected_service_revision !== undefined ? { expected_service_revision: input.expected_service_revision } : {}),
    ...(spaceId !== undefined ? { space_id: spaceId } : {}),
  };
}

/**
 * O caminho de MARCAÇÃO das duas ferramentas: a que recebe o instante
 * (`crm_book_appointment`) e a que consulta E marca (`crm_find_and_book_appointment`,
 * issue #831). Um só, porque a mesma marcação em dois lugares divergiria na
 * primeira mudança.
 *
 * Com chave, `pedido` é o que foi pedido, e tudo o que depende do estado da agenda
 * (`escolherHorario`, o tipo, o convidado, a sala) roda DEPOIS de a chave ser
 * conferida e reservada: ver `marcarComChave`.
 */
async function marcarPelaFerramenta(
  ctx: McpContext,
  pedido: { event_type_slug: string },
  escolherHorario: () => Promise<{ args: ArgsDeMarcar; agendaExternaNuncaLida?: boolean }>,
  horarioDaVersaoAnterior: (recibo: Record<string, unknown>) => ArgsDeMarcar | null,
) {
  return semDerrubarOTurno(ctx, "crm_book_appointment", "marcado", async () => {
    const visto: { servico?: DadosDoServico | null } = {};
    const handlerCtx = {
      organization_id: ctx.organizationId,
      actor: ctx.actor,
      // O domínio do Amigo lê o papel; ele vem do contexto autenticado do MCP,
      // nunca dos argumentos.
      amigoRole: ctx.role,
      amigoAgentExecution: Boolean(ctx.contatoDoTurno),
      amigoAgentToolIds: ctx.amigoAgentToolIds,
      requestId: ctx.requestId,
      meetingBooking: ctx.meetingBooking,
      ...(ctx.idempotencyKey !== undefined ? { idempotencyKey: ctx.idempotencyKey } : {}),
      ...(ctx.protocolo !== undefined ? { recusaEncerraAChave: true } : {}),
      ...(ctx.sourceJobId !== undefined ? { sourceJobId: ctx.sourceJobId } : {}),
    };
    const executar = async (reserva?: ReservaDaChave) => {
      const { args: input, agendaExternaNuncaLida } = await escolherHorario();
      // Vai com o recibo: a repetição não olha a agenda, e tem de dizer o que valia quando marcou.
      const anexo = agendaExternaNuncaLida === undefined ? {} : { agenda_externa_nunca_lida: agendaExternaNuncaLida };
      if (reserva) reserva.anexo = anexo;
      const tipo = await idDoTipoPorSlug(ctx.supabase, ctx.organizationId, input.event_type_slug);
      if (!tipo) {
        recusar(ctx, {
          marcado: false,
          motivo: "tipo_desconhecido",
          mensagem: `não existe atendimento chamado "${input.event_type_slug}". Pergunte que tipo de atendimento a pessoa quer.`,
        });
      }
      if (input.guest_email !== undefined && !(await convidadoEhDaEquipe(ctx, input.guest_email))) {
        recusar(ctx, {
          marcado: false,
          motivo: "convidado_fora_da_equipe",
          mensagem:
            "NADA foi marcado: o convite só pode incluir e-mail de alguém da equipe desta empresa. " +
            "Marque de novo SEM `guest_email` e, se a pessoa quer outro participante, diga que a " +
            "equipe inclui no convite.",
        });
      }
      // Sem space_id e o serviço tem lugar (e está habilitado): escolhe uma sala livre.
      // Não grava se nenhuma estiver livre. Só lê `lerServico` quando o tipo é
      // service_enabled — um tipo comum não passa pelo `parse` estrito de
      // `lerServico` e não deve derrubar a marcação de consultas sem sala.
      let spaceId = input.space_id;
      if (tipo.servicoLigado && !spaceId) {
        visto.servico = await lerServico(ctx.supabase, ctx.organizationId, tipo.id);
        if (visto.servico && lugaresDoServico(visto.servico).length > 0) {
          const { livre, motivo: motivoSemLugar } = await primeiroLugarLivre(
            ctx.supabase, ctx.organizationId, visto.servico, input.starts_at, input.owner_user_id ?? null,
            input.participants?.length ?? undefined,
          );
          if (!livre) {
            // O motivo real do horário (fora da programação, bloqueio...), não "lugar ocupado" fixo.
            const motivo = motivoSemLugar ?? "space_capacity_reached";
            recusar(ctx, {
              marcado: false,
              motivo,
              mensagem: `${MOTIVOS_DO_SERVICO[motivo] ?? "Horário indisponível."} Consulte os horários de novo.`,
            });
          }
          spaceId = livre.id;
        }
      }
      const marcada = await marcarAgendamentoHandler(
        ctx.supabase,
        { ...handlerCtx, ...(reserva ? { reserva } : {}) },
        corpoDaMarcacao(tipo.id, input, spaceId),
      );
      return { ...marcada, ...anexo };
    };
    // O campo falta no recibo gravado por versão anterior: aí não se sabe, e nada é afirmado.
    const { agenda_externa_nunca_lida: agendaExternaNuncaLida, ...r }: Record<string, unknown> =
      ctx.idempotencyKey === undefined
        ? await executar()
        : await marcarComChave(ctx.supabase, handlerCtx, {
            chave: ctx.idempotencyKey,
            pedido,
            executar,
            // ponytail: só serve aos recibos gravados antes desta mudança, que vencem em
            // 24 h. Sai quando nenhuma instalação atualizar mais a partir de lá.
            corpoDaVersaoAnterior: async (recibo) => {
              const input = horarioDaVersaoAnterior(recibo);
              const tipo = input && (await idDoTipoPorSlug(ctx.supabase, ctx.organizationId, input.event_type_slug));
              if (!input || !tipo) return null;
              const sala = typeof recibo.service_space_id === "string" ? recibo.service_space_id : undefined;
              return corpoDaMarcacao(tipo.id, input, input.space_id ?? sala);
            },
          });
    /**
     * ⚠️ MARCADO NÃO É CONFIRMADO, e o modelo precisa ouvir isso em voz alta.
     *
     * Um tipo com `requires_confirmation` nasce `pending`: o horário fica
     * RESERVADO (some da lista de livres, e outra marcação no mesmo horário é
     * recusada), mas alguém da equipe ainda precisa dizer sim. É o arranjo de
     * quem quer que uma pessoa aprove cada atendimento.
     *
     * Até aqui, a única pista disso era `status: "pending"` enterrado dentro
     * de `compromisso` — enquanto a descrição desta tool diz "o cliente conta
     * com ele" e o bloco de sistema da agenda manda o modelo dizer que está
     * confirmado depois de marcar. O produto ENSINAVA o modelo a afirmar
     * "está marcado!" num compromisso que ainda podia ser recusado, e o
     * cliente ouviria uma confirmação que ninguém deu.
     *
     * Os dois "pending" deste retorno são coisas diferentes e coincidem no
     * nome: `status` é o do compromisso, `meeting_state` é o do link do Meet.
     * Por isso as mensagens são separadas e nomeadas.
     */
    const aguardaConfirmacao = r.status === "pending";
    const avisos = [
      aguardaConfirmacao
        ? (r.service_booking_mode && r.service_booking_mode !== "individual" ? "A pessoa ficou RESERVADA neste serviço — mas " : "O horário ficou RESERVADO para esta pessoa, e ninguém mais consegue pegá-lo — mas ") +
          "ainda NÃO está confirmado: alguém da equipe precisa aprovar. Não diga que está " +
          "confirmado, marcado ou garantido. Diga que o horário foi separado e que a equipe " +
          "confirma."
        : null,
      r.meeting_state === "pending"
        ? "O link ainda está sendo criado. Não invente um link nem afirme que ele já foi enviado."
        : null,
    ].filter(Boolean);
    if (r.service_occurrence_id) avisos.push("A reserva CRM e a publicação Google são estados separados. Use o estado google_publication do recibo; não afirme publicação ou comunicação que ainda não foi comprovada.");

    // O nome do lugar vem do service_space_id do recibo, resolvido contra
    // lugaresDoServico(service). O recibo não tem space_name.
    let lugarNome: string | null = null;
    if (r.service_space_id) {
      if (!visto.servico) {
        const tipo = await idDoTipoPorSlug(ctx.supabase, ctx.organizationId, pedido.event_type_slug);
        if (tipo?.servicoLigado) visto.servico = await lerServico(ctx.supabase, ctx.organizationId, tipo.id);
      }
      lugarNome = visto.servico ? (lugaresDoServico(visto.servico).find((l) => l.id === r.service_space_id)?.name ?? null) : null;
    }
    return {
      marcado: r.service_occurrence_id ? r.status === "pending" || r.status === "confirmed" : true,
      compromisso: compromissoComHorarioLocal(r),
      // Campo próprio, além da mensagem: um booleano no topo é o que o modelo
      // enxerga sem precisar interpretar prosa.
      aguarda_confirmacao: aguardaConfirmacao,
      ...(lugarNome ? { lugar: lugarNome } : {}),
      ...(typeof agendaExternaNuncaLida === "boolean" ? { agenda_externa_nunca_lida: agendaExternaNuncaLida } : {}),
      ...(avisos.length > 0 ? { mensagem: avisos.join(" ") } : {}),
    };
  });
}

const consultarEMarcarShape = {
  event_type_slug: z.string().min(1).describe("o identificador legível do tipo de atendimento"),
  participant_name: marcarShape.participant_name,
  participants: marcarShape.participants,
  dia: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "dia deve estar em YYYY-MM-DD")
    .describe(
      "o dia CIVIL que o cliente pediu, em YYYY-MM-DD. O servidor aplica o fuso da agenda: " +
        "nunca some nem subtraia horas para \"corrigir\" o fuso.",
    ),
  horario: z
    .string()
    .regex(/^\d{1,2}:\d{2}$/, "horario deve estar em HH:mm")
    .describe(
      "a HORA LOCAL que o cliente pediu no mesmo dia do campo `dia`, em HH:mm (ex.: \"14:00\"). " +
        "É a hora que aparece em `quando` na consulta — a mesma do relógio de quem atende.",
    ),
  contact_id: z.string().uuid().describe("quem vai ser atendido"),
  owner_user_id: z.string().uuid().optional(),
  title: z.string().min(1).max(200).optional(),
  notes: z.string().max(2000).optional(),
  guest_email: z
    .string()
    .email()
    .max(320)
    .optional()
    .describe(DESCRICAO_DO_CONVIDADO),
  space_id: z
    .string()
    .uuid()
    .optional()
    .describe(
      "sala/mesa de lugares_livres; omita para escolher uma livre",
    ),
};

/**
 * CONSULTA E MARCAÇÃO NUMA CHAMADA SÓ (issue #831).
 *
 * O sintoma que esta ferramenta existe para matar: o cliente diz "quinta às 14h",
 * o modelo chama `crm_find_free_slots`, recebe a lista e encerra o turno achando
 * que combinou — ninguém marcou nada. Consultar e marcar são a MESMA decisão
 * quando o cliente já disse dia E hora: separá-las em duas idas ao modelo cria a
 * chance (e a prática) de parar no meio.
 *
 * Duas promessas do contrato:
 *  1. NADA é marcado sem estar livre — a lista de livres decide, não a palavra do
 *     modelo. O horário que a ferramenta marca é `inicio` do slot encontrado, não
 *     o que o modelo digitou.
 *  2. Recusa NUNCA volta como exceção (e nada fica pela metade): se o horário não
 *     está livre, a resposta traz `marcado: false` MAIS os horários daquele dia,
 *     para o modelo oferecer as alternativas reais no mesmo turno em vez de pedir
 *     outro dia no escuro.
 */
export const crmFindAndBookAppointment: McpToolDefinition<typeof consultarEMarcarShape> = {
  name: "crm_find_and_book_appointment",
  description:
    "Confere UM horário e, se estiver livre, MARCA na MESMA chamada. Use quando o cliente " +
    "JÁ disse o dia E a hora (\"quinta às 14h\", \"amanhã de manhã às 9\") e esse par ainda não " +
    "foi checado: aqui consulta e marcação são uma decisão só, e é o caminho preferido — " +
    "encerrar o turno com o horário apenas consultado deixa o cliente sem agendamento. " +
    "⚠️ NÃO é para REMARCAR: se a cliente JÁ tem um compromisso marcado e pede outro dia ou " +
    "hora, isso é `crm_reschedule_appointment` — aqui nasce um SEGUNDO compromisso e o antigo " +
    "fica no lugar, com dois avisos contraditórios. Localize o id do compromisso com " +
    "`crm_list_appointments` (sem `dia`) antes de mover. " +
    "Não use quando o cliente ainda não escolheu hora (aí é `crm_find_free_slots`) nem para " +
    "voltar a falar com ele depois (é retorno, outra ferramenta). " +
    "Se o horário NÃO estiver livre, NADA é marcado: a resposta traz `marcado: false` e a lista " +
    "`horarios` daquele dia — ofereça uma dessas opções ao cliente, não peça outro dia sem " +
    "mostrar o que existe. " +
    "O horário marcado é o que a agenda confirmou como livre, então use `inicio`/`quando` do " +
    "retorno ao falar com a pessoa. " +
    "⚠️ Alguns atendimentos exigem aprovação da equipe: nesses o retorno traz " +
    "`aguarda_confirmacao: true` — diga que separou o horário e que a equipe confirma, nunca que " +
    "está confirmado.",
  inputSchema: consultarEMarcarShape,
  category: "write",
  requiresRole: "ai_operator",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const { dia, horario, ...comuns } = input;
    const pedido = normalizarHorario(horario);
    // Preenchido só quando a agenda foi consultada: a repetição que a chave
    // reconhece volta com a marcação que já existe, sem olhar vaga.
    const visto: { consulta?: ConsultaOk; slotsDoDia: ConsultaOk["slots"]; achado?: ConsultaOk["slots"][number] } = { slotsDoDia: [] };

    const escolherHorario = async () => {
      const agora = new Date();
      const { de, ate } = faixaAmplaDoDia(dia);
      const consulta = await horariosLivresDaOrg(ctx.supabase, ctx.organizationId, {
        eventTypeSlug: input.event_type_slug,
        ownerUserId: input.owner_user_id ?? null,
        de,
        ate,
        agora,
      });

      // A recusa de NEGÓCIO da própria consulta (tipo desconhecido, atendente sem
      // jornada, agenda ilegível) volta como RESPOSTA: exceção mataria o turno e o
      // cliente ficaria sem ninguém (`repo-mcp.md` §7.5).
      if (!consulta.ok) {
        recusar(ctx, {
          marcado: false,
          horarios: [],
          motivo: consulta.codigo,
          ...(consulta.provider ? { provider: consulta.provider, provider_context: consulta.provider_context } : {}),
          // A face do CLIENTE, nunca a do operador (DECISÃO 20).
          mensagem: consulta.motivoParaCliente,
        });
      }

      const slotsDoDia = consulta.slots.filter(
        (s) => diaLocalISO(s.inicio, consulta.fusoDaRegra) === dia,
      );
      // A comparação é entre o RÓTULO que a consulta publica e a hora que o cliente
      // falou — a mesma régua, o mesmo fuso. Comparar `Date` contra texto, ou usar
      // o fuso do processo, é o defeito que faria a ferramenta recusar 14:00 numa
      // agenda que tem 14:00.
      const achado = slotsDoDia.find(
        (s) => horaLocalDoRotulo(rotuloLocal(s.inicio, consulta.fusoDaRegra)) === pedido,
      );

      if (achado === undefined) {
        // Dia passado não tem horário nenhum: "não está livre" levaria o modelo a
        // dizer ao cliente que alguém reservou (#5620).
        const passado = avisoDeDataNoPassado(dia, agora, consulta.fusoDaRegra);
        recusar(ctx, {
          ...payloadDeHorarios(consulta, slotsDoDia, HORARIOS_PADRAO),
          marcado: false,
          ...(passado ?? {
            motivo: "horario_indisponivel",
            // O tom importa: o cliente não fez nada errado, e "não está livre" NÃO é
            // "não existe". A instrução é oferecer o que a agenda tem.
            mensagem:
              `${pedido} não está livre em ${dia}, e NADA foi marcado. Ofereça ao cliente uma ` +
              "das opções de `horarios` (é o que a agenda realmente tem nesse dia); se a lista " +
              "vier vazia, ofereça consultar outro dia com `crm_find_free_slots`.",
          }),
        });
      }

      visto.consulta = consulta;
      visto.slotsDoDia = slotsDoDia;
      visto.achado = achado;
      return {
        args: {
          ...comuns,
          // O instante vem do SLOT, não do que o modelo escreveu: é o horário que a
          // agenda confirmou como livre.
          starts_at: achado.inicio.toISOString(),
          ...(consulta.servico ? { expected_service_revision: consulta.servico.revision } : {}),
        },
        agendaExternaNuncaLida: consulta.agendaExternaNuncaLida,
      };
    };

    // O recibo da versão anterior guarda o instante, e não o dia e a hora do pedido:
    // só é a mesma operação se os dois disserem o mesmo horário.
    const horarioDaVersaoAnterior = (recibo: Record<string, unknown>): ArgsDeMarcar | null => {
      if (typeof recibo.starts_at !== "string" || typeof recibo.time_zone !== "string") return null;
      const inicio = new Date(recibo.starts_at);
      if (
        diaLocalISO(inicio, recibo.time_zone) !== dia ||
        horaLocalDoRotulo(rotuloLocal(inicio, recibo.time_zone)) !== pedido
      ) {
        return null;
      }
      return {
        ...comuns,
        starts_at: inicio.toISOString(),
        ...(typeof recibo.service_rule_revision === "number" ? { expected_service_revision: recibo.service_rule_revision } : {}),
      };
    };

    const resultado = await marcarPelaFerramenta(ctx, input, escolherHorario, horarioDaVersaoAnterior);
    const { consulta, slotsDoDia, achado } = visto;

    const recusado =
      typeof resultado === "object" &&
      resultado !== null &&
      (resultado as { marcado?: unknown }).marcado === false;

    if (recusado) {
      // Recusada antes de haver horário escolhido (pela consulta ou pela chave): já é a resposta inteira.
      if (consulta === undefined || achado === undefined) return resultado;
      // A marcação foi recusada depois de o horário estar livre (aprovação
      // interna, conflito de última hora, erro de negócio). O turno continua, e
      // a resposta junta a recusa ao que estava livre no dia: é o material que o
      // modelo precisa para não encerrar a conversa com o cliente na mão.
      //
      // ⚠️ A lista vai SEM o horário recusado: ele acabou de ser recusado, e
      // oferecê-lo de volta ao cliente é o começo de um laço. Exceção: a recusa
      // do CONVIDADO (#2077) não é do horário — ele segue livre, e a instrução é
      // marcar de novo sem `guest_email`; tirá-lo da lista empurraria o agente a
      // oferecer outro horário ao cliente.
      const motivoDaRecusa = (resultado as { motivo?: unknown }).motivo;
      const payload = payloadDeHorarios(
        consulta,
        motivoDaRecusa === "convidado_fora_da_equipe"
          ? slotsDoDia
          : slotsDoDia.filter((s) => s !== achado),
        HORARIOS_PADRAO,
      );
      // ⚠️ E o ensino só é REESCRITO quando a recusa é o horário que ficou
      // indisponível e SOBROU opção no dia. O texto de `ENSINO_POR_CODIGO` para
      // esse código é o da marcação avulsa — "chame `crm_find_free_slots` de
      // novo" —, que aqui é um laço: a lista do dia já está nesta resposta.
      //
      // Reescrever SEMPRE, como uma versão anterior fazia, apagava o ensino
      // certo das outras recusas: `agenda_disponibilidade_invalida` diz "não
      // ofereça horários", `agenda_tipo_desativado` diz "pergunte que outro
      // atendimento serve" — e as duas passavam a mandar oferecer um horário da
      // lista. E sem opção no dia, consultar outro dia é mesmo o próximo passo.
      const ofereceDaLista =
        motivoDaRecusa === "agenda_horario_indisponivel" && payload.horarios.length > 0;
      return {
        ...payload,
        ...(resultado as Record<string, unknown>),
        ...(ofereceDaLista
          ? {
              mensagem:
                "esse horário acabou de ficar indisponível e NADA foi marcado. Ofereça ao cliente uma " +
                "das opções de `horarios` desta mesma resposta — não chame a consulta de novo.",
            }
          : {}),
      };
    }

    const compromisso = (resultado as { compromisso?: { starts_at?: unknown; time_zone?: unknown } }).compromisso;
    const inicio = achado?.inicio ?? new Date(String(compromisso?.starts_at));
    const fuso = consulta?.fusoDaRegra ?? String(compromisso?.time_zone);
    return {
      ...(resultado as Record<string, unknown>),
      // O horário que ESTA chamada usou, explícito: o modelo não precisa deduzir
      // de dentro de `compromisso` o que ele mesmo pediu.
      inicio: inicio.toISOString(),
      // A data CIVIL completa do horário marcado, pela mesma régua de
      // `crm_find_free_slots`: `quando` é fala e não tem ano (#2889).
      dia: diaLocalISO(inicio, fuso),
      quando: rotuloLocal(inicio, fuso),
      // ⚠️ A ressalva vai JUNTO da confirmação, e concatenada — não por cima. O
      // texto que `resultado` traz é o da marcação ("marquei tal dia"), e é ele
      // que o modelo repete ao cliente; sobrescrever perderia o que foi marcado.
      // Recusar a marcação nesse estado é decisão do dono do produto, não um
      // ajuste de consistência: hoje a ferramenta marca.
      ...((resultado as Record<string, unknown>).agenda_externa_nunca_lida === true
        ? { mensagem: comRessalvaDeAgendaNuncaLida(resultado) }
        : {}),
    };
  },
};

const remarcarShape = {
  appointment_id: z
    .string()
    .uuid()
    .describe(
      "o compromisso, vindo de `crm_list_appointments` sem `dia` para esta conversa — " +
        "um `dia` chutado devolve lista vazia e o compromisso não aparece.",
    ),
  new_starts_at: z.string().datetime({ offset: true }).describe("o novo início, vindo de `crm_find_free_slots`"),
  notes: z.string().max(2000).optional(),
  idempotency_key: z.string().min(1).max(200).optional().describe("repetir com a mesma chave não remarca de novo (24h)"),
};

export const crmRescheduleAppointment: McpToolDefinition<typeof remarcarShape> = {
  name: "crm_reschedule_appointment",
  description:
    "Move um compromisso já marcado para outro horário, mantendo o mesmo cliente e o mesmo tipo. " +
    "Use quando o cliente pediu para mudar o dia ou a hora. " +
    "REMARCAR NÃO É CANCELAR E MARCAR DE NOVO: é o MESMO compromisso mudando de hora, o histórico " +
    "continua um só e o lembrete é refeito sozinho. Se você cancelar e marcar, o cliente recebe " +
    "dois avisos contraditórios e a linha do tempo dele passa a contar que ele desistiu e voltou — " +
    "o que não aconteceu. " +
    "O `appointment_id` vem de `crm_list_appointments` — chame sem `dia` para achar o " +
    "compromisso desta conversa antes de mover. " +
    "Confirme o horário novo com `crm_find_free_slots` antes: horário indisponível é recusado.",
  inputSchema: remarcarShape,
  category: "write",
  requiresRole: "ai_operator",
  requiresScope: "mcp:write",
  handler: async (input, ctx) =>
    semDerrubarOTurno(ctx, "crm_reschedule_appointment", "remarcado", async () => {
      // A chave do argumento ou a do cabeçalho `Idempotency-Key` do MCP: sem ela,
      // a operação no Amigo caía no `requestId`, novo a cada requisição, e a
      // repetição remarcava de novo (DES-1952).
      const idempotencyKey = input.idempotency_key ?? ctx.idempotencyKey;
      const r = await alterarAgendamentoHandler(
        ctx.supabase,
        {
          organization_id: ctx.organizationId,
          actor: ctx.actor,
          requestId: ctx.requestId,
          amigoAgentExecution: Boolean(ctx.contatoDoTurno),
          amigoAgentToolIds: ctx.amigoAgentToolIds,
          ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
          ...(ctx.protocolo !== undefined ? { recusaEncerraAChave: true } : {}),
        },
        {
          id: input.appointment_id,
          starts_at: input.new_starts_at,
          ...(input.notes ? { notes: input.notes } : {}),
        },
      );
      return { remarcado: true, compromisso: compromissoComHorarioLocal(r) };
    }),
};

const cancelarShape = {
  appointment_id: z.string().uuid(),
  /**
   * OBRIGATÓRIO, e não é burocracia: é o que a equipe lê ao ver o horário vago.
   * Se você não tiver de onde tirar, escreva o que o cliente disse — melhor uma
   * frase sua que um campo vazio.
   */
  reason: z.string().min(3).max(500),
};

export const crmCancelAppointment: McpToolDefinition<typeof cancelarShape> = {
  name: "crm_cancel_appointment",
  description:
    "Desmarca um compromisso que ainda não aconteceu e LIBERA o horário para outra pessoa. " +
    "Use quando o cliente avisou que não vem, ou pediu para desmarcar. " +
    "NÃO use para 'não preciso mais falar com esse cliente' — isso é `crm_cancel_followup`. " +
    "NÃO use para remarcar: se o cliente quer outro dia, use `crm_reschedule_appointment`; " +
    "cancelar solta o horário e ele pode ser tomado por outro cliente em segundos, e isso não " +
    "dá para desfazer. " +
    "Informe `reason` — é o que a equipe vai ler ao ver o horário vago.",
  inputSchema: cancelarShape,
  category: "write",
  requiresRole: "ai_operator",
  requiresScope: "mcp:write",
  handler: async (input, ctx) =>
    semDerrubarOTurno(ctx, "crm_cancel_appointment", "cancelado", async () => {
      const r = await cancelarAgendamentoHandler(
        ctx.supabase,
        { organization_id: ctx.organizationId, actor: ctx.actor, requestId: ctx.requestId, amigoAgentExecution: Boolean(ctx.contatoDoTurno), amigoAgentToolIds: ctx.amigoAgentToolIds },
        { id: input.appointment_id, reason: input.reason },
      );
      return { cancelado: true, compromisso: compromissoComHorarioLocal(r) };
    }),
};

const confirmarShape = {
  appointment_id: z.string().uuid().describe("o compromisso, vindo de `crm_list_appointments`"),
  notes: z.string().max(2000).optional(),
};

export const crmConfirmAppointment: McpToolDefinition<typeof confirmarShape> = {
  name: "crm_confirm_appointment",
  description:
    "Confirma que o cliente VAI COMPARECER a um compromisso que estava aguardando a resposta dele. " +
    "Use quando ele disser que vem — 'confirmado', 'pode marcar', 'estarei lá'. " +
    "Em um serviço que exige aprovação da equipe, a resposta do cliente não substitui essa aprovação: a reserva continua aguardando a equipe. " +
    "Serve só para compromisso na situação `pending`: chame `crm_list_appointments` antes e veja a " +
    "situação. Confirmar o que já estava confirmado devolve `ja_estava: true` — não é erro, e não é " +
    "motivo para avisar a pessoa de novo. " +
    "NÃO use para dizer que o atendimento ACONTECEU: isso é `crm_set_appointment_outcome`, e é depois " +
    "da hora.",
  inputSchema: confirmarShape,
  category: "write",
  requiresRole: "ai_operator",
  requiresScope: "mcp:write",
  handler: async (input, ctx) =>
    semDerrubarOTurno(ctx, "crm_confirm_appointment", "confirmado", async () => {
      const r = await alterarAgendamentoHandler(
        ctx.supabase,
        { organization_id: ctx.organizationId, actor: ctx.actor, requestId: ctx.requestId, amigoAgentExecution: Boolean(ctx.contatoDoTurno), amigoAgentToolIds: ctx.amigoAgentToolIds },
        {
          id: input.appointment_id,
          status: "confirmed",
          ...(input.notes ? { notes: input.notes } : {}),
        },
      );
      return { confirmado: true, compromisso: compromissoComHorarioLocal(r) };
    }),
};

const desfechoShape = {
  appointment_id: z.string().uuid().describe("o compromisso, vindo de `crm_list_appointments`"),
  outcome: z
    .enum(["completed", "no_show"])
    .describe("`completed` = a pessoa foi atendida; `no_show` = ela não apareceu e não avisou"),
  notes: z.string().max(2000).optional(),
};

export const crmSetAppointmentOutcome: McpToolDefinition<typeof desfechoShape> = {
  name: "crm_set_appointment_outcome",
  description:
    "Registra comparecimento ou falta depois do início do compromisso. Pela tela é humano; " +
    "por token exige o escopo `agenda:attendance`. Devolve o negócio vinculado. " +
    "Se a pessoa avisou que não vem, use crm_cancel_appointment.",
  inputSchema: desfechoShape,
  category: "write",
  requiresRole: "ai_operator",
  requiresScope: "mcp:write",
  handler: async (input, ctx) =>
    semDerrubarOTurno(ctx, "crm_set_appointment_outcome", "registrado", async () => {
      /**
       * #4515 — O DESFECHO POR TOKEN.
       *
       * A pessoa da equipe continua registrando pela Agenda, e o agente de IA
       * continua PROPONDO: `requer_confirmacao_humana` é a resposta de sempre, e
       * ela existe porque texto interpretado por modelo não é testemunho. O que
       * muda é o token emitido com `agenda:attendance`: ele foi autorizado por
       * quem emite token, e é o caminho da integração que já viu o atendimento
       * acontecer.
       *
       * Sem o escopo, o token recebe recusa NOMEADA — nunca a de agente, que
       * mandaria a pessoa clicar na tela sem dizer por quê.
       */
      if (!podeRegistrarComparecimento(ctx.actor, ctx.tokenScopes)) {
        if (ctx.actor.type === "api_token") {
          return { registrado: false, motivo: "escopo_ausente", mensagem: RECUSA_DO_COMPARECIMENTO };
        }
        return { registrado: false, requer_confirmacao_humana: true,
          orientacao: "Peça à equipe para abrir o compromisso na Agenda e confirmar a presença.",
          href: `/app/agenda?compromisso=${input.appointment_id}` };
      }
      const r = await alterarAgendamentoHandler(
        ctx.supabase,
        {
          organization_id: ctx.organizationId,
          actor: ctx.actor,
          requestId: ctx.requestId,
          amigoAgentExecution: Boolean(ctx.contatoDoTurno),
          amigoAgentToolIds: ctx.amigoAgentToolIds,
          // O escopo é do TOKEN; sem ele o handler recusa. Passar aqui é o que
          // faz a tool e a rota usarem a MESMA decisão (#4515).
          escoposDoToken: ctx.tokenScopes,
        },
        {
          id: input.appointment_id,
          status: input.outcome,
          ...(input.notes ? { notes: input.notes } : {}),
        },
      );
      // O desfecho JÁ foi gravado. A leitura do vínculo é enriquecimento: se
      // falhar, a resposta perde o card e não a marcação — desfazer não é opção.
      let negocio: { id: string; titulo: string } | null = null;
      try {
        negocio =
          (await negociosDoCompromisso(ctx.supabase, ctx.organizationId, input.appointment_id))[0] ??
          null;
      } catch {
        negocio = null;
      }
      return { registrado: true, compromisso: compromissoComHorarioLocal(r), negocio };
    }),
};
