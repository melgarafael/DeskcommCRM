import { googleRpc } from "./google/sync-store";
import { consultarServico, lerServico, type DisponibilidadeDoServico } from "./servicos/consulta";
import { lerCorposDoLembrete, lerDegrausSemLink } from "./lembretes";
import { RECUSA_DE_TIPO_EXTERNO } from "./autoridade";
import { agendaAuthority, AMIGO_CONTEXT_REQUIRED, FEEGOW_CONTEXT_REQUIRED, providerContext } from "@/lib/amigo/agenda";
/**
 * OS HORÁRIOS LIVRES DE UMA ORGANIZAÇÃO — a coleta, num lugar só.
 *
 * ─── Por que este módulo existe ──────────────────────────────────────────────
 *
 * `horariosLivres` (`./horarios-livres`) é função PURA: recebe jornada, exceções,
 * ocupados e tipo já prontos. Alguém precisa buscar isso no banco, e essa coleta
 * nasceu inline no `GET` de `app/api/v1/agenda/horarios-livres/route.ts`.
 *
 * Só que a rota não é o único consumidor. As ferramentas MCP oferecem horário ao
 * cliente pela conversa, e elas não têm `NextRequest`, nem cookie, nem
 * `requireRole` — têm `organizationId` já resolvido e um client de service role.
 * Copiar a coleta para dentro da tool faria a IA e a tela responderem por regras
 * diferentes sobre o MESMO horário, que é o defeito que o cabeçalho de
 * `lib/mcp/tools/retencao.ts` descreve em voz alta: *"o sistema mentiria para um
 * dos dois"*. O sintoma seria a IA oferecendo um horário que a tela não mostra.
 *
 * Então a coleta mora aqui, e a rota passou a chamá-la. Mesmo caminho para os
 * dois, e o dia em que a regra mudar ela muda uma vez.
 *
 * ─── ⚠️ O CLIENT VEM DE FORA, E ISSO TEM PREÇO ───────────────────────────────
 *
 * A rota passa o client de SESSÃO (a RLS filtra sozinha). A ferramenta MCP passa
 * o ADMIN, que **bypassa a RLS**. Por isso TODA query aqui filtra
 * `organization_id` explicitamente — não é redundância com a RLS, é a única
 * proteção que existe no caminho do service role (anti-pattern nº 10 do
 * `CLAUDE.md`). Quem acrescentar query neste arquivo filtra também, sempre.
 *
 * ─── Recusa: dois textos, duas plateias ──────────────────────────────────────
 *
 * `motivoParaOperador` pode nomear campo e pessoa — quem lê é quem configura.
 * `motivoParaCliente` vai para o modelo e pode chegar ao cliente final: nada de
 * nome de campo, e ele diz o que fazer em seguida em vez de só negar. É a mesma
 * separação que `lerJornadaDoBanco` já faz, e pela mesma razão (DECISÃO 20).
 *
 * ─── ⚠️ O GOOGLE DO DONO DA AGENDA VEM DE FUNÇÃO, NÃO DE TABELA (issue #879) ──
 *
 * A junção com `calendar_connections` é o caminho até o Google Agenda, e a RLS
 * dessa tabela só mostra a conexão ao PRÓPRIO dono e a `manager` para cima (ela
 * guarda token OAuth):
 *
 *     create policy calendar_connections_dono_ou_manager_read ... using (
 *       ... and (user_id = auth.uid()
 *                or public.fn_role_at_least(organization_id, 'manager')))
 *
 * Consequência medida (Postgres descartável, `baseline.sql`, a MESMA agenda):
 * dono vê 1 evento do Google, gerente vê 1, **atendente vê 0**. Com o client de
 * sessão, o Atendente que marca na agenda de outra pessoa conferia ocupação
 * contra uma lista sem o Google dela — na grade E no encaixe — e marcava por
 * cima de um compromisso pessoal que existe.
 *
 * As duas leituras do Google (os eventos, em `coletaOQueOcupa`, e a situação
 * das conexões, em `horariosLivresDaOrg`) saem por RPC —
 * `fn_agenda_ocupacao_google_do_dono` e `fn_agenda_conexoes_google_do_dono`
 * (migration 0260) — pelo MESMO client que veio de fora. São `security definer`
 * que atravessam só a RLS da conexão, conferem o pertencimento no corpo
 * (`fn_user_org_ids()`, a régua das policies) e filtram o dono; o que devolvem é
 * ocupação (início, fim, transparência, situação), nunca título, descrição ou
 * participantes.
 *
 * ⚠️ NÃO troque por `createAdminClient()` aqui. Foi a primeira forma deste
 * conserto (PR #883): o admin ficava escondido dentro de uma coleta que recebe o
 * client de fora, então a rota que passa a SESSÃO recebia sem saber uma leitura
 * com service role, guardada só pelo `.eq("organization_id")` — o que
 * `lib/supabase/admin.ts` proíbe em fluxo normal de usuário. E todo teste que
 * passava pela coleta sem dublar o admin ia para a rede.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { ApiError } from "@/lib/api/types";
import { nomeDoContato, type ContatoNomeavel } from "@/lib/contacts/rotulo-do-contato";

import { diaLocalISO, instanteDe } from "./fuso";
import { horariosLivres, type ExcecaoDeData, type Slot } from "./horarios-livres";
import { duracaoEscolhidaValida } from "./duracao-escolhida";
import { lerJornadaDoBanco } from "./jornada";
import {
  agendaExternaNuncaLida,
  ocupadosDoDono,
  type FonteDefasada,
  type LinhaDeAgendamento,
  type LinhaDeEventoExterno,
  type OQueOcupa,
} from "./ocupados";
import type { SituacaoDoAgendamento } from "./tipos";

/** Teto de dias por consulta: uma varredura de ano inteiro é erro de chamada, não pedido. */
export const MAXIMO_DE_DIAS = 62;

export type CodigoDeRecusaDaConsulta =
  | "tipo_desconhecido"
  | "tipo_desativado"
  | "tipo_de_sistema_externo"
  | "sem_responsavel"
  | "jornada_mal_configurada"
  | "amigo_context_required"
  | "feegow_context_required"
  | "erro_interno";

export interface ParametrosDaConsulta {
  /**
   * O tipo, por id OU por slug — exatamente um dos dois.
   *
   * A rota fala `uuid` porque a tela tem o id na mão. A ferramenta MCP fala
   * SLUG porque o modelo não tem, e o cabeçalho de `calendar_event_types` diz
   * por quê: o slug existe para "dar à IA um handle que ela não alucina, ao
   * contrário de um uuid". Resolver os dois aqui evita uma segunda consulta
   * só para traduzir.
   */
  eventTypeId?: string | null;
  eventTypeSlug?: string | null;
  /** Ausente = o responsável padrão do tipo. */
  ownerUserId?: string | null;
  de: Date;
  ate: Date;
  /**
   * A duração escolhida para ESTE atendimento, em minutos — ausente, a do tipo
   * (issue #3709).
   *
   * Desce até `horariosLivres` como o comprimento de cada slot, e portanto é
   * ela que decide o que está livre: pedir 90 minutos e receber a lista dos
   * slots de 30 faria a tela oferecer um horário que a escrita precisa recusar.
   *
   * ⚠️ NÃO VALE PARA `service_enabled`. Ali quem manda no comprimento é a
   * agenda do SERVIÇO (`calendar_service_schedule.duration_minutes`, com
   * capacidade e ocorrências), e sobrepor uma duração avulsa à reserva
   * quebraria a conta de vagas. A rota e o handler recusam a escolha nesse
   * caminho em vez de ignorá-la em silêncio.
   */
  duracaoMin?: number | null;
  /** INJETADO, como em `horariosLivres`. Relógio lido aqui dentro é o defeito que `janela-do-canal.ts` documenta. */
  agora: Date;
  /**
   * Um agendamento que NÃO conta como ocupação — o que está sendo REMARCADO.
   *
   * Ele ocupa o horário de ONDE SAI, não o de DESTINO. Sem o intervalo, o próprio
   * compromisso já não atrapalhava a si mesmo por acaso: a janela dele não cruza a
   * janela pedida. Com intervalo, a coleta alarga para trás/para frente e o
   * horário de saída passa a cruzar a janela do destino — a IA remarcando para
   * logo depois do próprio fim levava 422 `agenda_horario_indisponivel` por causa
   * de si mesma (#1084). Quem remarca diz quem remarcar; quem só OFERECE horário
   * (rota, ferramenta MCP) não passa nada, e a grade segue contando tudo.
   */
  ignorarAgendamentoId?: string;
}

export type ResultadoDaConsulta =
  | {
      ok: true;
      slots: Slot[];
      fusoDaRegra: string;
      /** DECISÃO 1.1: "não publiquei" e "não tenho vaga" não podem chegar como a mesma lista vazia. */
      publicouHorarios: boolean;
      /** DECISÃO 20.2: o fuso veio do default, ninguém escolheu — e a IA oferece horário com ele. */
      fusoSuposto: boolean;
      fontesDefasadas: FonteDefasada[];
      /**
       * NENHUMA conexão viva jamais sincronizou.
       *
       * Diferente de `fontesDefasadas`: lá a conexão já trouxe eventos e parou de
       * atualizar; aqui ela nunca trouxe NADA, e a lista de ocupados pode estar
       * vazia por ninguém ter perguntado — não por estar livre.
       *
       * ⚠️ Vive AQUI, e não na rota, porque quem mais precisa dele é a IA: uma
       * tela que oferece horário de agenda nunca lida deixa um humano estranhar;
       * um agente que o oferece MARCA por cima da cirurgia e confirma ao cliente.
       */
      agendaExternaNuncaLida: boolean;
      /** Cobertura incompleta para o trecho futuro consultado; o passado não oferece horários. */
      googleCoberturaParcial: boolean;
      servico?: { event_type_id: string; booking_mode: string; revision: number; availability: DisponibilidadeDoServico[] };
    }
  | {
      ok: false;
      codigo: CodigoDeRecusaDaConsulta;
      /** Nomeia campo e pessoa. Plateia: quem configura. */
      motivoParaOperador: string;
      /** Sem nome de campo, e diz o que fazer. Plateia: o modelo, e por tabela o cliente. */
      motivoParaCliente: string;
      /**
       * Acompanha `jornada_mal_configurada` quando a pessoa não tem linha de
       * disponibilidade. Continua sendo recusa porque a IA lê esta função e
       * precisa do "não diga que está lotado"; quem decide tratar como agenda
       * não publicada é a rota da tela.
       */
      semCadastro?: true;
      /** Módulo `amigo`: a agenda da organização é o Amigo, e a vaga vem de lá. */
      provider?: "amigo" | "feegow";
      provider_context?: ReturnType<typeof providerContext>["provider_context"];
    };

