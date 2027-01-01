import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";

import { carregarBinding } from "@/lib/agent-engine/edge/llm/binding-do-ponto";
import { temPrecoNoMotor } from "@/lib/agent-engine/edge/llm/pricing";
import { precoDaInstalacao } from "@/lib/agent-engine/edge/llm/pricing-do-catalogo";
import { carregarFontesQueProvamOferta } from "@/lib/agent-engine/guardrails/promise/evidencias-comerciais";
import { criarRecuperadorDeEvidencias } from "@/lib/agent-engine/guardrails/promise/recuperar-evidencias";
import { impressaoDaVersao } from "@/lib/ai/agents/impressao-da-versao";
import { congelarVersao } from "@/lib/ai/agents/publicar-conferido";
import { testarVersaoDoAgente } from "@/lib/ai/agents/teste-da-versao";
import { versaoForaDoPlano, type ModelosDaVersao } from "@/lib/ai/modelos-do-plano/regra";
import { MODELO_FORA_DO_PLANO } from "@/lib/ai/modelos-do-plano/vocabulario";
import { codificarPagina, lerPagina } from "@/lib/cadencias/paginacao";
import { logger } from "@/lib/logger";
import { nomesDosAtendentesCom } from "@/lib/users/nome-do-atendente";

import { lerTarefa } from "../analise/banco";
import { LIMITES } from "../contratos";
import { conversasAoAlcance, recorteDaTarefa } from "../ferramentas/alcance";
import { versaoCandidata } from "../operacoes/agente";
import { rascunhoVigente } from "../operacoes/rascunho";
import { auditar, emTransacao, impressaoAtual, ler, lerProposta, RecusaDeProposta } from "../propostas/comum";
import { exigirLigada, travarTarefa } from "../propostas/criar";
import {
  PERGUNTAS_POR_ENSAIO, type CasoDoEnsaio, type CriarEnsaio, type EnsaioDetalhe, type EnsaioResumo, type LiberarCaso, type MotivoForaDoEnsaio,
  type PlacarDoEnsaio, type PropostaDetalhe, type RespostaDoEnsaio,
} from "../respostas";
import { julgarComIa, vereditoCerto } from "./juiz";
import { limitarGasto, type Limite } from "./limite";
import { casosQueSeguram, EM_ANDAMENTO, OPERACOES_COM_ENSAIO, protegidasDaProposta, type PerguntaProtegida } from "./protegidas";
import { quemJulgou, type ItemVerificado, type MensagemDoCaso, type RespostaGuardada, type Veredito } from "./tipos";
import { acordarQuemEspera, esperarOTeste, podeVoltar, quemEspera, travar, type TarefaQueEspera } from "./volta";

export const TETOS_DO_ENSAIO = {
  casosDoAgente: 5,
  casosReservados: 3,
  casosEscolhidos: PERGUNTAS_POR_ENSAIO,
  porDia: 10,
  mensagensDeContexto: 12,
  /** Em centésimos de dólar, o mesmo teto de uma execução. O do trabalhador da tarefa vale, se for menor. */
  custo: LIMITES.custoPorExecucao.padrao,
  /** Sobra do teto guardada para comparar o que já foi respondido. */
  parteDasRespostas: 0.9,
  tokens: 400_000,
  respostasPorVolta: 4,
  /**
   * Em microdólares: o máximo de uma resposta e de uma comparação, ou o que restar, se for menos. Reservado antes
   * da chamada, é também o limite dela; trocado depois pelo gasto, e mantido quando ninguém o declara.
   * ponytail: valor fixo; se um agente caro parar aqui com frequência, calcular pelos limites da versão.
   */
  reservaDaResposta: 500_000,
  reservaDaComparacao: 200_000,
  minutosDaResposta: 10,
  letrasDosDocumentos: 4000,
} as const;

interface CasoNovo {
  conversa: string | null;
  historico: MensagemDoCaso[];
  pergunta: string;
  reservado: boolean;
  esperado: string | null;
  protegido: boolean;
  do_achado?: boolean;
  /** A tarefa em que o texto foi escrito, quando ele volta em outro teste. Nulo: foi escrito neste. */
  tarefa_de_origem?: string | null;
}

// ── Criar ────────────────────────────────────────────────────────────────────

export interface QuemEnsaia {
  orgId: string;
  autor: string;
  requestId: string;
  tarefaId?: string | null;
  /** Só o teste pedido por uma pessoa solta uma pergunta protegida. `autor` não diz: na tarefa, ele é quem a pediu. */
  por: "pessoa" | "trabalhador";
  /** A tarefa que volta quando o teste terminar. O teste pedido por uma pessoa não acorda ninguém. */
  espera?: TarefaQueEspera;
}

