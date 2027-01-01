import type pg from "pg";

import { versaoDeReferencia } from "../operacoes/rascunho";
import { RecusaDeProposta } from "../propostas/comum";
import type { ItemDaProposta } from "../respostas";
import type { MensagemDoCaso } from "./tipos";

type Db = Pick<pg.PoolClient, "query">;

/** O texto copiado sempre diz de onde veio: sem isto, a cópia passaria por escrita na tarefa que a levou. */
const SEM_TAREFA = "00000000-0000-0000-0000-000000000000";

/** As mudanças que têm teste, e que uma pergunta protegida segura. */
export const OPERACOES_COM_ENSAIO: readonly string[] = ["agente.alterar", "agente.reverter"];

/**
 * Sem sinal por este tempo, o teste parou: não segura mais a aprovação como teste em andamento, e outro pode começar.
 * ponytail: um prazo só, contado do pedido, do último gasto ou da última espera por verba; se muitas empresas testarem juntas e a fila passar disso, contar só quem roda.
 */
export const MINUTOS_SEM_SINAL = 60;
/** `n` é o teste. Verdadeiro enquanto ele ainda pode terminar sozinho. */
export const EM_ANDAMENTO = `(n.situacao in ('na_fila', 'rodando')
  and greatest(n.created_at, n.gasto_em, n.esperou_em) > now() - make_interval(mins => ${MINUTOS_SEM_SINAL}))`;

interface Comparacao {
  id: string;
  ensaio_id: string;
  proposta_id: string | null;
  /** `SEM_TAREFA` quando o texto foi escrito em um teste pedido direto no agente. */
  tarefa_de_origem: string;
  chave: string;
  pergunta: string;
  esperado: string | null;
  historico: MensagemDoCaso[];
  resultado: "passou" | "piorou" | "sem_resposta";
  liberada: boolean;
  /** Passou, mas quem pediu foi um trabalhador: conta para a pessoa ler, e não solta nada. */
  so_informa: boolean;
  /** O teste mais novo em que ela piorou, de qualquer proposta. */
  piorou_em: string | null;
}

/** A última comparação de cada pergunta protegida em cada mudança testada, da mais nova à mais velha. Sem proposta, a mudança é o conteúdo da versão. */
async function comparacoes(db: Db, orgId: string, agentId: string, versaoId: string): Promise<Comparacao[]> {
  const { rows } = await db.query<Comparacao>(
    `with casos as (
       select c.id, c.ensaio_id, c.ordem, c.pergunta, c.esperado, coalesce(c.contexto -> 'historico', '[]'::jsonb) as historico, n.proposta_id, n.created_at,
              coalesce(n.proposta_id::text, n.impressao_candidata, n.id::text) as mudanca,
              coalesce(c.contexto ->> 'tarefa_de_origem', n.tarefa_id::text, '${SEM_TAREFA}') as tarefa_de_origem,
              md5(jsonb_build_array(c.pergunta, c.esperado, c.contexto -> 'historico')::text) as chave,
              case c.veredito ->> 'resultado' when 'melhor' then 'passou' when 'igual' then 'passou' when 'pior' then 'piorou' else 'sem_resposta' end as resultado,
              c.contexto -> 'liberado' is not null as liberada,
              coalesce(c.contexto ->> 'por_pessoa' = 'true', false) as por_pessoa
         from public.trabalhadores_ensaios n
         join public.trabalhadores_ensaio_casos c on c.organization_id = n.organization_id and c.ensaio_id = n.id
        where n.organization_id = $1 and n.agent_id = $2 and n.versao_atual_id = $3 and not ${EM_ANDAMENTO}
          and c.redigido_em is null and c.contexto ->> 'nao_pode_piorar' = 'true'),
     marcados as (
       select *, resultado = 'passou' and not por_pessoa as so_informa,
              (array_agg(ensaio_id) filter (where resultado = 'piorou')
                 over (partition by chave order by created_at desc rows between unbounded preceding and unbounded following))[1] as piorou_em
         from casos),
     ultimas as (
       select distinct on (chave, mudanca, so_informa) * from marcados order by chave, mudanca, so_informa, created_at desc, id)
     select id, ensaio_id, proposta_id, tarefa_de_origem, chave, pergunta, esperado, historico, resultado, liberada, so_informa, piorou_em
       from ultimas order by created_at desc, ordem`,
    [orgId, agentId, versaoId],
  );
  return rows;
}