/**
 * Um dia em milissegundos — a margem de cada lado com que os dias locais são
 * visitados, a MESMA de `horarios-livres.ts` (lá `naoAntesDe - DIA` …
 * `naoDepoisDe + DIA`). A coleta tem que cobrir a visita inteira; margem menor
 * de um lado devolve dia que a grade pergunta e o mapa não tem.
 */
const DIA = 86_400_000;

/**
 * O intervalo antes/depois do atendimento é regra de OFERTA — quem o aplica é o
 * motor, inflando cada candidato (`horarios-livres.ts`). A COLETA, porém, precisa
 * enxergar o que esse intervalo alcança: um compromisso que termina dentro dele
 * não cruza a janela pedida e ficava invisível. Sem ele, a ESCRITA aceitava o
 * horário que a LEITURA escondia (issue #876). Alargar só a coleta põe as duas
 * pontas na mesma régua sem duplicar regra: quem decide continua sendo o motor.
 */
const MINUTO = 60_000;

const NAO_OFERECA =
  "Não ofereça horários e não diga que está sem vaga — avise que alguém da equipe confirma o horário.";

export async function horariosLivresDaOrg(
  supabase: SupabaseClient,
  organizationId: string,
  params: ParametrosDaConsulta,
): Promise<ResultadoDaConsulta> {
  // Módulo `amigo` com a conexão ativa: a agenda da organização é o Amigo, e a
  // grade local não é oferecida — a vaga real vem das ferramentas do Amigo. A
  // exceção é remarcar um compromisso LOCAL do histórico, que segue a régua daqui.
  try {
    const autoridade = await agendaAuthority(supabase, organizationId);
    if (autoridade.provider !== "local") {
      let compromissoLocal = false;
      if (params.ignorarAgendamentoId) {
        const { data, error } = await supabase
          .from("calendar_appointments")
          .select("authority")
          .eq("organization_id", organizationId)
          .eq("id", params.ignorarAgendamentoId)
          .maybeSingle();
        if (error) throw error;
        compromissoLocal = data?.authority === "local";
      }
      if (!compromissoLocal) {
        return {
          ok: false,
          codigo: autoridade.provider === "amigo" ? "amigo_context_required" : "feegow_context_required",
          motivoParaOperador: autoridade.provider === "amigo" ? AMIGO_CONTEXT_REQUIRED : FEEGOW_CONTEXT_REQUIRED,
          motivoParaCliente:
            autoridade.provider === "amigo"
              ? "Consulte as vagas pelas ferramentas do Amigo, com o paciente escolhido."
              : "Consulte as vagas pela ferramenta de horários do Feegow.",
          provider: autoridade.provider,
          provider_context: providerContext(autoridade).provider_context,
        };
      }
    }
  } catch {
    return {
      ok: false,
      codigo: "erro_interno",
      motivoParaOperador: "Não foi possível verificar quem manda na agenda. Tente de novo.",
      motivoParaCliente: NAO_OFERECA,
    };
  }
  const { data: tipo, error: erroTipo } = await supabase
    .from("calendar_event_types")
    .select(
      "id, name, is_active, duration_minutes, buffer_before_minutes, buffer_after_minutes, minimum_notice_minutes, slot_interval_minutes, booking_window_days, default_owner_user_id, service_enabled, external_provider",
    )
    .eq("organization_id", organizationId)
    .eq(params.eventTypeSlug ? "slug" : "id", params.eventTypeSlug ?? params.eventTypeId ?? "")
    .maybeSingle();

  if (erroTipo) {
    return {
      ok: false,
      codigo: "erro_interno",
      motivoParaOperador: erroTipo.message,
      motivoParaCliente: `Não consegui consultar a agenda agora. ${NAO_OFERECA}`,
    };
  }
  if (!tipo) {
    return {
      ok: false,
      codigo: "tipo_desconhecido",
      motivoParaOperador: "Tipo de agendamento não encontrado.",
      // Devolve o que foi pedido: sem isso o modelo não sabe QUAL nome errou, e
      // a recusa que não ensina faz ele tentar de novo igual.
      motivoParaCliente:
        `Não existe atendimento chamado "${params.eventTypeSlug ?? params.eventTypeId ?? ""}". ` +
        "Pergunte à pessoa que tipo de atendimento ela quer e use um dos tipos que a organização oferece.",
    };
  }
  // Tipo que veio de um sistema externo (migration 9392) não tem horário local:
  // a vaga é do sistema que manda, e oferecer a grade daqui seria inventar.
  if (tipo.external_provider) {
    return {
      ok: false,
      codigo: "tipo_de_sistema_externo",
      motivoParaOperador: RECUSA_DE_TIPO_EXTERNO,
      motivoParaCliente: `"${tipo.name}" é marcado pela equipe em outro sistema. ${NAO_OFERECA}`,
    };
  }
  if (!tipo.is_active) {
    return {
      ok: false,
      codigo: "tipo_desativado",
      motivoParaOperador: `"${tipo.name}" está desativado.`,
      motivoParaCliente: `"${tipo.name}" não está sendo agendado no momento. ${NAO_OFERECA}`,
    };
  }

  if (tipo.service_enabled) {
    try {
      // ⚠️ `params.duracaoMin` NÃO entra aqui de propósito: num serviço o
      // comprimento é da agenda publicada (`calendar_service_schedule`), e a
      // reserva tem capacidade e ocorrência — ver o aviso no parâmetro. Quem
      // recusa a escolha nesse caminho é a ESCRITA (`_handler.ts`), que é onde
      // ignorar em silêncio viraria um compromisso com duração diferente da
      // anunciada.
      const service = await lerServico(supabase, organizationId, tipo.id);
      if (!service) throw new Error("Serviço não encontrado.");
      const result = await consultarServico(supabase, organizationId, service, { de: params.de, ate: params.ate, agora: params.agora, ownerUserId: params.ownerUserId });
      const unverified = result.availability.some((row) => row.reason === "availability_unverified" || row.reason === "publication_unavailable");
      return { ok: true, slots: result.availability.filter((row) => row.available && row.ends_at)
        .map((row) => ({ inicio: new Date(row.starts_at), fim: new Date(row.ends_at!) })),
        fusoDaRegra: service.service_timezone, publicouHorarios: service.schedule.length > 0, fusoSuposto: false,
        fontesDefasadas: [], agendaExternaNuncaLida: unverified, googleCoberturaParcial: unverified,
        servico: { event_type_id: tipo.id, booking_mode: service.booking_mode, revision: service.service_revision, availability: result.availability } };
    } catch (error) {
      return { ok: false, codigo: "erro_interno", motivoParaOperador: error instanceof Error ? error.message : "Não foi possível consultar o serviço.",
        motivoParaCliente: `Não consegui verificar os horários deste serviço agora. ${NAO_OFERECA}` };
    }
  }

  const donoId = params.ownerUserId ?? tipo.default_owner_user_id;
  if (!donoId) {
    // Sem dono não há jornada, e sem jornada não há horário. Lista vazia aqui
    // faria a tela dizer "nenhum horário disponível" para uma configuração
    // incompleta — o erro nomeado é o que leva alguém a corrigir.
    return {
      ok: false,
      codigo: "sem_responsavel",
      motivoParaOperador: `"${tipo.name}" não tem responsável definido, e sem responsável não há agenda para consultar.`,
      motivoParaCliente: `Ainda não há um responsável definido para "${tipo.name}". ${NAO_OFERECA}`,
    };
  }

  const { data: disponibilidade, error: erroDisp } = await supabase
    .from("attendant_availability")
    .select("schedule")
    .eq("organization_id", organizationId)
    .eq("user_id", donoId)
    .maybeSingle();
  if (erroDisp) {
    return {
      ok: false,
      codigo: "erro_interno",
      motivoParaOperador: erroDisp.message,
      motivoParaCliente: `Não consegui consultar a agenda agora. ${NAO_OFERECA}`,
    };
  }

  const leitura = lerJornadaDoBanco(disponibilidade?.schedule);
  if (!leitura.ok) {
    // Falha fechada na AÇÃO, aberta na INFORMAÇÃO: schedule corrompido não pode
    // virar lista vazia, senão o dono conclui que está sem vaga e essa conclusão
    // errada não gera chamado nenhum.
    return {
      ok: false,
      codigo: "jornada_mal_configurada",
      // `leitura.motivoParaOperador` já vem como fragmento pensado para
      // encaixar aqui ("ainda não foi configurada. Configure em…" ou "está mal
      // configurada: <motivo>") — ver `lerJornadaDoBanco`. Duas recusas
      // diferentes ("nunca configurou" vs. "configurou errado") não podem virar
      // a mesma frase, senão o operador lê "mal configurada" para um caso que é
      // só "ainda não configurada".
      motivoParaOperador: `A disponibilidade deste responsável ${leitura.motivoParaOperador}`,
      motivoParaCliente: `${leitura.motivoParaCliente} ${NAO_OFERECA}`,
      ...(leitura.semCadastro ? { semCadastro: true as const } : {}),
    };
  }

  // ⚠️ As exceções de data são a MESMA régua de `horariosLivres`: coluna `date`
  // no Postgres, sem fuso — o dia LOCAL DA REGRA (`leitura.jornada.timezone`),
  // nunca o dia UTC do instante pedido. Com o dia UTC a coleta começava DEPOIS
  // do dia pedido num fuso negativo: 21:00 de D em America/Sao_Paulo já é
  // 00:00Z de D+1, então a exceção de D (folga, feriado, dia inteiro bloqueado)
  // ficava fora do `.gte()` — e a grade oferecia, e a escrita aceitava, horário
  // de um dia bloqueado (#878).
  //
  // A margem de ±1 dia é a mesma com que `horariosLivres` visita os dias
  // (`diaLocalISO(naoAntesDe - DIA)` … `diaLocalISO(naoDepoisDe + DIA)`): a
  // borda de um dia local pode cair no dia UTC vizinho, e a coleta não fica
  // mais estreita que a visita da grade. Hoje a margem é defesa, não conserto:
  // os horários dos dias da margem já caem fora de `[naoAntesDe, naoDepoisDe]`
  // (sem ela, a suíte fica verde — medido na revisão do lote 10). O que fecha
  // o #878 é buscar pelo dia LOCAL, não a margem.
  const fusoDaRegra = leitura.jornada.timezone;
  const primeiroDiaDaRegra = diaLocalISO(new Date(params.de.getTime() - DIA), fusoDaRegra);
  const ultimoDiaDaRegra = diaLocalISO(new Date(params.ate.getTime() + DIA), fusoDaRegra);

  // ⚠️ A LEITURA DA OCUPAÇÃO VAI ATÉ O FIM DO ÚLTIMO SLOT POSSÍVEL (#5667).
  //
  // `ate` corta os INÍCIOS dos candidatos — em `horariosLivres`, slot que começa
  // depois de `ate` não entra. Mas o último slot possível começa em `ate` e
  // TERMINA em `ate + duracao`; um compromisso que começa nesse meio não aparece
  // numa leitura que para em `ate + buffer_after`. Era o defeito: a busca
  // terminava no meio do compromisso, o Google não era lido até ali, e a grade
  // oferecia um horário que a reserva recusa. Por isso a leitura vai até
  // `ate + duracao + buffer_after`, com o mesmo teto da grade
  // (`booking_window_days`) para ela não crescer sem limite.
  //
  // A duração é a do SLOT (a escolhida na marcação quando válida, senão a do
  // molde) — a mesma conta de `horariosLivres`, senão a leitura voltaria a ser
  // mais estreita que o slot oferecido.
  const duracaoDoSlot = duracaoEscolhidaValida(params.duracaoMin)
    ? params.duracaoMin
    : Number(tipo.duration_minutes);
  const fimDoUltimoSlotPossivel = new Date(
    Math.min(params.ate.getTime(), params.agora.getTime() + Number(tipo.booking_window_days) * DIA) +
      duracaoDoSlot * MINUTO,
  );
  const fimDaLeitura = new Date(
    fimDoUltimoSlotPossivel.getTime() + Number(tipo.buffer_after_minutes ?? 0) * MINUTO,
  );

  const [{ data: excecoesRaw, error: erroExc }, oQueOcupa] = await Promise.all([
    supabase
      .from("calendar_availability_exceptions")
      .select("exception_date, is_unavailable, start_minute, end_minute")
      .eq("organization_id", organizationId)
      .eq("user_id", donoId)
      .gte("exception_date", primeiroDiaDaRegra)
      .lte("exception_date", ultimoDiaDaRegra),
    coletaOQueOcupa(supabase, organizationId, {
      donoId,
      de: new Date(params.de.getTime() - Number(tipo.buffer_before_minutes ?? 0) * MINUTO),
      ate: fimDaLeitura,
      // Remarcar: o compromisso de saída não é ocupação do destino (#1084). A
      // janela alargada acima é justamente o que o fazia parecer um vizinho.
      ignorarAgendamentoId: params.ignorarAgendamentoId,
    }),
  ]);

  if (erroExc) {
    return {
      ok: false,
      codigo: "erro_interno",
      motivoParaOperador: erroExc.message,
      motivoParaCliente: `Não consegui consultar a agenda agora. ${NAO_OFERECA}`,
    };
  }
  if (!oQueOcupa.ok) {
    return {
      ok: false,
      codigo: "erro_interno",
      motivoParaOperador: oQueOcupa.erro,
      motivoParaCliente: `Não consegui consultar a agenda agora. ${NAO_OFERECA}`,
    };
  }
  const { ocupados, fontesDefasadas } = oQueOcupa;

  // A situação das conexões do dono, para distinguir "não tem Google" de "tem
  // Google que nunca foi lido". Sem `.select` de erro: conexão ilegível cai no
  // mesmo lado de "não sei", que é o lado seguro.
  //
  // Por RPC, e não direto em `calendar_connections`: a RLS da tabela esconde a
  // conexão de um Atendente, e "nunca foi lida" passava a ser "não tem Google"
  // conforme quem perguntava (ver o cabeçalho, issue #879).
  const { data: conexoesRaw } = await supabase.rpc("fn_agenda_conexoes_google_do_dono", {
    p_org: organizationId,
    p_owner: donoId,
  });

  const excecoes: ExcecaoDeData[] = (excecoesRaw ?? []).map((linha) => ({
    // ⚠️ `exception_date` é `date` no Postgres e chega como "YYYY-MM-DD" pelo
    // PostgREST. `diaLocalISO` compara STRING — um `Date` aqui não casaria com
    // dia nenhum, e o bloqueio sumiria em silêncio.
    data: String(linha.exception_date).slice(0, 10),
    indisponivel: linha.is_unavailable,
    inicioMinuto: linha.start_minute,
    fimMinuto: linha.end_minute,
  }));

  const slots = horariosLivres({
    jornada: leitura.jornada,
    excecoes,
    ocupados,
    tipo: {
      duracaoMin: tipo.duration_minutes,
      bufferAntesMin: tipo.buffer_before_minutes,
      bufferDepoisMin: tipo.buffer_after_minutes,
      avisoMinimoMin: tipo.minimum_notice_minutes,
      intervaloMin: tipo.slot_interval_minutes,
      janelaDias: tipo.booking_window_days,
    },
    // A escolha da tela entra no MOTOR, e não só no INSERT: é o comprimento do
    // slot que decide se um horário está livre (issue #3709).
    duracaoMin: params.duracaoMin ?? null,
    de: params.de,
    ate: params.ate,
    agora: params.agora,
  });

  // A grade semanal inclui dias passados no começo do recorte, mas a cobertura
  // do Google começa em torno de agora. Esses dias já não podem oferecer horário
  // e não devem manter o aviso aceso para os dias futuros que a cobertura atende.
  // A cobertura declarada termina no MESMO ponto que a leitura (#5667): a
  // janela que a grade usa vai até `fimDaLeitura`, e anunciar cobertura só até
  // `ate` faria o aviso mentir sobre o pedaço que já foi lido.
  const inicioDaCobertura = Math.max(params.de.getTime(), params.agora.getTime());
  let googleCoberturaParcial = params.ate.getTime() > inicioDaCobertura;
  if (googleCoberturaParcial) {
    try {
      googleCoberturaParcial = Boolean(await googleRpc(supabase, "fn_google_coverage", {
        p_org: organizationId,
        p_owner: donoId,
        p_start: new Date(inicioDaCobertura).toISOString(),
        p_end: fimDaLeitura.toISOString(),
      }));
    } catch { /* leitura incerta não afirma cobertura */ }
  }
  return {
    ok: true,
    googleCoberturaParcial,
    slots,
    fusoDaRegra: leitura.jornada.timezone,
    publicouHorarios: leitura.publicouHorarios,
    fusoSuposto: leitura.fusoSuposto,
    fontesDefasadas,
    agendaExternaNuncaLida: agendaExternaNuncaLida(conexoesRaw ?? []),
  };
}