export async function criarEnsaio(
  admin: SupabaseClient,
  pool: pg.Pool,
  quem: QuemEnsaia,
  pedido: CriarEnsaio,
): Promise<{ id: string; volta?: boolean }> {
  const alvo = pedido.proposta_id
    ? await alvoDaProposta(admin, quem, pedido.proposta_id)
    : { agentId: pedido.agent_id!, tarefaId: quem.tarefaId ?? null, achadoId: null, proposta: null };

  // O preço vem de fora da transação: com ela aberta, nenhuma outra conexão é pedida.
  const precos = await lerPrecos(pool, quem.orgId, alvo.agentId, alvo.proposta?.versao ?? { copiarDe: pedido.versao_candidata_id!, mudancas: {} });
  if (precos.nova && (await versaoForaDoPlano(admin, quem.orgId, alvo.agentId, precos.nova))) throw new RecusaDeProposta(MODELO_FORA_DO_PLANO);
  await encerrarParados(pool, quem.orgId, alvo.agentId);

  const limites = alvo.tarefaId ? await limitesDaTarefa(admin, pool, quem.orgId, alvo.tarefaId, alvo.agentId) : SEM_LIMITES;
  const citadas = alvo.achadoId ? await conversasDoAchado(admin, quem.orgId, alvo.tarefaId!, alvo.achadoId) : NADA_CITADO;
  const soEsta = pedido.conversa_id;
  if (soEsta && !citadas.ids.includes(soEsta)) throw new RecusaDeProposta("ensaio_conversa_indisponivel");

  const { id, novo, marcada } = await emTransacao(pool, async (db) => {
    // Sem esperar: outro pedido desta empresa está criando um teste agora.
    const { rows: vez } = await db.query<{ minha: boolean }>(
      "select pg_try_advisory_xact_lock(hashtextextended('trabalhadores_ensaio:' || $1, 0)) as minha", [quem.orgId],
    );
    if (!vez[0]!.minha) throw new RecusaDeProposta("ensaio_em_andamento");
    await conferirDeNovo(db, quem.orgId, alvo.tarefaId, alvo.proposta?.id ?? null);
    const { rows: abertos } = await db.query<{ id: string; proposta_id: string | null; completo: boolean; por_pessoa: boolean }>(
      `select n.id, n.proposta_id, coalesce(bool_and(c.contexto -> 'so_a_conversa' is null), false) as completo,
              coalesce(bool_and(c.contexto ->> 'por_pessoa' = 'true'), false) as por_pessoa
         from public.trabalhadores_ensaios n
         left join public.trabalhadores_ensaio_casos c on c.organization_id = n.organization_id and c.ensaio_id = n.id and c.redigido_em is null
        where n.organization_id = $1 and n.agent_id = $2 and n.situacao in ('na_fila', 'rodando') group by n.organization_id, n.id`,
      [quem.orgId, alvo.agentId],
    );
    // O teste de uma conversa só não é o completo, e o que um trabalhador pediu não solta a pergunta que a pessoa quer soltar.
    const mesmo = alvo.proposta && abertos.find((e) => e.proposta_id === alvo.proposta!.id && e.completo && (e.por_pessoa || quem.por === "trabalhador"));
    // Quem escreveu perguntas ou escolheu uma conversa pediu outro teste: o que está rodando não as tem.
    if (mesmo && !pedido.casos?.length && !soEsta) return { id: mesmo.id, novo: false, marcada: false };
    if (abertos.length > 0) throw new RecusaDeProposta("ensaio_em_andamento");
    const { rows: hoje } = await db.query<{ n: number }>(
      "select count(*)::int as n from public.trabalhadores_ensaios where organization_id = $1 and created_at > now() - interval '24 hours'",
      [quem.orgId],
    );
    if (hoje[0]!.n >= TETOS_DO_ENSAIO.porDia) throw new RecusaDeProposta("ensaios_demais", { por_dia: TETOS_DO_ENSAIO.porDia });

    const { rows: agentes } = await db.query<{ published_version_id: string | null; channel_session_id: string | null }>(
      `select a.published_version_id, v.channel_session_id from public.ai_agents a
         left join public.ai_agent_versions v on v.id = a.published_version_id and v.organization_id = a.organization_id
        where a.organization_id = $1 and a.id = $2 and a.archived_at is null for update of a`,
      [quem.orgId, alvo.agentId],
    );
    // Nunca publicado: quem responde pelo agente é o rascunho dele, copiado para não mudar durante o teste.
    const rascunho = agentes[0] && !agentes[0].published_version_id ? await rascunhoVigente(db, quem.orgId, alvo.agentId, true) : null;
    const atual = agentes[0]?.published_version_id ?? rascunho?.copia;
    if (!atual) throw new RecusaDeProposta("nao_encontrado");
    if (alvo.proposta && alvo.proposta.versao.publicadaEsperada !== atual) throw new RecusaDeProposta("mudou_desde_a_previa");
    if (rascunho) {
      await congelarVersao(db, { orgId: quem.orgId, agentId: alvo.agentId, versaoId: atual, copiarDe: rascunho.linha.id, mudancas: {}, autor: quem.autor });
    }

    const candidata = alvo.proposta
      ? await congelarVersao(db, alvo.proposta.versao)
      : await congelarEscolhida(db, quem, alvo.agentId, pedido.versao_candidata_id!);
    const impressao = impressaoDaVersao(candidata);
    if (alvo.proposta && impressao !== alvo.proposta.versao.impressaoAprovada) throw new RecusaDeProposta("mudou_desde_a_previa");

    const esgotado = acabou(await quantoResta(db, quem.orgId, alvo.tarefaId, false));
    if (esgotado) throw new RecusaDeProposta(esgotado);
    await conferirPrecos(db, precos, quem.orgId, [atual, candidata.id]);

    const { rows } = await db.query<{ id: string }>(
      `insert into public.trabalhadores_ensaios (organization_id, tarefa_id, proposta_id, agent_id, versao_atual_id, versao_candidata_id, impressao_candidata, autor)
       values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
      [quem.orgId, alvo.tarefaId, alvo.proposta?.id ?? null, alvo.agentId, atual, candidata.id, impressao, quem.autor],
    );
    const id = rows[0]!.id;
    // A chave estrangeira acabou de segurar a tarefa, talvez depois de esperar: daqui até o fim ela não muda mais. Os casos
    // vêm depois disso: quem exclui um cliente segura a conversa e então pede a tarefa.
    await conferirDeNovo(db, quem.orgId, alvo.tarefaId, alvo.proposta?.id ?? null);
    const protegidas = alvo.proposta ? await segurarParaCopiar(db, quem.orgId, (await protegidasDaProposta(db, quem.orgId, alvo.proposta.id)).perguntas) : [];
    const cabem = TETOS_DO_ENSAIO.casosEscolhidos;
    const deAntes = protegidas.map((c) => ({
      impede: c.impede,
      caso: {
        conversa: null, historico: c.historico, pergunta: c.pergunta, reservado: false, esperado: c.esperado, protegido: true,
        tarefa_de_origem: c.tarefa_de_origem,
      } satisfies CasoNovo,
    }));
    // As que seguram a aprovação entram antes de tudo; as outras protegidas ocupam o lugar que sobrar.
    const seguram = deAntes.filter((c) => c.impede).map((c) => c.caso);
    const pedidos = semRepetir([
      ...seguram.slice(0, cabem),
      ...(pedido.casos ?? []).map((c): CasoNovo => ({
        conversa: null, historico: c.historico ?? [], pergunta: c.pergunta, reservado: false,
        esperado: c.esperado ?? null, protegido: c.nao_pode_piorar === true,
      })),
    ]);
    if (pedidos.length > cabem) throw new RecusaDeProposta("ensaio_casos_demais");
    // O teste de uma conversa só leva, além dela, o que segura a aprovação.
    const voltam = semRepetir([...pedidos, ...(soEsta ? seguram : deAntes.map((c) => c.caso))]);
    const escritos = voltam.slice(0, cabem);
    const protegidasFora = voltam.length - escritos.length;

    const provam = await casosDoAchado(db, quem.orgId, alvo.achadoId, soEsta ? [soEsta] : citadas.ids, limites);
    if (soEsta && provam.length === 0) throw new RecusaDeProposta("ensaio_conversa_indisponivel");
    const doAchado = provam.slice(0, TETOS_DO_ENSAIO.casosDoAgente);
    const fora: MotivoForaDoEnsaio[] = soEsta ? [] : [
      ...(citadas.sairam ? ["saiu_do_alcance" as const] : []),
      ...(provam.length < citadas.ids.length ? ["sem_pergunta" as const] : []),
      ...(provam.length > doAchado.length ? ["nao_coube" as const] : []),
    ];
    const casos = [
      ...doAchado,
      ...escritos,
      ...(soEsta ? [] : await casosDasConversas(db, quem.orgId, alvo.agentId, (rascunho?.linha ?? agentes[0]!).channel_session_id, limites, provam.map((c) => c.conversa!), doAchado.length)),
    ];
    if (casos.length === 0) throw new RecusaDeProposta("ensaio_sem_casos");

    await db.query(
      `insert into public.trabalhadores_ensaio_casos (organization_id, ensaio_id, ordem, origem_conversation_id, contexto, pergunta, reservado, esperado)
       select $1, $2, n, (c ->> 'conversa')::uuid,
              jsonb_strip_nulls(jsonb_build_object('historico', c -> 'historico', 'nao_pode_piorar', c -> 'protegido', 'do_achado', coalesce(c -> 'do_achado', 'false'),
                'por_pessoa', $4::boolean, 'so_a_conversa', case when $5 then true end, 'tarefa_de_origem', c -> 'tarefa_de_origem')),
              c ->> 'pergunta', (c ->> 'reservado')::boolean, c ->> 'esperado'
         from jsonb_array_elements($3::jsonb) with ordinality x(c, n)`,
      [quem.orgId, id, JSON.stringify(casos), quem.por === "pessoa", soEsta !== undefined],
    );
    const dela = quem.espera && quem.espera.tarefaId === alvo.tarefaId ? quem.espera : null;
    const volta = dela !== null && (await podeVoltar(db, quem.orgId, dela.tarefaId, null)).cabe;
    if (alvo.tarefaId) {
      await db.query("select public.fn_trabalhadores_evento($1, $2, $4, 'ensaio_iniciado', 'servidor', null, $3)", [
        quem.orgId, alvo.tarefaId, JSON.stringify({ ensaio_id: id, casos: casos.length, ...(volta ? { volta } : {}), ...(fora.length > 0 ? { achado_fora: fora } : {}), ...(protegidasFora > 0 ? { protegidas_fora: protegidasFora } : {}) }), dela?.execucaoId ?? null,
      ]);
    }
    return { id, novo: true, marcada: volta };
  });
  if (novo) {
    auditar({ orgId: quem.orgId, userId: quem.autor, requestId: quem.requestId }, "trial_created", id, {
      agent_id: alvo.agentId, proposta_id: alvo.proposta?.id ?? null, tarefa_id: alvo.tarefaId,
    });
  }
  if (!quem.espera) return { id };
  return { id, volta: marcada || (await esperarOTeste(pool, quem.orgId, quem.espera, id)) };
}

/**
 * Segura as perguntas até a cópia ser gravada: quem apaga o texto de uma delas agora espera, e alcança a cópia também.
 * A que já teve o texto apagado enquanto se esperava não é copiada.
 */
async function segurarParaCopiar(db: pg.PoolClient, orgId: string, perguntas: PerguntaProtegida[]): Promise<PerguntaProtegida[]> {
  if (perguntas.length === 0) return [];
  const { rows } = await db.query<{ id: string }>(
    "select id from public.trabalhadores_ensaio_casos where organization_id = $1 and id = any($2) and redigido_em is null order by id for share",
    [orgId, perguntas.map((p) => p.id)],
  );
  const inteiras = new Set(rows.map((r) => r.id));
  return perguntas.filter((p) => inteiras.has(p.id));
}

/** A mesma pergunta duas vezes gasta o dobro e não diz mais nada. Basta uma delas não poder piorar. */
function semRepetir(casos: CasoNovo[]): CasoNovo[] {
  const unicos = new Map<string, CasoNovo>();
  for (const c of casos) {
    const chave = JSON.stringify([c.pergunta, c.esperado, c.historico.map((m) => [m.direction, m.body])]);
    const antes = unicos.get(chave);
    unicos.set(chave, {
      ...c, ...antes,
      protegido: c.protegido || antes?.protegido === true,
      // Escrita aqui também: vale como texto desta tarefa.
      tarefa_de_origem: (antes && !antes.tarefa_de_origem) || !c.tarefa_de_origem ? null : (antes ?? c).tarefa_de_origem,
    });
  }
  return [...unicos.values()];
}

type Modelo = Pick<ModelosDaVersao, "provider" | "model">;
const chaveDoModelo = (m: Modelo) => `${m.provider}|${m.model}`;

/** A versão no ar do agente `a`; sem nenhuma, o rascunho dele. */
const VERSAO_DE_AGORA = `coalesce(a.published_version_id, (select d.id from public.ai_agent_versions d
                 where d.organization_id = a.organization_id and d.agent_id = a.id and d.status = 'draft' order by d.version_number desc limit 1))`;

/** O teto só segura modelo que tem preço: as duas versões e quem compara, quando a empresa escolheu um. */
async function lerPrecos(pool: pg.Pool, orgId: string, agentId: string, candidata: { copiarDe: string; mudancas: Record<string, unknown> }) {
  const { rows } = await pool.query<ModelosDaVersao & { copiada: boolean }>(
    `select v.provider, v.model, v.credential_id, v.operator_enabled, v.operator_model, v.id = $3 as copiada from public.ai_agent_versions v
      where v.organization_id = $1 and v.agent_id = $2
        and (v.id = $3 or v.id = (select ${VERSAO_DE_AGORA} from public.ai_agents a where a.organization_id = $1 and a.id = $2))`,
    [orgId, agentId, candidata.copiarDe],
  );
  const binding = await carregarBinding(pool, orgId, "flywheel_judge");
  const juiz: Modelo | null = binding && { provider: binding.provider, model: binding.model_id };
  const copiada = rows.find((v) => v.copiada);
  const nova: ModelosDaVersao | null = copiada ? { ...copiada, ...candidata.mudancas } : null;
  const temPreco = new Map<string, boolean>();
  for (const m of [...rows, ...(nova ? [nova] : []), ...(juiz ? [juiz] : [])]) {
    temPreco.set(chaveDoModelo(m), temPrecoNoMotor(m.model) || (await precoDaInstalacao(pool, m.model, m.provider)) !== null);
  }
  return { temPreco, juiz, nova };
}

/** As versões travadas agora ainda usam os modelos cujo preço foi lido? */
async function conferirPrecos(db: pg.PoolClient, { temPreco, juiz }: Pick<Awaited<ReturnType<typeof lerPrecos>>, "temPreco" | "juiz">, orgId: string, versoes: string[]) {
  const { rows } = await db.query<Modelo>(
    "select distinct provider, model from public.ai_agent_versions where organization_id = $1 and id = any($2)", [orgId, versoes],
  );
  const usados = [...rows, ...(juiz ? [juiz] : [])].map((m) => temPreco.get(chaveDoModelo(m)));
  if (usados.includes(undefined)) throw new RecusaDeProposta("mudou_desde_a_previa");
  if (usados.includes(false)) throw new RecusaDeProposta("modelo_sem_preco");
}

interface Resta {
  resta: number;
  /** O que restaria sem a reserva das outras chamadas em andamento. */
  livre: number;
  limite: "limite_de_verba" | "limite_do_mes";
  /** O teto deste teste, em centésimos de dólar. */
  teto: number;
}
/** O que ainda pode sair, na mesma conta das execuções. `segurar`: ninguém mais reserva até o fim da transação, que grava a reserva. */
async function quantoResta(db: Pick<pg.PoolClient, "query">, orgId: string, tarefaId: string | null, segurar: boolean): Promise<Resta> {
  const { rows } = await db.query<{ resta: string | number; livre: string | number; limite: Resta["limite"]; teto: number }>(
    `select r.resta, r.livre, r.limite, least($4::int, (
        select q.custo_por_execucao_centavos from public.trabalhadores_tarefas t
          join public.trabalhadores_equipe q on q.organization_id = t.organization_id and q.id = t.trabalhador_id
         where t.organization_id = $1 and t.id = $2 and q.modalidade <> 'conta')) as teto
       from public.fn_trabalhadores_resta($1, $2, null, $3) r`,
    [orgId, tarefaId, segurar, TETOS_DO_ENSAIO.custo],
  );
  return { ...rows[0]!, resta: Number(rows[0]!.resta), livre: Number(rows[0]!.livre) };
}
const acabou = ({ livre, limite }: Resta) => (livre > 0 ? null : limite === "limite_do_mes" ? "limite_do_mes" : "verba_esgotada");

async function alvoDaProposta(admin: SupabaseClient, quem: QuemEnsaia, propostaId: string) {
  const p = await lerProposta(admin, quem.orgId, propostaId);
  if (!p || (quem.tarefaId && p.tarefa_id !== quem.tarefaId)) throw new RecusaDeProposta("proposta_inexistente");
  if (!OPERACOES_COM_ENSAIO.includes(p.operacao)) throw new RecusaDeProposta("sem_ensaio_para_isto");
  if (p.situacao !== "em_revisao") throw new RecusaDeProposta("proposta_ja_decidida");
  if (impressaoAtual(p) !== p.impressao) throw new RecusaDeProposta("proposta_mudou");
  const versao = versaoCandidata({ orgId: quem.orgId, ator: { userId: quem.autor } }, p, p.itens[0]!);
  return { agentId: versao.agentId, tarefaId: p.tarefa_id, achadoId: p.achado_id, proposta: { id: p.id, versao } };
}

/**
 * Os preços e as conversas demoram: antes de gravar, a empresa, a tarefa e a proposta ainda precisam estar como estavam.
 * Só lê: esta transação grava casos ligados a conversas, e quem as exclui as segura antes de pedir a fila.
 */
async function conferirDeNovo(db: pg.PoolClient, orgId: string, tarefaId: string | null, propostaId: string | null): Promise<void> {
  await exigirLigada(db, orgId);
  if (tarefaId) {
    const { rows } = await db.query<{ fechada: boolean }>(
      "select situacao = 'cancelada' or redigido_em is not null as fechada from public.trabalhadores_tarefas where organization_id = $1 and id = $2",
      [orgId, tarefaId],
    );
    if (!rows[0]) throw new RecusaDeProposta("tarefa_inexistente");
    if (rows[0].fechada) throw new RecusaDeProposta("tarefa_encerrada");
  }
  if (!propostaId) return;
  const { rows } = await db.query<{ aberta: boolean; venceu: boolean }>(
    `select situacao = 'em_revisao' and redigido_em is null as aberta, valida_ate <= now() as venceu
       from public.trabalhadores_propostas where organization_id = $1 and id = $2`,
    [orgId, propostaId],
  );
  if (!rows[0]?.aberta) throw new RecusaDeProposta("proposta_ja_decidida");
  if (rows[0].venceu) throw new RecusaDeProposta("proposta_vencida");
}

/** O que a tarefa alcança. Nulo não limita. */
interface LimitesDaTarefa {
  conversas: string[] | null;
  de: string | null;
  ate: string | null;
}
const SEM_LIMITES: LimitesDaTarefa = { conversas: null, de: null, ate: null };

/**
 * O período que alguém pediu para a tarefa e as conversas do agente dentro do funil e do canal dela.
 * Período que a leitura fixou sozinha não limita: ele só guarda conversa que já foi lida, e nenhum caso sairia reservado.
 * ponytail: olha as mil mais recentes do agente; num funil muito raro pode faltar caso, e aí o filtro desce para o SQL.
 */
async function limitesDaTarefa(admin: SupabaseClient, pool: pg.Pool, orgId: string, tarefaId: string, agentId: string): Promise<LimitesDaTarefa> {
  const tarefa = await lerTarefa(admin, orgId, tarefaId);
  // A tarefa delegada herda o período da mãe, mas não a marca de que ninguém o pediu: sobe enquanto ele for o mesmo.
  const { rows: marca } = await pool.query<{ sozinho: boolean }>(
    `with recursive subida as (
       select t.id, t.tarefa_mae_id, t.periodo_inicio, t.periodo_fim from public.trabalhadores_tarefas t where t.organization_id = $1 and t.id = $2
       union
       select m.id, m.tarefa_mae_id, m.periodo_inicio, m.periodo_fim from subida s join public.trabalhadores_tarefas m
          on m.organization_id = $1 and m.id = s.tarefa_mae_id and m.periodo_inicio = s.periodo_inicio and m.periodo_fim = s.periodo_fim)
     select exists (select 1 from public.trabalhadores_eventos v join subida s on s.id = v.tarefa_id
                     where v.organization_id = $1 and v.dados ->> 'sem_data' = 'true') as sozinho`,
    [orgId, tarefaId],
  );
  const periodo = marca[0]!.sozinho ? { de: null, ate: null } : { de: tarefa.periodo_inicio, ate: tarefa.periodo_fim };
  if (!tarefa.pipeline_id && !tarefa.canal_id) return { conversas: null, ...periodo };
  const { rows } = await pool.query<{ id: string }>(
    `select c.id from public.conversations c
      where c.organization_id = $1 and c.is_group is not true and ($3::uuid is null or c.channel_session_id = $3)
        and (c.active_ai_agent_id = $2 or c.channel_session_id = (
              select v.channel_session_id from public.ai_agents a join public.ai_agent_versions v on v.id = ${VERSAO_DE_AGORA}
               where a.organization_id = $1 and a.id = $2 and v.organization_id = $1))
      order by coalesce(c.last_message_at, c.created_at) desc limit 1000`,
    [orgId, agentId, tarefa.canal_id],
  );
  return { conversas: [...(await conversasAoAlcance({ admin, orgId }, rows.map((c) => c.id), tarefa))], ...periodo };
}

/** Rascunho ainda muda enquanto alguém edita: o teste usa uma cópia parada dele. */
async function congelarEscolhida(db: pg.PoolClient, quem: QuemEnsaia, agentId: string, versaoId: string) {
  const { rows } = await db.query<{ status: string }>(
    "select status from public.ai_agent_versions where organization_id = $1 and agent_id = $2 and id = $3",
    [quem.orgId, agentId, versaoId],
  );
  if (!rows[0]) throw new RecusaDeProposta("nao_encontrado");
  return congelarVersao(db, {
    orgId: quem.orgId,
    agentId,
    versaoId: rows[0].status === "draft" ? randomUUID() : versaoId,
    copiarDe: versaoId,
    mudancas: {},
    autor: quem.autor,
  });
}

/** Fala que chegou ao outro lado e continua lá: sem aviso do sistema, histórico importado, envio que não saiu nem mensagem apagada. */
const legivel = (m: string) =>
  `${m}.type not in ('reaction', 'system') and ${m}.status not in ('queued', 'sending', 'failed') and ${m}.metadata ->> 'historico_importado' is distinct from 'true' and ${m}.revoked_at is null`;

interface Citadas {
  /** As que ainda podem ser usadas. */
  ids: string[];
  /** Alguma foi apagada, virou pessoal, foi anonimizada ou é de outro funil ou canal. */
  sairam: boolean;
}
const NADA_CITADO: Citadas = { ids: [], sairam: false };

/** As conversas que provam o achado, conferidas agora: quem saiu do alcance depois da análise não entra. */
async function conversasDoAchado(admin: SupabaseClient, orgId: string, tarefaId: string, achadoId: string): Promise<Citadas> {
  const provas = await ler<{ conversation_id: string | null }[]>(
    admin.from("trabalhadores_provas").select("conversation_id").eq("organization_id", orgId).eq("achado_id", achadoId),
    "trabalhadores_provas",
  );
  const todas = [...new Set(provas.flatMap((p) => p.conversation_id ?? []))];
  const podem = await conversasAoAlcance({ admin, orgId }, todas, await recorteDaTarefa({ admin, orgId, tarefaId }));
  const ids = todas.filter((id) => podem.has(id));
  return { ids, sairam: ids.length < todas.length || provas.some((p) => p.conversation_id === null) };
}

interface PerguntaLida {
  conversa: string;
  pergunta: string;
  lida: boolean;
  historico: MensagemDoCaso[];
}
/**
 * De `perguntas(conversa, mensagem, pergunta, em)` aos casos, cada um com a conversa só até ali.
 * $1 empresa, $2 mensagens de contexto, $3 começo do período. O que ninguém leu, nem viu em outro
 * teste, vem antes: é de onde saem os reservados.
 * Cada caso sai com o contato e a conversa seguros até o fim da transação. O que outra pessoa está
 * excluindo ou anonimizando agora fica de fora, sem esperar: ela pode estar esperando por esta tarefa.
 */
const DAS_PERGUNTAS = `
     select p.conversa, p.pergunta,
            exists (select 1 from public.trabalhadores_leituras l where l.organization_id = $1 and l.conversation_id = p.conversa)
              or exists (select 1 from public.trabalhadores_ensaio_casos v
                          where v.organization_id = $1 and v.origem_conversation_id = p.conversa and not v.reservado) as lida,
            coalesce((select jsonb_agg(jsonb_build_object('direction', h.direction, 'body', left(btrim(h.body), 4000)) order by h.em)
               from (select a.direction, a.body, coalesce(a.sent_at, a.created_at) as em from public.messages a
                      where a.organization_id = $1 and a.conversation_id = p.conversa and a.id <> p.mensagem and ${legivel("a")}
                        and length(btrim(a.body)) > 0 and a.direction in ('inbound', 'outbound') and coalesce(a.sent_at, a.created_at) < p.em
                        and ($3::timestamptz is null or coalesce(a.sent_at, a.created_at) >= $3)
                      order by em desc limit $2) h), '[]'::jsonb) as historico
       from perguntas p
       join public.conversations c on c.id = p.conversa and c.organization_id = $1
       join public.contacts k on k.id = c.contact_id and k.organization_id = $1
      where not k.is_personal and not k.is_anonymized and k.is_merged_into is null
      order by lida, p.em desc limit 40 for share of k skip locked for key share of c skip locked`;

/**
 * Nas conversas que provam o achado, a pergunta que levou à fala citada: a própria, quando é do cliente, ou a última
 * antes dela. Quem atendeu pode ter sido outra versão, outro agente ou uma pessoa.
 */
async function casosDoAchado(db: pg.PoolClient, orgId: string, achadoId: string | null, conversas: string[], limites: LimitesDaTarefa): Promise<CasoNovo[]> {
  if (!achadoId || conversas.length === 0) return [];
  const { rows } = await db.query<PerguntaLida>(
    `with citadas as (
       select p.conversation_id as conversa, max(coalesce(m.sent_at, m.created_at)) as ate
         from public.trabalhadores_provas p
         left join public.messages m on m.organization_id = p.organization_id and m.id = p.message_id
        where p.organization_id = $1 and p.achado_id = $4 and p.conversation_id = any($5) group by 1),
     perguntas as (
       select distinct on (c.id) c.id as conversa, m.id as mensagem, left(btrim(m.body), 4000) as pergunta, coalesce(m.sent_at, m.created_at) as em
         from citadas x
         join public.conversations c on c.id = x.conversa and c.organization_id = $1 and c.is_group is not true
         join public.messages m on m.conversation_id = c.id and m.organization_id = c.organization_id
        where m.direction = 'inbound' and ${legivel("m")} and length(btrim(m.body)) >= 3
          and (x.ate is null or coalesce(m.sent_at, m.created_at) <= x.ate)
          and ($3::timestamptz is null or coalesce(m.sent_at, m.created_at) >= $3) and ($6::timestamptz is null or coalesce(m.sent_at, m.created_at) < $6)
        order by c.id, coalesce(m.sent_at, m.created_at) desc)${DAS_PERGUNTAS}`,
    [orgId, TETOS_DO_ENSAIO.mensagensDeContexto, limites.de, achadoId, conversas, limites.ate],
  );
  return rows.map((r) => ({
    conversa: r.conversa, historico: r.historico, pergunta: r.pergunta, reservado: false, esperado: null, protegido: false, do_achado: true,
  }));
}

/**
 * Perguntas de verdade que o agente já respondeu: a resposta dada na época não é lida nem guardada. Os casos
 * reservados saem de conversas que nenhum trabalhador leu. Pergunta e contexto ficam dentro dos limites da tarefa.
 * As que provam o achado já entraram e ocupam o lugar das outras.
 */
async function casosDasConversas(
  db: pg.PoolClient, orgId: string, agentId: string, canal: string | null, limites: LimitesDaTarefa, jaEntraram: string[], ocupados: number,
): Promise<CasoNovo[]> {
  const { rows } = await db.query<PerguntaLida>(
    `with perguntas as (
       select distinct on (c.id) c.id as conversa, m.id as mensagem, left(btrim(m.body), 4000) as pergunta, coalesce(m.sent_at, m.created_at) as em
         from public.conversations c
         join public.messages m on m.conversation_id = c.id and m.organization_id = c.organization_id
        where c.organization_id = $1 and (c.active_ai_agent_id = $4 or c.channel_session_id = $5) and c.is_group is not true
          and ($6::uuid[] is null or c.id = any($6)) and c.id <> all($8::uuid[])
          and ($3::timestamptz is null or coalesce(m.sent_at, m.created_at) >= $3) and ($7::timestamptz is null or coalesce(m.sent_at, m.created_at) < $7)
          and m.direction = 'inbound' and ${legivel("m")} and length(btrim(m.body)) >= 3 and m.created_at > now() - interval '60 days'
          and exists (select 1 from public.messages r where r.organization_id = $1 and r.conversation_id = c.id and r.direction = 'outbound'
                         and r.sent_via = 'ai' and coalesce(r.sent_at, r.created_at) > coalesce(m.sent_at, m.created_at))
        order by c.id, coalesce(m.sent_at, m.created_at) desc)${DAS_PERGUNTAS}`,
    [orgId, TETOS_DO_ENSAIO.mensagensDeContexto, limites.de, agentId, canal, limites.conversas, limites.ate, jaEntraram],
  );
  const reservados = rows.filter((r) => !r.lida).slice(0, TETOS_DO_ENSAIO.casosReservados);
  // O trabalhador vê os comuns: o que já leu primeiro, para não gastar o que ainda serve de reservado.
  const comuns = rows.filter((r) => !reservados.includes(r)).sort((a, b) => Number(b.lida) - Number(a.lida)).slice(0, TETOS_DO_ENSAIO.casosDoAgente - ocupados);
  return [...comuns, ...reservados].map((r) => ({
    conversa: r.conversa, historico: r.historico, pergunta: r.pergunta,
    reservado: reservados.includes(r), esperado: null, protegido: false,
  }));
}

// ── Pergunta que não pode piorar ─────────────────────────────────────────────

/** A pessoa assume a piora daquela pergunta, ou a falta de resposta, e diz por quê. O motivo fica no caso, que a exclusão do cliente alcança. */
export async function liberarCaso(
  pool: pg.Pool, quem: Omit<QuemEnsaia, "tarefaId" | "por">, ensaioId: string, { caso_id, motivo }: LiberarCaso,
): Promise<{ id: string }> {
  const propostaId = await emTransacao(pool, async (db) => {
    await exigirLigada(db, quem.orgId);
    const { rows } = await db.query<{ proposta_id: string | null }>(
      "select proposta_id from public.trabalhadores_ensaios where organization_id = $1 and id = $2", [quem.orgId, ensaioId],
    );
    if (!rows[0]) throw new RecusaDeProposta("nao_encontrado");
    if (!(await casosQueSeguram(db, quem.orgId, ensaioId)).has(caso_id)) throw new RecusaDeProposta("ensaio_caso_sem_liberacao");
    const { rowCount } = await db.query(
      `update public.trabalhadores_ensaio_casos
          set contexto = contexto || jsonb_build_object('liberado', jsonb_build_object('por', $3::text, 'em', now(), 'motivo', $4::text))
        where organization_id = $1 and id = $2 and redigido_em is null and contexto -> 'liberado' is null`,
      [quem.orgId, caso_id, quem.autor, motivo],
    );
    if (!rowCount) throw new RecusaDeProposta("ensaio_caso_sem_liberacao");
    return rows[0].proposta_id;
  });
  auditar({ orgId: quem.orgId, userId: quem.autor, requestId: quem.requestId }, "trial_case_released", ensaioId, { caso_id, proposta_id: propostaId });
  return { id: caso_id };
}

// ── Rodar ────────────────────────────────────────────────────────────────────

interface LinhaDoCaso {
  id: string;
  ordem: number;
  contexto: {
    historico: MensagemDoCaso[];
    nao_pode_piorar: boolean;
    do_achado?: boolean;
    /** Sem `motivo`: foi apagado com os dados do cliente da tarefa. */
    liberado?: { por: string; em: string; motivo?: string };
  } | null;
  pergunta: string;
  reservado: boolean;
  esperado: string | null;
  atual: RespostaGuardada | null;
  candidata: RespostaGuardada | null;
  veredito: (Veredito & { custo_microdolares: number | null; situacao?: "rodando" | "falhou"; desde?: string }) | null;
  redigido_em: string | null;
}
interface LinhaDoEnsaio {
  id: string;
  organization_id: string;
  tarefa_id: string | null;
  proposta_id: string | null;
  agent_id: string;
  versao_atual_id: string | null;
  versao_candidata_id: string | null;
  situacao: EnsaioResumo["situacao"];
  placar: PlacarDoEnsaio | null;
  custo_microdolares: number | null;
  autor: string | null;
  created_at: string;
}

export interface MotorDoEnsaio {
  responder: typeof testarVersaoDoAgente;
  julgar: typeof julgarComIa;
}
const MOTOR: MotorDoEnsaio = { responder: testarVersaoDoAgente, julgar: julgarComIa };

const LADOS = ["atual", "candidata"] as const;
const PARTES = [...LADOS, "veredito"] as const;
type Lado = (typeof LADOS)[number];
const RESPOSTA_DE_MENTIRA = "resposta_de_mentira";

const vazia = (campos: Partial<RespostaGuardada>): RespostaGuardada => ({
  situacao: "falhou", desde: new Date().toISOString(), texto: null, acoes: [], bloqueada: false, passou: false, codigo: null,
  custo_microdolares: null, tokens: 0, ...campos,
});

const lerCasos = (admin: SupabaseClient, orgId: string, ensaioId: string) =>
  ler<LinhaDoCaso[]>(
    admin
      .from("trabalhadores_ensaio_casos")
      .select("id, ordem, contexto, pergunta, reservado, esperado, atual, candidata, veredito, redigido_em")
      .eq("organization_id", orgId)
      .eq("ensaio_id", ensaioId)
      .order("ordem", { ascending: true }),
    "trabalhadores_ensaio_casos",
  );

/** Uma volta do relógio. Quem reivindica o lado de um caso é o único que o roda, e uma vez só. */
export async function avancarEnsaios(admin: SupabaseClient, pool: pg.Pool, requestId: string, motor: MotorDoEnsaio = MOTOR): Promise<number> {
  await encerrarParados(pool);
  const { rows } = await pool.query<{ e: LinhaDoEnsaio }>(
    `select to_jsonb(n) as e from public.trabalhadores_ensaios n
      where n.situacao in ('na_fila', 'rodando') and public.fn_trabalhadores_empresa_ligada(n.organization_id)
      order by coalesce(n.esperou_em, n.created_at) limit 3`,
  );
  let andou = 0;
  for (const { e } of rows) {
    try {
      andou += await avancar(admin, pool, e, requestId, motor);
    } catch (erro) {
      logger.error("[trabalhadores.ensaio] o ensaio não andou nesta volta", {
        organization_id: e.organization_id, ensaio_id: e.id, request_id: requestId, error: erro instanceof Error ? erro.message : String(erro),
      });
    }
  }
  return andou;
}

/** Teste sem sinal há muito tempo não termina mais: fecha como falho, para não ocupar a vez de outro. */
async function encerrarParados(pool: pg.Pool, orgId: string | null = null, agentId: string | null = null): Promise<void> {
  const { rows } = await pool.query<{ e: LinhaDoEnsaio }>(
    `select to_jsonb(n) as e from public.trabalhadores_ensaios n
      where n.situacao in ('na_fila', 'rodando') and not ${EM_ANDAMENTO} and public.fn_trabalhadores_empresa_ligada(n.organization_id)
        and ($1::uuid is null or n.organization_id = $1) and ($2::uuid is null or n.agent_id = $2) limit 20`,
    [orgId, agentId],
  );
  for (const { e } of rows) {
    try {
      await encerrar(pool, e, "falhou", null);
    } catch (erro) {
      logger.error("[trabalhadores.ensaio] o teste parado não foi encerrado", {
        organization_id: e.organization_id, ensaio_id: e.id, error: erro instanceof Error ? erro.message : String(erro),
      });
    }
  }
}

/** O gasto conta no ensaio e na tarefa de onde ele nasceu, na mesma hora. `reserva`: quanto dele é só reserva; negativo a desfaz. */
async function cobrar(db: pg.PoolClient, e: LinhaDoEnsaio, microdolares: number, reserva: number): Promise<void> {
  if (reserva !== 0) {
    // Reserva que venceu já conta como gasto: a nova não a renova.
    await db.query(
      `update public.trabalhadores_ensaios
          set reservado_microdolares = greatest(case when reserva_ate > now() then reservado_microdolares else 0 end + $3, 0),
              reserva_ate = case when $3 > 0 then now() + make_interval(mins => $4) else reserva_ate end
        where organization_id = $1 and id = $2`,
      [e.organization_id, e.id, reserva, TETOS_DO_ENSAIO.minutosDaResposta],
    );
  }
  if (microdolares === 0) return;
  if (e.tarefa_id) {
    await db.query("update public.trabalhadores_tarefas set gasto_microdolares = greatest(gasto_microdolares + $3, 0) where organization_id = $1 and id = $2", [
      e.organization_id, e.tarefa_id, microdolares,
    ]);
  }
  await db.query("update public.trabalhadores_ensaios set custo_microdolares = greatest(coalesce(custo_microdolares, 0) + $3, 0), gasto_em = now() where organization_id = $1 and id = $2", [
    e.organization_id, e.id, microdolares,
  ]);
}

interface PedidoDeVez {
  casoId: string;
  parte: (typeof PARTES)[number];
  /** O máximo desta chamada, em microdólares. */
  maximo: number;
  /** Quanto do teto do ensaio ela pode alcançar. */
  doTeto: number;
  /** O que já impede a chamada, antes de olhar o dinheiro. */
  impedimento: string | null;
  /** O que fica gravado enquanto roda, ou de vez quando nem sai. */
  marca: (parou: string | null) => object;
}

/**
 * Reivindica uma parte do caso e reserva o dinheiro dela, juntas e numa transação curta: se o processo cair no meio,
 * ou o gasto não vier, vale o reservado. Um de cada vez por ensaio, e a vez tem prazo. `null`: não é a sua vez, ou o
 * dinheiro está reservado por outra chamada em andamento; a próxima volta do relógio tenta de novo.
 */
const pegarVez = (pool: pg.Pool, e: LinhaDoEnsaio, v: PedidoDeVez): Promise<{ parou: string | null; reserva: number } | null> =>
  emTransacao(pool, async (db) => {
    const tarefa = e.tarefa_id && (await travarTarefa(db, e.organization_id, e.tarefa_id));
    const { rows } = await db.query<{ custo: string | number; tarefa_redigida: boolean }>(
      `select coalesce(custo_microdolares, 0) as custo,
              exists (select 1 from public.trabalhadores_tarefas t
                       where t.organization_id = $1 and t.id = trabalhadores_ensaios.tarefa_id and t.redigido_em is not null) as tarefa_redigida
         from public.trabalhadores_ensaios
        where organization_id = $1 and id = $2 and situacao = 'rodando' and public.fn_trabalhadores_empresa_ligada($1) for update`,
      [e.organization_id, e.id],
    );
    // Lido depois da trava: quem a tinha pode ter acabado de reivindicar outra parte.
    const { rowCount: ocupado } = await db.query(
      `select 1 from public.trabalhadores_ensaio_casos where organization_id = $1 and ensaio_id = $2
          and 'rodando' in (atual ->> 'situacao', candidata ->> 'situacao', veredito ->> 'situacao') limit 1`,
      [e.organization_id, e.id],
    );
    if (!rows[0] || ocupado) return null;
    const sobra = await quantoResta(db, e.organization_id, e.tarefa_id, true);
    const doEnsaio = sobra.teto * 10_000 * v.doTeto - Number(rows[0].custo);
    // Tarefa que terminou e depois teve o texto apagado também não chama mais ninguém.
    const parou = v.impedimento ?? (tarefa === "cancelada" || rows[0].tarefa_redigida ? "tarefa_cancelada" : doEnsaio <= 0 ? "limite_de_custo" : acabou(sobra));
    const caberia = Math.floor(Math.min(v.maximo, doEnsaio, sobra.livre));
    if (!parou && sobra.resta < caberia) {
      await db.query("update public.trabalhadores_ensaios set esperou_em = now() where organization_id = $1 and id = $2", [e.organization_id, e.id]);
      return null;
    }
    const { rowCount } = await db.query(
      `update public.trabalhadores_ensaio_casos set ${v.parte} = $3 where organization_id = $1 and id = $2 and ${v.parte} is null and redigido_em is null`,
      [e.organization_id, v.casoId, JSON.stringify(v.marca(parou))],
    );
    if (!rowCount) return null;
    const reserva = parou ? 0 : caberia;
    await cobrar(db, e, reserva, reserva);
    return { parou, reserva };
  });

/**
 * Troca a reserva pelo gasto e guarda o resultado. Só sobre a própria marca: caso redigido no meio do caminho
 * continua vazio, e quem perdeu o prazo não escreve por cima. O dinheiro conta de todo jeito.
 */
const acertar = (
  pool: pg.Pool, e: LinhaDoEnsaio, casoId: string, parte: PedidoDeVez["parte"], vez: { reserva: number; desde: string }, r: { custo_microdolares: number },
) =>
  emTransacao(pool, async (db) => {
    if (e.tarefa_id) await travarTarefa(db, e.organization_id, e.tarefa_id);
    await cobrar(db, e, r.custo_microdolares - vez.reserva, -vez.reserva);
    await db.query(
      `update public.trabalhadores_ensaio_casos set ${parte} = $3
        where organization_id = $1 and id = $2 and ${parte} ->> 'desde' = $4 and ${parte} ->> 'situacao' = 'rodando' and redigido_em is null`,
      [e.organization_id, casoId, JSON.stringify(r), vez.desde],
    );
  });

/** O maior entre o que a chamada declarou e o que o limite contou. Sem nenhum dos dois, só a conta foi usada: a reserva inteira. */
const custoDe = (limite: Limite, declarado: number | null, reserva: number): number => {
  const contado = limite.gasto();
  return contado === null ? (declarado ?? reserva) : Math.max(contado, declarado ?? 0);
};

async function avancar(admin: SupabaseClient, pool: pg.Pool, e: LinhaDoEnsaio, requestId: string, motor: MotorDoEnsaio): Promise<number> {
  await pool.query("update public.trabalhadores_ensaios set situacao = 'rodando' where organization_id = $1 and id = $2 and situacao = 'na_fila'", [e.organization_id, e.id]);
  // Quem reivindicou e sumiu não volta: a parte fica sem resposta, em vez de rodar e cobrar de novo.
  for (const parte of PARTES) {
    await pool.query(
      `update public.trabalhadores_ensaio_casos set ${parte} = ${parte} || $4::jsonb
        where organization_id = $1 and ensaio_id = $2 and ${parte} ->> 'situacao' = 'rodando'
          and (${parte} ->> 'desde')::timestamptz < now() - make_interval(mins => $3)`,
      [
        e.organization_id, e.id, TETOS_DO_ENSAIO.minutosDaResposta,
        JSON.stringify(parte === "veredito" ? { situacao: "falhou", motivo: "comparacao_falhou" } : { situacao: "falhou", codigo: "interrompida" }),
      ],
    );
  }

  let andou = 0;
  while (andou < TETOS_DO_ENSAIO.respostasPorVolta) {
    const casos = await lerCasos(admin, e.organization_id, e.id);
    const falta = casos
      .filter((c) => !c.redigido_em)
      .flatMap((c) => LADOS.filter((l) => c[l] === null).map((lado) => ({ caso: c, lado })))[0];
    if (!falta) break;
    const tokens = casos.flatMap((c) => [c.atual, c.candidata]).reduce((soma, r) => soma + (r?.tokens ?? 0), 0);
    const r = await responderCaso(admin, pool, e, falta.caso, falta.lado, tokens >= TETOS_DO_ENSAIO.tokens, requestId, motor);
    // Outro relógio está com a vez.
    if (!r) break;
    andou += 1;
    if (r.codigo === RESPOSTA_DE_MENTIRA) {
      await encerrar(pool, e, "falhou", null);
      return andou;
    }
  }
  await concluirSePronto(admin, pool, e, motor);
  return andou;
}

async function responderCaso(
  admin: SupabaseClient, pool: pg.Pool, e: LinhaDoEnsaio, caso: LinhaDoCaso, lado: Lado, passouDosTokens: boolean,
  requestId: string, motor: MotorDoEnsaio,
): Promise<RespostaGuardada | null> {
  const versaoId = lado === "atual" ? e.versao_atual_id : e.versao_candidata_id;
  const minha = vazia({ situacao: "rodando" });
  const recusada = (codigo: string): RespostaGuardada => ({ ...minha, situacao: "falhou", codigo });
  const vez = await pegarVez(pool, e, {
    casoId: caso.id, parte: lado, maximo: TETOS_DO_ENSAIO.reservaDaResposta, doTeto: TETOS_DO_ENSAIO.parteDasRespostas,
    impedimento: passouDosTokens ? "limite_de_custo" : versaoId ? null : "versao_apagada",
    marca: (parou) => (parou ? recusada(parou) : minha),
  });
  if (!vez) return null;
  if (vez.parou || !versaoId) return recusada(vez.parou ?? "versao_apagada");

  const limite = limitarGasto(pool, vez.reserva);
  const teste = await motor.responder(admin, {
    orgId: e.organization_id,
    agentId: e.agent_id,
    versionId: versaoId,
    // Nenhum contato de verdade entra: o teste conversa com um contato de exemplo.
    pedido: { sample_message: caso.pergunta, history: caso.contexto?.historico ?? [] },
    ator: { userId: e.autor, apiTokenId: null, requestId },
    envolver: limite.envolver,
    // O texto fica só no caso, que a exclusão do cliente alcança.
    semTexto: true,
  });
  const lido = limite.recusou()
    ? recusada("limite_de_custo")
    : { ...minha, ...(teste.ok ? lida(teste.data) : { situacao: "falhou" as const, codigo: teste.codigo }) };
  const r = { ...lido, custo_microdolares: custoDe(limite, lido.custo_microdolares, vez.reserva) };
  await acertar(pool, e, caso.id, lado, { reserva: vez.reserva, desde: minha.desde }, r);
  return r;
}

/** O resultado do teste, só no que a comparação usa. Resposta simulada não prova nada e derruba o ensaio. */
function lida(data: Record<string, unknown>): Partial<RespostaGuardada> {
  if (data.stub === true) return { situacao: "falhou", codigo: RESPOSTA_DE_MENTIRA, custo_microdolares: 0 };
  const numero = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const custo = numero(data.cost_cents);
  return {
    situacao: "pronta",
    texto: typeof data.final_text === "string" && data.final_text.trim() ? data.final_text : null,
    acoes: ((data.tool_calls ?? []) as Array<{ tool: string }>).map((t) => t.tool),
    bloqueada: data.status !== "ok",
    passou: (data.guardrails as { passou?: boolean } | undefined)?.passou !== false,
    // Zero aqui quer dizer que a chamada não declarou gasto, e não que saiu de graça.
    custo_microdolares: custo ? Math.ceil(custo * 10_000) : null,
    tokens: (numero(data.tokens_in) ?? 0) + (numero(data.tokens_out) ?? 0),
  };
}

async function concluirSePronto(admin: SupabaseClient, pool: pg.Pool, e: LinhaDoEnsaio, motor: MotorDoEnsaio): Promise<void> {
  const respondeu = (r: RespostaGuardada | null): r is RespostaGuardada => r !== null && r.situacao !== "rodando";
  const casos = (await lerCasos(admin, e.organization_id, e.id)).filter((c) => !c.redigido_em);
  if (!casos.every((c) => respondeu(c.atual) && respondeu(c.candidata))) return;
  await comparar(admin, pool, e, motor);
}

/**
 * O que os documentos das duas versões dizem sobre o que cada uma respondeu, pela mesma busca que confere promessa no
 * atendimento e só nos tipos que ela aceita: conversa antiga é o que o cliente escreveu. Curto de propósito: o pedido
 * inteiro precisa caber na reserva da comparação.
 */
async function materiaisDasRespostas(pool: pg.Pool, e: LinhaDoEnsaio, respostas: RespostaGuardada[]): Promise<string[]> {
  const { rows } = await pool.query<{ fontes: string[] }>(
    `select coalesce(array_agg(distinct f::text), '{}') as fontes
       from public.ai_agent_versions v, unnest(v.knowledge_source_ids) f where v.organization_id = $1 and v.id = any($2::uuid[])`,
    [e.organization_id, [e.versao_atual_id, e.versao_candidata_id].filter(Boolean)],
  );
  const fontes = await carregarFontesQueProvamOferta(pool, e.organization_id, rows[0]!.fontes);
  const achados: string[][] = [];
  const buscar = criarRecuperadorDeEvidencias(pool, {
    tenantId: e.organization_id, fontes, log: logger,
    registrar: (achado) => achados.push((achado as { results: { content: string }[] }).results.map((t) => t.content)),
  });
  for (const r of respostas) await buscar(r.texto ?? "");
  // Um trecho de cada resposta por vez: nenhuma das duas ocupa o espaço da outra.
  const trechos = new Set([0, 1, 2, 3, 4].flatMap((n) => achados.flatMap((a) => a[n] ?? [])));
  let cabem: number = TETOS_DO_ENSAIO.letrasDosDocumentos;
  return [...trechos].flatMap((t) => {
    // O corte cai entre palavras: "R$ 100" partido em "R$ 1" contradiria a resposta certa.
    const parte = t.length <= cabem ? t : t.slice(0, cabem).replace(/\S*$/, "");
    cabem = t.length <= cabem ? cabem - t.length : 0;
    return parte || [];
  });
}

async function comparar(admin: SupabaseClient, pool: pg.Pool, e: LinhaDoEnsaio, motor: MotorDoEnsaio): Promise<void> {
  for (const c of await lerCasos(admin, e.organization_id, e.id)) {
    if (c.redigido_em || c.veredito) continue;
    const caso: ItemVerificado = {
      orgId: e.organization_id, id: c.id, historico: c.contexto?.historico ?? [], pergunta: c.pergunta, esperado: c.esperado, materiais: [],
      atual: c.atual!, candidata: c.candidata!,
    };
    const certo = vereditoCerto(caso.atual, caso.candidata);
    if (certo) {
      await pool.query(
        "update public.trabalhadores_ensaio_casos set veredito = $3 where organization_id = $1 and id = $2 and veredito is null and redigido_em is null",
        [e.organization_id, c.id, JSON.stringify({ ...certo, custo_microdolares: null })],
      );
      continue;
    }
    // Antes de reivindicar: se a leitura cair, a próxima volta compara este caso.
    caso.materiais = await materiaisDasRespostas(pool, e, [caso.atual, caso.candidata]);
    const semVeredito = { resultado: null, custo_microdolares: null };
    const desde = new Date().toISOString();
    const vez = await pegarVez(pool, e, {
      casoId: c.id, parte: "veredito", maximo: TETOS_DO_ENSAIO.reservaDaComparacao, doTeto: 1, impedimento: null,
      marca: (parou) => (parou ? { ...semVeredito, motivo: parou } : { ...semVeredito, situacao: "rodando", desde }),
    });
    if (!vez) return;
    if (vez.parou) continue;
    const limite = limitarGasto(pool, vez.reserva);
    const veredito = await motor.julgar(caso, limite.envolver);
    await acertar(pool, e, c.id, "veredito", { reserva: vez.reserva, desde }, { ...veredito, custo_microdolares: custoDe(limite, veredito.custo_microdolares, vez.reserva) });
  }
  const finais = await lerCasos(admin, e.organization_id, e.id);
  // Outro relógio ainda compara um deles.
  if (finais.some((c) => !c.redigido_em && (!c.veredito || c.veredito.situacao === "rodando"))) return;
  const contar = (r: Veredito["resultado"]) => finais.filter((c) => (c.veredito?.resultado ?? null) === r).length;
  const placar: PlacarDoEnsaio = { casos: finais.length, melhor: contar("melhor"), igual: contar("igual"), pior: contar("pior"), sem_veredito: contar(null) };
  // Nenhum caso comparado não é teste concluído.
  await encerrar(pool, e, placar.sem_veredito < placar.casos ? "concluido" : "falhou", placar);
}

async function encerrar(pool: pg.Pool, e: LinhaDoEnsaio, situacao: "concluido" | "falhou", placar: PlacarDoEnsaio | null) {
  await emTransacao(pool, async (db) => {
    // As tarefas antes do teste, como em toda parte: na ordem contrária, dois relógios esperariam um pelo outro.
    await travar(db, e.organization_id, e.tarefa_id ? [e.tarefa_id] : []);
    const esperam = await quemEspera(db, e.organization_id, e.id);
    await travar(db, e.organization_id, esperam);
    const { rowCount } = await db.query(
      `update public.trabalhadores_ensaios set situacao = $3, placar = $4
        where organization_id = $1 and id = $2 and situacao in ('na_fila', 'rodando')`,
      [e.organization_id, e.id, situacao, placar && JSON.stringify(placar)],
    );
    // Só quem fechou segue: outro relógio, ou a mesma volta repetida, não acorda ninguém de novo.
    if (!rowCount) return;
    for (const tarefa of new Set([...(e.tarefa_id ? [e.tarefa_id] : []), ...esperam])) {
      await db.query("select public.fn_trabalhadores_evento($1, $2, null, 'ensaio_concluido', 'servidor', null, $3)", [
        e.organization_id, tarefa, JSON.stringify({ ensaio_id: e.id, situacao, ...placar }),
      ]);
    }
    for (const tarefa of esperam) await acordarQuemEspera(db, e.organization_id, tarefa, e.id);
  });
}

// ── Consultar ────────────────────────────────────────────────────────────────

const COLUNAS = "id, organization_id, tarefa_id, proposta_id, agent_id, versao_atual_id, versao_candidata_id, situacao, placar, custo_microdolares, autor, created_at";

async function resumir(admin: SupabaseClient, orgId: string, linhas: LinhaDoEnsaio[]): Promise<EnsaioResumo[]> {
  if (linhas.length === 0) return [];
  const agentes = await ler<Array<{ id: string; name: string }>>(
    admin.from("ai_agents").select("id, name").eq("organization_id", orgId).in("id", [...new Set(linhas.map((l) => l.agent_id))]),
    "ai_agents",
  );
  return linhas.map((l) => ({
    id: l.id,
    agente: { id: l.agent_id, nome: agentes.find((a) => a.id === l.agent_id)?.name ?? null },
    tarefa_id: l.tarefa_id,
    proposta_id: l.proposta_id,
    situacao: l.situacao,
    placar: l.placar,
    custo_microdolares: l.custo_microdolares,
    criado_em: l.created_at,
  }));
}

export async function listarEnsaios(
  admin: SupabaseClient, pool: pg.Pool, orgId: string, pedido: { cursor?: string; limite: number },
): Promise<{ data: EnsaioResumo[]; meta: { cursor: string | null; has_more: boolean } }> {
  const depois = pedido.cursor ? lerPagina(pedido.cursor) : null;
  if (pedido.cursor && !depois) throw new RecusaDeProposta("conteudo_invalido");
  const { rows } = await pool.query<{ e: LinhaDoEnsaio }>(
    `select to_jsonb(n) as e from public.trabalhadores_ensaios n
      where n.organization_id = $1 and ($2::timestamptz is null or (n.created_at, n.id) < ($2::timestamptz, $3::uuid))
      order by n.created_at desc, n.id desc limit $4`,
    [orgId, depois?.instante ?? null, depois?.id ?? null, pedido.limite + 1],
  );
  const pagina = rows.slice(0, pedido.limite).map((r) => r.e);
  const ultima = pagina.at(-1);
  const mais = rows.length > pedido.limite;
  return {
    data: await resumir(admin, orgId, pagina),
    meta: { cursor: mais && ultima ? codificarPagina(ultima.created_at, ultima.id) : null, has_more: mais },
  };
}

const respostaNaTela = (r: RespostaGuardada | null): RespostaDoEnsaio | null =>
  r?.situacao === "pronta" ? { texto: r.texto, acoes: r.acoes, ...(r.apagada ? { apagada: r.apagada } : {}) } : null;

/** Para o trabalhador, o caso reservado mostra só o veredito: com a pergunta na mão ele ensinaria a resposta. */
export async function verEnsaio(admin: SupabaseClient, pool: pg.Pool, orgId: string, id: string, para: "pessoa" | "trabalhador"): Promise<EnsaioDetalhe> {
  const linha = await ler<LinhaDoEnsaio | null>(
    admin.from("trabalhadores_ensaios").select(COLUNAS).eq("organization_id", orgId).eq("id", id).maybeSingle(),
    "trabalhadores_ensaios",
  );
  if (!linha) throw new RecusaDeProposta("nao_encontrado");
  const [resumo] = await resumir(admin, orgId, [linha]);
  const casos = await lerCasos(admin, orgId, id);
  const presos = await casosQueSeguram(pool, orgId, id);
  const nomes = await nomesDosAtendentesCom(admin, orgId, casos.map((c) => c.contexto?.liberado?.por ?? null));
  return {
    ...resumo!,
    ...(await foraDoTeste(admin, orgId, linha.tarefa_id, id)),
    casos: casos.map((c): CasoDoEnsaio => {
      const esconder = c.redigido_em !== null || (para === "trabalhador" && c.reservado);
      const liberado = c.contexto?.liberado;
      return {
        id: c.id,
        ordem: c.ordem,
        reservado: c.reservado,
        pergunta: esconder ? null : c.pergunta,
        esperado: esconder ? null : c.esperado,
        atual: esconder ? null : respostaNaTela(c.atual),
        candidata: esconder ? null : respostaNaTela(c.candidata),
        veredito: c.veredito?.motivo ? { resultado: c.veredito.resultado, motivo: c.veredito.motivo } : null,
        julgado_por: quemJulgou(c.veredito),
        do_achado: c.contexto?.do_achado === true,
        apagado: c.redigido_em !== null,
        nao_pode_piorar: c.contexto?.nao_pode_piorar === true,
        impede: presos.has(c.id),
        liberado: liberado ? { por: nomes.get(liberado.por) ?? null, em: liberado.em, motivo: (para === "pessoa" && liberado.motivo) || null } : null,
      };
    }),
  };
}

/** O que não entrou foi anotado na linha do tempo da tarefa quando o teste nasceu. */
async function foraDoTeste(
  admin: SupabaseClient, orgId: string, tarefaId: string | null, ensaioId: string,
): Promise<Pick<EnsaioDetalhe, "achado_fora" | "protegidas_fora">> {
  const eventos = tarefaId
    ? await ler<{ dados: { ensaio_id?: string; achado_fora?: MotivoForaDoEnsaio[]; protegidas_fora?: number } }[]>(
        admin.from("trabalhadores_eventos").select("dados").eq("organization_id", orgId).eq("tarefa_id", tarefaId).eq("tipo", "ensaio_iniciado"),
        "trabalhadores_eventos",
      )
    : [];
  // Quem espera o teste de outro pedido tem a própria anotação, sem a contagem.
  const dados = eventos.find((e) => e.dados.ensaio_id === ensaioId && "casos" in e.dados)?.dados;
  return { achado_fora: dados?.achado_fora ?? [], protegidas_fora: dados?.protegidas_fora ?? 0 };
}

/** O teste mais novo desta proposta. O que parou sem terminar já aparece como falho. */
export async function ensaioDaProposta(
  pool: Pick<pg.Pool, "query">, orgId: string, propostaId: string,
): Promise<({ id: string } & NonNullable<PropostaDetalhe["ultimo_teste"]>) | null> {
  const { rows } = await pool.query<{ id: string } & NonNullable<PropostaDetalhe["ultimo_teste"]>>(
    `select n.id, n.placar, case when n.situacao in ('na_fila', 'rodando') and not ${EM_ANDAMENTO} then 'falhou' else n.situacao end as situacao,
            exists (select 1 from public.trabalhadores_ensaio_casos c
                     where c.organization_id = $1 and c.ensaio_id = n.id and c.contexto ->> 'por_pessoa' = 'true') as por_pessoa
       from public.trabalhadores_ensaios n where n.organization_id = $1 and n.proposta_id = $2 order by n.created_at desc limit 1`,
    [orgId, propostaId],
  );
  return rows[0] ?? null;
}