const falta = (c: Comparacao | undefined): boolean => c !== undefined && c.resultado !== "passou" && !c.liberada;

export type PerguntaProtegida = Comparacao & { impede: boolean };
export interface ProtegidasDaProposta {
  /** Primeiro as que seguram a aprovação; dentro de cada parte, a que espera há mais tempo. */
  perguntas: PerguntaProtegida[];
  /** Um teste deste agente ainda vai responder a uma pergunta protegida. */
  em_teste: string | null;
}

/**
 * As perguntas que não podem piorar no agente que a proposta muda, achadas pelo ALVO: mesmo agente e mesma versão no
 * ar, ou mesmo rascunho se ele nunca foi publicado. Vale o que ESTA proposta mostrou na pergunta; se ela ainda não foi testada, segura a que piorou ou ficou sem
 * resposta em qualquer outra. Só solta um teste pedido por pessoa, ou a liberação de um administrador.
 */
export async function protegidasDaProposta(db: Db, orgId: string, propostaId: string): Promise<ProtegidasDaProposta> {
  const { rows: alvos } = await db.query<{ agente: string; versao: string }>(
    `select i.alvo_id as agente, coalesce(p.base ->> 'versao_publicada', p.base ->> 'rascunho') as versao
       from public.trabalhadores_propostas p
       join public.trabalhadores_itens i on i.organization_id = p.organization_id and i.proposta_id = p.id
      where p.organization_id = $1 and p.id = $2 and p.operacao = any($3) and i.alvo_id is not null and coalesce(p.base ->> 'versao_publicada', p.base ->> 'rascunho') is not null
        and p.situacao in ('em_revisao', 'ajuste_pedido', 'aprovada', 'aplicando') limit 1`,
    [orgId, propostaId, OPERACOES_COM_ENSAIO],
  );
  return alvos[0] ? protegidasDoAgente(db, orgId, alvos[0], propostaId) : { perguntas: [], em_teste: null };
}

/** Sem proposta, nenhum teste é desta mudança: segura a que piorou ou ficou sem resposta em qualquer outra. */
async function protegidasDoAgente(db: Db, orgId: string, alvo: { agente: string; versao: string }, propostaId: string | null): Promise<ProtegidasDaProposta> {
  // Antes das comparações: um teste que termine entre as duas leituras aparece na segunda.
  const { rows: abertos } = await db.query<{ id: string }>(
    `select n.id from public.trabalhadores_ensaios n
      where n.organization_id = $1 and n.agent_id = $2 and n.versao_atual_id = $3 and ${EM_ANDAMENTO}
        and exists (select 1 from public.trabalhadores_ensaio_casos c where c.organization_id = $1 and c.ensaio_id = n.id
                       and c.redigido_em is null and c.contexto ->> 'nao_pode_piorar' = 'true') limit 1`,
    [orgId, alvo.agente, alvo.versao],
  );
  const porPergunta = new Map<string, Comparacao[]>();
  for (const c of await comparacoes(db, orgId, alvo.agente, alvo.versao)) porPergunta.set(c.chave, [...(porPergunta.get(c.chave) ?? []), c]);
  const perguntas = [...porPergunta.values()].map((todas): PerguntaProtegida => {
    const contam = todas.filter((c) => !c.so_informa);
    const vale = (propostaId ? contam.find((c) => c.proposta_id === propostaId) : undefined) ?? contam.find((c) => c.resultado !== "passou");
    return { ...(vale ?? todas[0]!), impede: falta(vale) };
  });
  return { perguntas: perguntas.reverse().sort((a, b) => Number(b.impede) - Number(a.impede)), em_teste: abertos[0]?.id ?? null };
}

type OQueSegura = NonNullable<ItemDaProposta["segura"]>;