/** Uma linha de `fn_agenda_ocupacao_google_do_dono` — as oito colunas que a função declara, e só elas. */
interface LinhaDaOcupacaoDoGoogle {
  starts_at: string;
  ends_at: string;
  transparency: string;
  status: string;
  connection_status: string | null;
  connection_id: string | null;
  connection_provider: string | null;
  connection_last_sync_at: string | null;
}

export interface ParametrosDaOcupacao {
  donoId: string;
  de: Date;
  ate: Date;
  /**
   * Um compromisso que NÃO conta: o que está sendo remarcado. Ele ocupa o
   * horário de onde está saindo, e sem isto se veria como conflito ao ser movido
   * para perto de si mesmo.
   */
  ignorarAgendamentoId?: string;
}

/**
 * O QUE OCUPA a agenda de um dono numa janela — a coleta, num lugar só.
 *
 * Agendamentos do CRM (como dono OU como responsável adicional, #3067) e eventos do Google Agenda SELECIONADOS, classificados por
 * `ocupadosDoDono` (que decide status que libera, evento transparente, conexão
 * caída). Nada de jornada, exceção de data, buffer ou aviso mínimo: isso é regra
 * da GRADE, e mora em `horariosLivres`.
 *
 * ⚠️ DOIS LEITORES, UMA COLETA. A grade (`horariosLivresDaOrg`, logo acima) e o
 * encaixe fora da grade (`exigeSemSobreposicao`, no handler de agendamentos)
 * perguntam a mesma coisa — "o que já está tomado?". Quando cada um tinha a sua
 * consulta, o encaixe olhava só `calendar_appointments` e reescrevia à mão a
 * lista de status que liberam: uma pessoa marcava em cima de um compromisso do
 * Google sem aviso nenhum, enquanto a grade escondia aquele mesmo horário.
 *
 * O filtro de janela é o cruzamento ESTRITO (`starts_at < ate` e `ends_at > de`),
 * a mesma régua de `colide`: encostar não é ocupar.
 */
export async function coletaOQueOcupa(
  supabase: SupabaseClient,
  organizationId: string,
  params: ParametrosDaOcupacao,
): Promise<({ ok: true } & OQueOcupa) | { ok: false; erro: string }> {
  let agendamentos = supabase
    .from("calendar_appointments")
    .select("starts_at, ends_at, status")
    .eq("organization_id", organizationId)
    .eq("owner_user_id", params.donoId)
    .lt("starts_at", params.ate.toISOString())
    .gt("ends_at", params.de.toISOString());
  if (params.ignorarAgendamentoId) agendamentos = agendamentos.neq("id", params.ignorarAgendamentoId);

  // #3067: quem é responsável ADICIONAL também está ocupado. Consulta à parte, pela
  // tabela de ligação com o compromisso embutido — a mesma janela e o mesmo
  // compromisso ignorado da consulta do dono.
  let comoAdicional = supabase
    .from("calendar_appointment_responsibles")
    .select("calendar_appointments!inner(starts_at, ends_at, status)")
    .eq("organization_id", organizationId)
    .eq("user_id", params.donoId)
    .lt("calendar_appointments.starts_at", params.ate.toISOString())
    .gt("calendar_appointments.ends_at", params.de.toISOString());
  if (params.ignorarAgendamentoId) comoAdicional = comoAdicional.neq("appointment_id", params.ignorarAgendamentoId);

  const [
    { data: agendaRaw, error: erroAg },
    { data: adicionalRaw, error: erroAdicional },
    { data: externosRaw, error: erroExt },
  ] = await Promise.all([
    agendamentos,
    comoAdicional,
    // `calendar_external_events` NÃO tem `user_id`: o dono vem por
    // `connection_id → calendar_connections.user_id`, e a situação da conexão
    // decide se o horário sai com aviso de defasagem.
    //
    // ⚠️ POR RPC, e não pelo embed `calendar_connections!inner`: a RLS da conexão
    // esconde o Google do dono de um Atendente, e a ocupação sumia — da grade E
    // do encaixe, que é por isso que a leitura mora aqui (issue #879, ver o
    // cabeçalho). A função confere o pertencimento e devolve só ocupação.
    supabase.rpc("fn_agenda_ocupacao_google_do_dono", {
      p_org: organizationId,
      p_owner: params.donoId,
      p_de: params.de.toISOString(),
      p_ate: params.ate.toISOString(),
    }),
  ]);

  // Falha em qualquer uma das três leituras recusa: sem saber o que ocupa, nada é livre.
  const erro = erroAg ?? erroAdicional ?? erroExt;
  if (erro) return { ok: false, erro: erro.message };

  // O embed de uma FK chega como objeto; `flatMap` aceita também a forma de lista.
  const deAdicional = (
    (adicionalRaw ?? []) as unknown as {
      calendar_appointments: LinhaDeAgendamento | LinhaDeAgendamento[] | null;
    }[]
  ).flatMap((linha) => linha.calendar_appointments ?? []);

  return {
    ok: true,
    ...ocupadosDoDono(
      [...((agendaRaw ?? []) as LinhaDeAgendamento[]), ...deAdicional],
      ((externosRaw ?? []) as LinhaDaOcupacaoDoGoogle[]).map(
        (linha) =>
          ({
            starts_at: linha.starts_at,
            ends_at: linha.ends_at,
            transparency: linha.transparency,
            status: linha.status,
            situacaoDaConexao: linha.connection_status ?? "error",
            conexaoId: linha.connection_id ?? null,
            provedor: linha.connection_provider ?? null,
            ultimaSincronizacao: linha.connection_last_sync_at ?? null,
          }) satisfies LinhaDeEventoExterno,
      ),
    ),
  };
}


// ─────────────────────────────────────────────────────────────────────────────
// A LISTAGEM — "o que este cliente tem marcado?" e "como está o dia da equipe?"
//
// Mesma razão de existir da coleta acima: a IA lista compromissos pela conversa e
// a tela lista pelo painel. Duas leituras dariam respostas diferentes sobre o mesmo
// dia — e aqui o erro é pior que na consulta de horário livre, porque listar é o
// que o agente faz ANTES de dizer ao cliente "você já tem consulta marcada".
//
// ⚠️ O VÍNCULO COM O LEAD É POLIMÓRFICO (DECISÃO 6): não há `lead_id` em
// `calendar_appointments` — o ponteiro é `crm_lead_links` com
// `target_kind='appointment'`. Filtrar por lead custa uma consulta a mais, e é o
// preço de não ter duplicado a FK.
// ─────────────────────────────────────────────────────────────────────────────

export interface AgendamentoListado {
  /** `local` ou o provedor externo (9392); o estado lá vem em `external_status`. */
  authority?: string;
  external_status?: string | null;
  external_connection_id?: string | null;
  meetingState?: string;
  meetingUrl?: string | null;
  revision?:number;
  id: string;
  titulo: string;
  iniciaEm: string;
  terminaEm: string;
  fuso: string;
  situacao: string;
  donoId: string | null;
  contatoId: string | null;
  contatoNome: string | null;
  /**
   * O TIPO DE ATENDIMENTO de que o compromisso nasceu (`calendar_event_types`).
   *
   * `null` quando a linha não tem tipo — bloqueio do Google e compromisso
   * marcado antes do cadastro do tipo. Inventar um aqui faria um calendário
   * externo mostrar "Consulta" para um bloco que ninguém marcou. (issue #1744)
   */
  tipo?: { id: string; slug: string; nome: string } | null;
  /**
   * COMO e ONDE se atende — o mesmo par `location_kind`/`location_details` que
   * `lib/agenda/locais.ts` rotula na tela. Entrego os VALORES, não o rótulo:
   * quem lê é um integrante externo que tem o próprio vocabulário, e o rótulo
   * em português seria uma tradução a menos para ele. (issue #1744)
   */
  local?: { tipo: string | null; descricao: string | null };
  /**
   * Negócios do funil vinculados a este compromisso (`crm_lead_links`,
   * `target_kind='appointment'` — DECISÃO 6: não há `lead_id` na linha).
   *
   * Custa uma consulta extra, então é OPÇÃO: a grade da tela não publica o
   * vínculo e não paga o preço de quem publica. (issue #1744)
   */
  leadIds?: string[];
  /**
   * Pessoas da equipe convidadas além do responsável (#4006).
   *
   * É o que deixa a tela mostrar quem mais está no compromisso — e o que
   * explica por que ele aparece na agenda de quem não é o dono.
   */
  convidadosDaEquipe?: string[];
  /** Responsáveis ADICIONAIS (#3067): conduzem junto com o dono e ocupam a agenda. */
  responsaveis?: string[];
  servico?: { occurrence_id: string; participant_name: string | null; booking_mode: string; capacity_limit: number | null; google_publication: string; pessoas: number; lugar: string | null };
}

export interface ParametrosDaLista {
  somenteColetivas?: boolean;
  contactId?: string | null;
  /** Resolvido por `crm_lead_links` — ver o aviso acima. */
  leadId?: string | null;
  /**
   * `YYYY-MM-DD`; filtra o dia inteiro.
   *
   * ⚠️ O CORTE É EM UTC, e para fuso negativo isso NÃO é o dia do usuário.
   * Medido para `America/Sao_Paulo`, dia 12: o filtro pega de 11/03 21:00 até
   * 12/03 20:59 na parede de quem olha — três horas do dia ANTERIOR entram, e as
   * três últimas do dia pedido ficam de fora. Um compromisso das 22h some da
   * lista do próprio dia.
   *
   * Quem precisa de recorte exato usa `de`/`ate`, que são INSTANTES e não têm
   * ambiguidade. `dia` fica para quem só quer um recorte grosseiro — e agora
   * sabe o que está pedindo.
   */
  dia?: string | null;
  /**
   * Recorte por PERÍODO, em instantes ISO. É o que a grade da tela usa: ela é
   * semanal e mensal (`startOfWeek`, seis semanas no mês), então `dia` não a
   * serve — e sete requisições para desenhar uma semana seria a alternativa.
   *
   * Instante em vez de data resolve o fuso na origem: quem chama calcula os
   * limites no fuso de APRESENTAÇÃO e manda o instante, sem esta função
   * precisar adivinhar em que fuso o "dia" foi pedido.
   */
  de?: string | null;
  ate?: string | null;
  ownerUserId?: string | null;
  situacao?: SituacaoDoAgendamento | null;
  /**
   * Cursor opaco devolvido em `proximo` — retoma DEPOIS do último item da
   * página anterior, pelo par `(starts_at, id)`. Um UUID não bastaria: dois
   * compromissos no mesmo minuto têm o mesmo `starts_at`, e só o id desempata.
   * (issue #1744)
   */
  depoisDe?: string | null;
  /**
   * Traz `leadIds`. Custa uma consulta extra por página, então só quem publica
   * o vínculo liga isto — a grade da tela continua sem pagar por ele.
   */
  comLeadIds?: boolean;
  limite: number;
}