function oQueSegura({ perguntas, em_teste }: ProtegidasDaProposta): OQueSegura | null {
  const seguram = perguntas.filter((p) => p.impede);
  const primeira = seguram.find((p) => p.resultado === "piorou") ?? seguram[0];
  const segura = (motivo: OQueSegura["motivo"], ensaio_id: string): OQueSegura => ({ motivo, ensaio_id });
  if (primeira) return segura(primeira.resultado === "piorou" ? "ensaio_piorou_caso_protegido" : "ensaio_caso_protegido_sem_resposta", primeira.ensaio_id);
  return em_teste ? segura("ensaio_caso_protegido_em_teste", em_teste) : null;
}

/** Por que a proposta não pode ser aprovada nem aplicada agora, ou nada. */
export const oQueSeguraAProposta = async (db: Db, orgId: string, propostaId: string): Promise<OQueSegura["motivo"] | null> =>
  oQueSegura(await protegidasDaProposta(db, orgId, propostaId))?.motivo ?? null;

export async function exigirQueNadaSegure(db: Db, orgId: string, propostaId: string): Promise<void> {
  const motivo = await oQueSeguraAProposta(db, orgId, propostaId);
  if (motivo) throw new RecusaDeProposta(motivo);
}

/**
 * Por que uma melhoria da IA não pode entrar neste agente agora, ou nada. Ela não tem teste próprio: quem solta é a liberação
 * de um administrador. Com os trabalhadores desligados na empresa não há onde liberar, e nada segura.
 */
export async function oQueSeguraOAgente(db: Db, orgId: string, agentId: string): Promise<OQueSegura | null> {
  const { rows } = await db.query<{ agente: string; versao: string }>(
    `select id as agente, published_version_id as versao from public.ai_agents
      where organization_id = $1 and id = $2 and published_version_id is not null and public.fn_trabalhadores_empresa_ligada($1)`,
    [orgId, agentId],
  );
  return rows[0] ? oQueSegura(await protegidasDoAgente(db, orgId, rows[0], null)) : null;
}

/** Toda porta que aprova uma melhoria da IA passa aqui. Só a que muda o agente é segurada: a memória da empresa não tem teste. */
export async function exigirQueNadaSegureAMelhoria(db: Db, orgId: string, agentId: string, melhoriaId: string): Promise<void> {
  const { rows } = await db.query(
    "select 1 from public.flywheel_distiller_proposals where organization_id = $1 and id = $2 and type = 'playbook_bullet' and applied_at is null",
    [orgId, melhoriaId],
  );
  const segura = rows[0] ? await oQueSeguraOAgente(db, orgId, agentId) : null;
  if (!segura) return;
  throw new RecusaDeProposta(
    segura.motivo,
    { ensaio_id: segura.ensaio_id },
    segura.motivo === "ensaio_caso_protegido_em_teste"
      ? "Há um teste em andamento com uma pergunta que não pode piorar. Espere ele terminar para aprovar esta melhoria."
      : "Uma pergunta que não pode piorar segura as melhorias deste agente. Um administrador precisa abrir o teste e liberar a pergunta, com o motivo.",
  );
}

/** Os casos deste teste que ainda seguram mudanças no agente e que um administrador pode liberar. */
export async function casosQueSeguram(db: Db, orgId: string, ensaioId: string): Promise<Set<string>> {
  // Depois que outra versão vai ao ar, ou que o rascunho nunca publicado muda, a comparação com a antiga não segura mais ninguém.
  const { rows } = await db.query<{ agente: string; versao: string }>(
    "select agent_id as agente, versao_atual_id as versao from public.trabalhadores_ensaios where organization_id = $1 and id = $2", [orgId, ensaioId],
  );
  if (!rows[0] || (await versaoDeReferencia(db, orgId, rows[0].agente)) !== rows[0].versao) return new Set();
  const todas = await comparacoes(db, orgId, rows[0].agente, rows[0].versao);
  return new Set(todas.filter((c) => c.ensaio_id === ensaioId && falta(c)).map((c) => c.id));
}