export type ResultadoDaLista =
  | {
      ok: true;
      agendamentos: AgendamentoListado[];
      /**
       * Cursor para a PRÓXIMA página — `null` quando não sobrou nada além do
       * `limite`. É o que um calendário externo repassa no `depois_de` para
       * seguir lendo sem repetir item nem pular nenhum. (issue #1744)
       */
      proximo?: string | null;
    }
  | {
      ok: false;
      // `alvo_nao_e_lead`: o id veio no parâmetro `lead_id` e não é um negócio
      // do funil — quase sempre um id de CONTATO, que é o que o contexto do
      // turno chama de `lead_id`. Ver o ramo que o emite. (issue #509)
      //
      // `janela_invalida` e `cursor_invalido` são erro de QUEM CHAMA, como os
      // dois de cima: a janela passou do teto, veio invertida ou incompleta, ou
      // o cursor não é um que esta função emitiu. (issue #1744)
      codigo: "erro_interno" | "sem_alvo" | "alvo_nao_e_lead" | "janela_invalida" | "cursor_invalido";
      motivoParaOperador: string;
      motivoParaCliente: string;
    };

/**
 * O embed do PostgREST vem objeto ou array conforme o gerador de tipos; aceite
 * os dois. A DECISÃO de como a pessoa se chama não mora aqui: era uma segunda
 * função com o nome `nomeDoContato`, cadeia remontada à mão e sem a guarda de
 * identificador técnico — ela devolvia `Contato 543134@lid` onde a central
 * devolve `null`, e esse valor ia para a fala do agente sobre o compromisso.
 */
function contatoDoEmbed(
  c: ContatoNomeavel | ContatoNomeavel[] | null | undefined,
): string | null {
  return nomeDoContato(Array.isArray(c) ? (c[0] ?? null) : c);
}

// ─────────────────────────────────────────────────────────────────────────────
// O CURSOR DA LISTAGEM (issue #1744)
//
// `depois_de` é o par `(starts_at, id)` do ÚLTIMO item da página anterior, e é
// opaco de propósito: o formato é interno, e trocá-lo um dia não pode quebrar
// quem já guardou um cursor. base64url de JSON é o mesmo desenho do cursor de
// `listLeadsHandler` (`app/api/v1/leads/_handler.ts`) — duas formas diferentes
// para a mesma ideia seria a terceira lista da qual o repo avisa.
//
// O `id` não é enfeite: a ordenação é por `starts_at` e dois compromissos no
// mesmo minuto empatam. Sem o desempate, a página seguinte recomeçaria do
// primeiro dos empatados e o integrante leria o mesmo item duas vezes.
// ─────────────────────────────────────────────────────────────────────────────
export interface CursorDaLista {
  inicio: string;
  id: string;
}

export function codificarCursorDaLista(c: CursorDaLista): string {
  return Buffer.from(JSON.stringify(c), "utf8").toString("base64url");
}

export function decodificarCursorDaLista(bruto: string): CursorDaLista | null {
  try {
    const c = JSON.parse(Buffer.from(bruto, "base64url").toString("utf8")) as Partial<CursorDaLista>;
    if (typeof c.inicio !== "string" || typeof c.id !== "string") return null;
    if (Number.isNaN(new Date(c.inicio).getTime())) return null;
    return { inicio: c.inicio, id: c.id };
  } catch {
    return null;
  }
}

/**
 * O fuso da organização (`organizations.timezone`) — o que decide qual é o
 * "dia 12" para quem olha a agenda.
 *
 * `null` é a resposta de quem NÃO SABE, e é sempre seguro: sem fuso, `dia`
 * continua cortando em UTC como sempre cortou (comportamento antigo, não um
 * palpite). Falha de leitura e fuso ausente caem no mesmo ramo de propósito —
 * um `dia` errado por fuso desconhecido é ruim, um `dia` errado por engano é
 * pior, e o integrante que precisa de recorte exato tem `de`/`ate`.
 */
async function fusoDaOrganizacao(
  supabase: SupabaseClient,
  organizationId: string,
): Promise<string | null> {
  try {
    const { data, error } = await supabase
      .from("organizations")
      .select("timezone")
      .eq("id", organizationId)
      .maybeSingle();
    if (error) return null;
    const tz = (data as { timezone?: unknown } | null)?.timezone;
    return typeof tz === "string" && tz.trim() ? tz.trim() : null;
  } catch {
    return null;
  }
}

/**
 * O intervalo UTC de um dia CIVIL no fuso dado — `[início do dia, início do
 * próximo dia)`.
 *
 * O segundo limite é o início do dia SEGUINTE calculado no MESMO fuso, e não
 * `início + 24h`: no dia do horário de verão o dia tem 23 ou 25 horas, e somar
 * 24 à fecharia uma hora cedo ou deixaria uma hora a mais na lista.
 *
 * `null` quando o fuso é inexistente (`instanteDe` lança `RangeError`) — quem
 * chama cai no corte em UTC.
 */
export function janelaDoDiaNoFuso(dia: string, fuso: string): { de: string; ate: string } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dia);
  if (!m) return null;
  const [ano, mes, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  // O dia seguinte no calendário GREGORIANO (e não `+ 86400000`), para que a
  // virada de mês e de ano se resolva sozinhas antes de virar parede.
  const seguinte = new Date(Date.UTC(ano, mes - 1, d + 1));
  try {
    const de = instanteDe({ ano, mes, dia: d }, fuso);
    const ate = instanteDe(
      {
        ano: seguinte.getUTCFullYear(),
        mes: seguinte.getUTCMonth() + 1,
        dia: seguinte.getUTCDate(),
      },
      fuso,
    );
    if (Number.isNaN(de.getTime()) || Number.isNaN(ate.getTime())) return null;
    return { de: de.toISOString(), ate: ate.toISOString() };
  } catch {
    return null;
  }
}

export async function listaAgendamentos(
  supabase: SupabaseClient,
  organizationId: string,
  params: ParametrosDaLista,
): Promise<ResultadoDaLista> {
  // ─── A JANELA, ANTES DE QUALQUER COISA (issue #1744) ──────────────────────
  //
  // `de`/`ate` são INSTANTES e dispensam qualquer outro recorte: com os dois, a
  // listagem da organização inteira é permitida (é o `temAlvo` de baixo). Mas
  // a janela é também o único caminho que varre semanas de uma vez, então ela é
  // a única que pode virar uma varredura de ano inteiro por erro de chamada —
  // por isso o teto é checado AQUI, e não em cada porta: rota e ferramenta MCP
  // chamam esta mesma função, e uma régua por fora daria duas respostas.
  const veioPeriodo = params.de !== undefined && params.de !== null
    || params.ate !== undefined && params.ate !== null;
  if (veioPeriodo) {
    const de = params.de ? new Date(params.de) : null;
    const ate = params.ate ? new Date(params.ate) : null;
    const inteiro = (d: Date | null): d is Date => d !== null && !Number.isNaN(d.getTime());
    if (!inteiro(de) || !inteiro(ate)) {
      return {
        ok: false,
        codigo: "janela_invalida",
        motivoParaOperador:
          "período incompleto ou inválido: `de` e `ate` vêm JUNTOS, como instantes ISO " +
          "(ex.: 2026-09-01T00:00:00Z).",
        motivoParaCliente:
          "Preciso do início e do fim do período. Pergunte qual intervalo a pessoa quer ver e " +
          "mande os dois, com data e hora.",
      };
    }
    if (ate.getTime() <= de.getTime()) {
      return {
        ok: false,
        codigo: "janela_invalida",
        motivoParaOperador: "`ate` é anterior (ou igual) a `de`: o período tem de ir do início para o fim.",
        motivoParaCliente:
          "O fim do período ficou antes do começo. Pergunte de novo qual intervalo a pessoa quer ver.",
      };
    }
    if (ate.getTime() - de.getTime() > MAXIMO_DE_DIAS * 86_400_000) {
      return {
        ok: false,
        codigo: "janela_invalida",
        motivoParaOperador:
          `o período pedido passa de ${MAXIMO_DE_DIAS} dias. Pergunte um intervalo menor — ` +
          "uma semana por chamada é o que um calendário desenha.",
        motivoParaCliente:
          `Esse intervalo é grande demais para uma consulta só. Divida em partes de até ` +
          `${MAXIMO_DE_DIAS} dias e leia uma por vez.`,
      };
    }
  }

  const temAlvo = Boolean(
    params.contactId || params.leadId || params.dia || params.ownerUserId || (params.de && params.ate),
  );
  if (!temAlvo) {
    // Sem recorte, isto varreria a agenda inteira da organização. Recusa com ensino,
    // não lista vazia: vazio faria o modelo concluir que não há nada marcado.
    return {
      ok: false,
      codigo: "sem_alvo",
      motivoParaOperador:
        "listagem sem recorte: informe contato, lead, dia, período (de+ate) ou responsável.",
      motivoParaCliente:
        "Preciso saber de quem ou de que dia. Pergunte de qual cliente ou de qual data você quer ver os compromissos.",
    };
  }

  let idsPorLead: string[] | null = null;
  if (params.leadId) {
    // DECISÃO 6: o vínculo é polimórfico. `target_kind='appointment'` já está no CHECK
    // de `crm_lead_links` desde antes desta entrega.
    const { data, error } = await supabase
      .from("crm_lead_links")
      .select("target_id")
      .eq("organization_id", organizationId)
      .eq("lead_id", params.leadId)
      .eq("target_kind", "appointment");
    if (error) {
      return {
        ok: false,
        codigo: "erro_interno",
        motivoParaOperador: error.message,
        motivoParaCliente: "Não consegui consultar os compromissos agora. Avise que alguém da equipe confirma.",
      };
    }
    idsPorLead = (data ?? []).map((l) => String(l.target_id));
    if (idsPorLead.length === 0) {
      // ⚠️ SEM VÍNCULO, HÁ DUAS HISTÓRIAS DIFERENTES — e só uma delas pode ser
      // contada ao cliente.
      //
      // "Este negócio não tem nada marcado" é resposta CERTA, e o comentário
      // que estava aqui defendia isso com razão. Mas ela era dada TAMBÉM quando
      // o id nem é um lead — e no motor `leadId` É o `contact_id`
      // (`inbound-turn.ts:1121`, `get-lead-context.ts:193`), enquanto o campo
      // publicado no contexto do turno se chama `lead_id`. O modelo passava o
      // id do contato para cá, a busca por vínculo não achava nada, e o agente
      // NEGAVA ao cliente um compromisso que ele mesmo tinha acabado de marcar.
      //
      // Nada reclamava: consulta válida, lista vazia é legítima, e o modelo não
      // tinha como suspeitar. A consulta abaixo separa as duas histórias, e só
      // roda no ramo que já ia devolver vazio. (issue #509)
      const { data: ehLead } = await supabase
        .from("crm_leads")
        .select("id")
        .eq("organization_id", organizationId)
        .eq("id", params.leadId)
        .maybeSingle();

      if (!ehLead) {
        return {
          ok: false,
          codigo: "alvo_nao_e_lead",
          motivoParaOperador:
            `o id ${params.leadId} não é um negócio do funil. No contexto do turno, o campo ` +
            "`lead_id` carrega o id do CONTATO — para consultar os compromissos de uma pessoa, " +
            "use `contact_id`.",
          motivoParaCliente:
            "Não consegui confirmar a agenda dessa pessoa agora. NÃO diga que ela não tem nada " +
            "marcado — diga que vai confirmar com a equipe.",
        };
      }
      // Lead de verdade, sem nenhum vínculo: "nada marcado" é a resposta certa.
      return { ok: true, agendamentos: [] };
    }
  }

  // O `+ 1` é o truque do `has_more` de sempre: vendo uma linha a mais do que
  // o `limite` eu sei que sobrou página, sem contar tudo. A folga é cortada na
  // montagem da resposta, então quem chama continua recebendo no máximo `limite`.
  // #3067: a mesma consulta roda duas vezes quando há recorte por pessoa — uma para
  // o que ela atende como dona ou convidada, outra para o que ela conduz como
  // adicional (embed com apelido `meu`, `!inner`). Sem lista de ids na URL.
  const COLUNAS =
    "id, authority, external_status, external_connection_id, title, starts_at, ends_at, time_zone, status, revision, meeting_state, meeting_url, owner_user_id, contact_id, location_kind, location_details, calendar_event_types(id, name, slug), contacts(name, display_name), service_occurrence_id, participant_name, service_booking_mode, service_capacity_limit, service_party_size, service_publication_mode, google_event_id, google_local_revision, google_synced_local_revision, google_conflict, google_sync_error, team_guest_user_ids, service_space_id, calendar_resources!calendar_appointments_service_space_fk(name), calendar_appointment_responsibles(user_id)";
  const montar = async (comoAdicional: boolean) => {
  let q = supabase
    .from("calendar_appointments")
    // O tipo das linhas sai de COLUNAS: a união dos dois textos quebra o analisador
    // de `select` do supabase-js (51 erros), e `meu` só serve para filtrar.
    .select(
      (comoAdicional ? `${COLUNAS}, meu:calendar_appointment_responsibles!inner(user_id)` : COLUNAS) as typeof COLUNAS,
    )
    .eq("organization_id", organizationId)
    .order("starts_at", { ascending: true })
    // O DESEMPATE por `id` é o que faz o cursor ser determinístico: sem ele,
    // dois compromissos no mesmo instante trocam de lugar entre uma página e
    // outra e a paginação pula ou repete item. (issue #1744)
    .order("id", { ascending: true })
    .limit(params.limite + 1);

  q = q.eq("service_block", false);

  if (idsPorLead) q = q.in("id", idsPorLead);
  if (params.contactId) q = q.eq("contact_id", params.contactId);
  if (params.somenteColetivas) q = q.in("service_booking_mode", ["collective_limited", "collective_unlimited"]);
  if (params.ownerUserId) {
    /**
     * A AGENDA DE QUEM FOI CONVIDADO TAMBÉM É DELE (#4006).
     *
     * O recorte por dono existia porque o compromisso tinha um responsável e só
     * ele participava. Com convidados da equipe, "minha agenda" precisa mostrar
     * o que eu vou ATENDER (sou o dono) e o que eu fui CHAMADO a participar —
     * sem isso, a SDR marca com o closer, o closer abre a própria agenda e não
     * vê nada, que é metade do relato da issue.
     *
     * `cs` é "contém" de array no PostgREST, e o id é uuid validado a montante:
     * não há vírgula nem chave para escapar na expressão `or`.
     */
    q = comoAdicional
      ? q.eq("meu.user_id", params.ownerUserId)
      : q.or(
          `owner_user_id.eq.${params.ownerUserId},team_guest_user_ids.cs.{${params.ownerUserId}}`,
        );
  }
  if (params.situacao) q = q.eq("status", params.situacao);
  if (params.depoisDe) {
    const cursor = decodificarCursorDaLista(params.depoisDe);
    if (!cursor) {
      return {
        ok: false as const,
        codigo: "cursor_invalido" as const,
        motivoParaOperador:
          "`depois_de` não é um cursor que esta listagem emitiu. Passe `proximo` exatamente como veio, " +
          "ou comece a leitura sem cursor.",
        motivoParaCliente:
          "A leitura parou no meio e eu não consegui continuar de onde parei. Comece de novo do início.",
      };
    }
    q = q.or(
      `starts_at.gt.${cursor.inicio},and(starts_at.eq.${cursor.inicio},id.gt.${cursor.id})`,
    );
  }
  if (params.dia && !(params.de && params.ate)) {
    // ─── O DIA É DA ORGANIZAÇÃO, E NÃO DE UTC (issue #1744) ────────────────
    //
    // O corte em UTC estava escrito no próprio código: em São Paulo três horas
    // do dia ANTERIOR entravam e as três últimas do dia pedido ficavam de fora
    // — um compromisso das 22h sumia da lista do próprio dia. Agora o `dia` é
    // um dia CIVIL no `organizations.timezone`, e o filtro é o intervalo UTC
    // equivalente.
    //
    // Sem fuso legível (coluna vazia, fuso inválido, client que não lê a org)
    // o comportamento É o antigo, em UTC — degradar para o que existia é
    // melhor do que adivinhar, e `de`/`ate` continua sendo o recorte exato.
    const fuso = await fusoDaOrganizacao(supabase, organizationId);
    const janela = fuso ? janelaDoDiaNoFuso(params.dia, fuso) : null;
    if (janela) {
      q = q.gte("starts_at", janela.de).lt("starts_at", janela.ate);
    } else {
      q = q.gte("starts_at", `${params.dia}T00:00:00Z`).lt("starts_at", `${params.dia}T23:59:59.999Z`);
    }
  }
  // O período vence o dia quando os dois vêm: quem manda instante está pedindo
  // recorte exato, e sobrepor o corte grosseiro do `dia` devolveria a interseção
  // — que não é o que nenhum dos dois pediu.
  if (params.de && params.ate) {
    q = q.gte("starts_at", params.de).lt("starts_at", params.ate);
  } else if (!params.dia) {
    // ⚠️ SEM RECORTE DE TEMPO, O PISO É AGORA — e sem este `else if` a listagem
    // respondia a pergunta errada.
    //
    // A query ordena `ascending` e corta em `limite`. Sem piso, um contato com
    // mais compromissos que o limite recebia os MAIS ANTIGOS, e o de amanhã
    // ficava de fora. Medido no caminho real: 60 linhas no banco, limite 20, e a
    // consulta recém-marcada não aparecia na listagem do próprio contato.
    //
    // E é a pergunta que a ferramenta MCP declara responder: "USE ANTES DE
    // MARCAR: cliente que já tem consulta marcada não deve receber oferta de
    // horário como se não tivesse". Consulta do ano passado não responde isso.
    // A combinação limite + ordem derrotava a instrução que a própria ferramenta
    // dá ao modelo.
    //
    // Quem quiser o passado pede explicitamente por `de`/`ate` ou por `dia` —
    // os dois caminhos continuam intactos.
    q = q.gte("starts_at", new Date().toISOString());
  }

  return await q;
  };

  const respostas = await Promise.all(params.ownerUserId ? [montar(false), montar(true)] : [montar(false)]);
  const lidas = [];
  let error: { message: string } | null = null;
  for (const resposta of respostas) {
    if ("ok" in resposta) return resposta;
    if (resposta.error) error = resposta.error;
    lidas.push(...(resposta.data ?? []));
  }
  // Cada consulta já vem ordenada e cortada em `limite + 1`; juntas, sem repetir,
  // os primeiros `limite` são os mesmos de uma consulta única.
  const data = [...new Map(lidas.map((l) => [String(l.id), l])).values()];
  if (respostas.length > 1) {
    data.sort(
      (a, b) =>
        Date.parse(String(a.starts_at)) - Date.parse(String(b.starts_at)) || String(a.id).localeCompare(String(b.id)),
    );
  }
  if (error) {
    return {
      ok: false,
      codigo: "erro_interno",
      motivoParaOperador: error.message,
      motivoParaCliente: "Não consegui consultar os compromissos agora. Avise que alguém da equipe confirma.",
    };
  }

  const linhas = data ?? [];
  const temMais = linhas.length > params.limite;
  const pagina = temMais ? linhas.slice(0, params.limite) : linhas;
  const ultima = pagina[pagina.length - 1];

  // O vínculo com o negócio é uma segunda tabela (DECISÃO 6), então é uma
  // segunda consulta — paga só por quem pediu, e nunca quando a página veio
  // vazia (uma consulta contra `in ()` não diria nada).
  let vinculosPorAlvo: Map<string, string[]> | null = null;
  if (params.comLeadIds && pagina.length > 0) {
    const { data: vinculos, error: erroVinculos } = await supabase
      .from("crm_lead_links")
      .select("lead_id, target_id")
      .eq("organization_id", organizationId)
      .eq("target_kind", "appointment")
      .in("target_id", pagina.map((l) => String(l.id)));
    if (erroVinculos) {
      // Vínculo é cortesia: a listagem não pode morrer por ele. Sem mapa, os
      // itens saem com `leadIds` vazio — que é o que a tela da grade já mostra.
      vinculosPorAlvo = null;
    } else {
      vinculosPorAlvo = new Map();
      for (const v of vinculos ?? []) {
        const alvo = String((v as { target_id: unknown }).target_id);
        const lead = String((v as { lead_id: unknown }).lead_id);
        const lista = vinculosPorAlvo.get(alvo) ?? [];
        lista.push(lead);
        vinculosPorAlvo.set(alvo, lista);
      }
    }
  }

  return {
    ok: true,
    agendamentos: pagina.map((l) => {
      // O embed chega objeto ou array conforme o gerador de tipos — o mesmo
      // aviso de `contatoDoEmbed`, aqui de novo porque é o MESMO embed.
      const tipo = (Array.isArray(l.calendar_event_types)
        ? (l.calendar_event_types[0] ?? null)
        : (l.calendar_event_types ?? null)) as { id?: unknown; name?: unknown; slug?: unknown } | null;
      const texto = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);
      return {
        id: String(l.id),
        authority: l.authority ?? "local",
        external_status: l.external_status ?? null,
        external_connection_id: l.external_connection_id ?? null,
        titulo: String(l.title),
        meetingState: l.meeting_state,
        meetingUrl: l.meeting_state === "ready" ? l.meeting_url : null,
        revision:Number(l.revision),
        iniciaEm: String(l.starts_at),
        terminaEm: String(l.ends_at),
        fuso: String(l.time_zone),
        situacao: String(l.status),
        donoId: l.owner_user_id ? String(l.owner_user_id) : null,
        contatoId: l.contact_id ? String(l.contact_id) : null,
        // O ID sozinho não serve a nenhum dos dois consumidores: a grade precisa do
        // nome para dizer "com quem", e o AGENTE recebia um uuid cru onde devia
        // dizer "você já tem consulta marcada, Maria". Mesma coluna que a tela do
        // produto lê, e a MESMA decisão de nome — `lib/contacts/rotulo-do-contato.ts`,
        // não um precedente copiado de outro arquivo.
        contatoNome: contatoDoEmbed(l.contacts),
        tipo: tipo ? { id: String(tipo.id), slug: texto(tipo.slug) ?? "", nome: texto(tipo.name) ?? "" } : null,
        local: { tipo: texto(l.location_kind), descricao: texto(l.location_details) },
        leadIds: vinculosPorAlvo?.get(String(l.id)) ?? [],
        convidadosDaEquipe: Array.isArray(l.team_guest_user_ids)
          ? (l.team_guest_user_ids as unknown[]).map(String)
          : [],
        responsaveis: Array.isArray(l.calendar_appointment_responsibles)
          ? (l.calendar_appointment_responsibles as { user_id: unknown }[]).map((r) => String(r.user_id))
          : [],
        ...(l.service_occurrence_id ? { servico: { occurrence_id: String(l.service_occurrence_id), participant_name: texto(l.participant_name),
          booking_mode: String(l.service_booking_mode), capacity_limit: l.service_capacity_limit == null ? null : Number(l.service_capacity_limit),
          pessoas: Number(l.service_party_size ?? 1),
          lugar: (() => {
            const cr = l.calendar_resources;
            if (!cr) return null;
            const arr = Array.isArray(cr) ? cr : [cr];
            return arr[0]?.name ?? null;
          })(),
          google_publication: l.service_publication_mode === "none" ? "not_configured" : l.google_conflict ? "conflict" : l.google_sync_error ? "failed"
            : l.google_event_id && l.google_synced_local_revision === l.google_local_revision ? l.status === "cancelled" ? "removed" : "synced" : "pending" } } : {}),
      } satisfies AgendamentoListado;
    }),
    proximo:
      temMais && ultima
        ? codificarCursorDaLista({ inicio: String(ultima.starts_at), id: String(ultima.id) })
        : null,
  };
}


/**
 * O id do tipo a partir do SLUG — a ponte entre o que o modelo sabe e o que o
 * handler pede.
 *
 * `MarcarInput.event_type_id` é uuid, e o modelo não tem uuid: o slug existe
 * justamente para "dar à IA um handle que ela não alucina". A tradução acontece
 * aqui, uma vez, em vez de cada tool inventar a sua.
 */
export async function idDoTipoPorSlug(
  supabase: SupabaseClient,
  organizationId: string,
  slug: string,
): Promise<{ id: string; nome: string; servicoLigado?: boolean } | null> {
  const { data, error } = await supabase
    .from("calendar_event_types")
    .select("id, name, service_enabled")
    .eq("organization_id", organizationId)
    .eq("slug", slug)
    .maybeSingle();
  // Leitura que falhou não é tipo inexistente: dito assim, a recusa encerraria a chave do pedido.
  if (error) throw new ApiError(500, "internal_error", undefined, "agenda", error.message);
  return data ? { id: String(data.id), nome: String(data.name), servicoLigado: data.service_enabled === true } : null;
}


/**
 * O que uma organização OFERECE para marcar.
 *
 * ⚠️ ESTE COLETOR NASCEU DE QUATRO CÓPIAS. `calendar_event_types` era lida em
 * quatro lugares independentes, cada um com o seu recorte de colunas: o `GET`
 * de `/api/v1/agenda/tipos`, a tela de configuração, a tela que marca e o
 * `marcarAgendamentoHandler`. Nenhuma chamava a outra. É a mesma situação que
 * o cabeçalho deste arquivo descreve para os horários — e o desfecho seria o
 * mesmo: a tela e a IA respondendo por regras diferentes sobre o que a clínica
 * atende.
 *
 * ⚠️ `incluirInativos` NÃO é conveniência, é a diferença entre duas perguntas.
 * *"O que existe de cadastro?"* (tela de configuração, que precisa mostrar o
 * desativado para alguém poder reativá-lo) e *"o que dá para marcar agora?"*
 * (a IA e a tela que marca). Oferecer um tipo inativo ao modelo é beco sem
 * saída garantido: `horariosLivresDaOrg` o encontra e recusa com
 * `tipo_desativado`. Por isso o default é SÓ ATIVOS — quem quer o outro pede.
 */
export interface TipoDeAtendimento {
  /** Tipo que veio de um sistema externo (9392): marca-se lá, não aqui. */
  external_provider?: string | null;
  external_id?: string | null;
  external_connection_id?: string | null;
  /** Chave de lista e alvo de PATCH/DELETE na TELA. Nunca vai ao modelo (ver a tool). */
  id: string;
  nome: string;
  /** O handle estável que as ferramentas de agenda aceitam em `event_type_slug`. */
  slug: string;
  descricao: string | null;
  categoria: string;
  duracaoMin: number;
  /** Null uses the appointment duration to space available starts. */
  intervaloMin: number | null;
  localKind: string;
  localDetalhes: string | null;
  /** true = o compromisso nasce aguardando o cliente confirmar (`pending`). */
  precisaConfirmacao: boolean;
  ativo: boolean;
  /** Sem dono não há jornada, e sem jornada não há horário (`sem_responsavel`). */
  donoPadraoId: string | null;
  /**
   * Os quatro números da grade. Eles NÃO vão ao modelo — `horariosLivresDaOrg`
   * já os aplicou antes de devolver os horários, e repassá-los convidaria a IA a
   * recalcular o que a máquina calculou. Estão aqui porque a rota de
   * configuração os publica desde antes deste coletor existir, e campo que some
   * de uma rota `/api/v1/` é quebra de contrato.
   */
  bufferAntesMin: number;
  bufferDepoisMin: number;
  antecedenciaMinimaMin: number;
  janelaDeAgendamentoDias: number;
  /**
   * O LEMBRETE deste tipo — o que o cron `agenda-reminder` lê para decidir se
   * manda mensagem, e quantos minutos antes.
   *
   * Também NÃO vão ao modelo, e pelo mesmo motivo dos quatro acima: a IA não
   * dispara lembrete nem tem o que fazer com a antecedência dele. Estão aqui
   * porque quem administra o cadastro precisa LER o estado antes de mudá-lo —
   * uma tela que só sabe pedir "ligue" e nunca sabe se está ligado é o mesmo
   * controle decorativo, invertido.
   */
  lembreteLigado: boolean;
  /** true = sem canal que envie (ou contato sem telefone), o lembrete vai ao e-mail do contato (migration 9800). */
  lembretePorEmail?: boolean;
  /** true = a descrição do evento no Google leva o bloco do negócio (migration 9209). Desligado de fábrica. */
  levarDadosDoNegocio: boolean;
  lembreteCanalId?: string | null;
  /** Modelo aprovado para quando a janela de 24 h do cliente fechou (`lib/agenda/lembrete-por-modelo.ts`). */
  lembreteModeloId?: string | null;
  lembreteAntecedenciaMin: number;
  /** Degraus ADICIONAIS, somados ao principal. Vazio = um lembrete só. */
  lembreteDegrausExtras: number[];
  /** Texto próprio do lembrete principal. null = a frase padrão do cron. */
  lembreteMensagem: string | null;
  /** Texto de cada extra, chave = minutos antes. Vazio = nenhum extra tem texto próprio. */
  lembreteMensagens: Record<string, string>;
  /** Texto próprio da entrega do link (primeiro envio). null = a frase de fábrica. */
  entregaDoMeetMensagem?: string | null;
  /** Texto próprio da remarcação. null = a frase de fábrica da remarcação. */
  remarcacaoDoMeetMensagem?: string | null;
  /** #5154: degraus (minutos) cujo lembrete sai SEM a linha do link. Vazio = todos levam. */
  lembreteDegrausSemLink: number[];
  /** Preço padrão em centavos, ou null quando o negócio digita na hora. */
  precoPadraoCents: number | null;
  /**
   * QUEM ATENDE ESTE TIPO (#5291) — `user_id`s de
   * `calendar_service_professionals`, e vazio quando o tipo não é serviço ou
   * ninguém foi habilitado.
   *
   * Nasceu porque a visão Quadro da agenda desenhava uma linha por membro da
   * ORGANIZAÇÃO (`/api/v1/agenda/pessoas`) — vendedor, gerente e administrador
   * incluídos — e não tinha como saber quem de fato atende o tipo escolhido em
   * "Horários livres de". Lista vazia é AUSÊNCIA DE RESTRIÇÃO, não "ninguém
   * atende": organização anterior ao serviço não tem linha nenhuma nesta tabela
   * e continua vendo o quadro inteiro.
   */
  professionals: string[];
  servico?: { booking_mode: string; capacity: number | null; revision: number; publication_mode: string };
}

export type ResultadoDosTipos =
  | ({ ok: true; tipos: TipoDeAtendimento[] } & Partial<ReturnType<typeof providerContext>>)
  | {
      ok: false;
      codigo: "erro_interno";
      motivoParaOperador: string;
      motivoParaCliente: string;
    };

/**
 * As colunas do tipo de agendamento, numa lista só: a da tela de configuração e a
 * da rota. Eram duas, e a coluna que entrou em uma e não na outra fazia o
 * formulário reabrir sem o valor gravado e, ao salvar, apagá-lo.
 */
export const COLUNAS_DO_TIPO_DE_AGENDAMENTO =
  "id, name, slug, description, category, duration_minutes, slot_interval_minutes, location_kind, location_details, requires_confirmation, is_active, default_owner_user_id, buffer_before_minutes, buffer_after_minutes, minimum_notice_minutes, booking_window_days, reminder_channel_session_id, reminder_meta_template_id, reminder_enabled, reminder_email_enabled, levar_dados_do_negocio, reminder_minutes_before, reminder_extra_offsets_minutes, reminder_body, reminder_bodies, meeting_delivery_body, meeting_rescheduled_body, reminder_sem_link_offsets_minutes, default_price_cents, service_enabled, booking_mode, service_capacity, service_revision, service_publication_mode, external_provider, external_id, external_connection_id";

/**
 * Os tipos de atendimento da organização.
 *
 * ⚠️ Erro de leitura NUNCA vira lista vazia. As duas leituras são
 * indistinguíveis para quem recebe, e significam o oposto: lista vazia diz "a
 * organização não cadastrou nada" e faria o modelo anunciar ao paciente que a
 * clínica não atende. A recusa nomeada é o que leva alguém a corrigir.
 */
export async function listaTiposDeAtendimento(
  supabase: SupabaseClient,
  organizationId: string,
  opcoes?: { incluirInativos?: boolean },
): Promise<ResultadoDosTipos> {
  const incluirInativos = opcoes?.incluirInativos ?? false;
  let autoridade: Awaited<ReturnType<typeof agendaAuthority>>;
  try {
    autoridade = await agendaAuthority(supabase, organizationId);
  } catch {
    return {
      ok: false,
      codigo: "erro_interno",
      motivoParaOperador: "Não foi possível verificar quem manda na agenda.",
      motivoParaCliente: `Não consegui ver o que a agenda oferece agora. ${NAO_OFERECA}`,
    };
  }

  let q = supabase
    .from("calendar_event_types")
    .select(COLUNAS_DO_TIPO_DE_AGENDAMENTO)
    // Service role bypassa a RLS: este filtro é a única proteção no caminho da
    // ferramenta MCP (ver o cabeçalho do arquivo).
    .eq("organization_id", organizationId);
  if (!incluirInativos) q = q.eq("is_active", true);

  const { data, error } = await q.order("is_active", { ascending: false }).order("name");

  if (error) {
    return {
      ok: false,
      codigo: "erro_interno",
      motivoParaOperador: error.message,
      motivoParaCliente: `Não consegui ver o que a agenda oferece agora. ${NAO_OFERECA}`,
    };
  }

  /**
   * QUEM ATENDE CADA TIPO (#5291), numa leitura só para a organização.
   *
   * Tabela à parte porque a lista é 0..N por tipo e mora em
   * `calendar_service_professionals` (migration 0716): um embed no select acima
   * dependeria da FK composta resolver no PostgREST, e uma leitura lateral que
   * falhasse derrubaria a lista INTEIRA de tipos — que é o que a IA usa para
   * dizer o que a clínica atende. Aqui, erro é recusa nomeada, como nas outras
   * duas leituras deste coletor.
   */
  const { data: habilitados, error: erroDosHabilitados } = await supabase
    .from("calendar_service_professionals")
    .select("event_type_id, user_id, position")
    .eq("organization_id", organizationId);
  if (erroDosHabilitados) {
    return {
      ok: false,
      codigo: "erro_interno",
      motivoParaOperador: erroDosHabilitados.message,
      motivoParaCliente: `Não consegui ver o que a agenda oferece agora. ${NAO_OFERECA}`,
    };
  }
  const profissionaisPorTipo = new Map<string, Array<{ id: string; posicao: number | null }>>();
  for (const linha of habilitados ?? []) {
    const tipoId = String(linha.event_type_id);
    const item = { id: String(linha.user_id), posicao: linha.position == null ? null : Number(linha.position) };
    const lista = profissionaisPorTipo.get(tipoId);
    if (lista) lista.push(item);
    else profissionaisPorTipo.set(tipoId, [item]);
  }
  // A MESMA ordem do RPC `fn_calendar_service_read` (#5889): a posição escolhida
  // pela clínica primeiro; sem posição, a ordem determinística de hoje (user_id).
  for (const lista of profissionaisPorTipo.values()) {
    lista.sort((a, b) =>
      (a.posicao ?? Number.MAX_SAFE_INTEGER) - (b.posicao ?? Number.MAX_SAFE_INTEGER) || a.id.localeCompare(b.id));
  }

  return {
    ok: true,
    ...providerContext(autoridade),
    tipos: (data ?? []).map((t) => ({
      external_provider: t.external_provider ?? null,
      external_id: t.external_id ?? null,
      external_connection_id: t.external_connection_id ?? null,
      id: String(t.id),
      nome: String(t.name),
      slug: String(t.slug),
      descricao: t.description === null ? null : String(t.description),
      categoria: String(t.category),
      duracaoMin: Number(t.duration_minutes),
      intervaloMin: t.slot_interval_minutes == null ? null : Number(t.slot_interval_minutes),
      localKind: String(t.location_kind),
      localDetalhes: t.location_details === null ? null : String(t.location_details),
      precisaConfirmacao: Boolean(t.requires_confirmation),
      ativo: Boolean(t.is_active),
      donoPadraoId: t.default_owner_user_id === null ? null : String(t.default_owner_user_id),
      bufferAntesMin: Number(t.buffer_before_minutes),
      bufferDepoisMin: Number(t.buffer_after_minutes),
      antecedenciaMinimaMin: Number(t.minimum_notice_minutes),
      janelaDeAgendamentoDias: Number(t.booking_window_days),
      lembreteLigado: Boolean(t.reminder_enabled),
      lembretePorEmail: t.reminder_email_enabled === true,
      levarDadosDoNegocio: t.levar_dados_do_negocio === true,
      lembreteCanalId: t.reminder_channel_session_id ?? null,
      lembreteModeloId: t.reminder_meta_template_id ?? null,
      lembreteAntecedenciaMin: Number(t.reminder_minutes_before),
      lembreteDegrausExtras: Array.isArray(t.reminder_extra_offsets_minutes)
        ? t.reminder_extra_offsets_minutes.map(Number)
        : [],
      lembreteMensagem: t.reminder_body === null || t.reminder_body === undefined
        ? null
        : String(t.reminder_body),
      lembreteMensagens: lerCorposDoLembrete(t.reminder_bodies),
      entregaDoMeetMensagem:
        t.meeting_delivery_body === null || t.meeting_delivery_body === undefined
          ? null
          : String(t.meeting_delivery_body),
      remarcacaoDoMeetMensagem:
        t.meeting_rescheduled_body === null || t.meeting_rescheduled_body === undefined
          ? null
          : String(t.meeting_rescheduled_body),
      lembreteDegrausSemLink: lerDegrausSemLink(t.reminder_sem_link_offsets_minutes),
      precoPadraoCents:
        t.default_price_cents === null || t.default_price_cents === undefined
          ? null
          : Number(t.default_price_cents),
      // #5291: quem atende este tipo, para a rota e o MCP. A visão Quadro NÃO lê
      // daqui: recebe a mesma lista pelo page.tsx, que lê a tabela direto.
      professionals: (profissionaisPorTipo.get(String(t.id)) ?? []).map((p) => p.id),
      ...(t.service_enabled ? { servico: { booking_mode: String(t.booking_mode), capacity: t.service_capacity == null ? null : Number(t.service_capacity),
        revision: Number(t.service_revision), publication_mode: String(t.service_publication_mode) } } : {}),
    })),
  };
}
