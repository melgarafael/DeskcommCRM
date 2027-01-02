import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { z } from "zod";

import { codificarPagina, lerPagina } from "@/lib/cadencias/paginacao";
import { dataNoFuso, inicioDoDia } from "@/lib/relatorios/janela";
import { lerPaginado } from "@/lib/supabase/pagina";

import type {
  Autonomia,
  EventoDeRotina,
  Funcao,
  ModoDeLeitura,
  PERIODICIDADES,
  SituacaoDaTarefa,
  TipoDeEntrega,
  TipoDeTarefa,
} from "./contratos";
import { DETECTORES } from "./detectores";
import { conversasAoAlcance } from "./ferramentas/alcance";
import { diaMais } from "./metricas/medir";
import { chamar, ErroDeTrabalhador, ler } from "./modulo";
import { fusoDaEmpresa } from "./modulo-configuracao";
import {
  limiarDoGatilho,
  olharCurto,
  olharSugerido,
  type criarRotinaSchema,
  type DisparoDaRotina,
  type Gatilho,
  type mudarRotinaSchema,
  type Pagina,
  type PreviaDaRotina,
  type Rotina,
  type SimulacaoDaRotina,
} from "./respostas";
import { conferirTitular, detalheDaTarefa, nomesDoRecorte, nomesDosTrabalhadores, referencia, rotulosDosAlvos } from "./tarefas";

/** Quanto cada execução olha para trás. Outro nome porque `dias` já é o limiar de alguns eventos. */
const OLHAR = "olhar_dias";
const DIAS_PADRAO = 7;
/** Os dias que a tarefa da rotina vai olhar. Espelha `fn_trabalhadores_rodar_rotina`, inclusive no que falta ou não vale. */
const diasDaRotina = (r: Pick<LinhaDaRotina, "parametros" | "periodicidade">): number => {
  const dias = Number(r.parametros[OLHAR]);
  return Number.isInteger(dias) && dias >= 1 && dias <= 90 ? dias : r.periodicidade === "semanal" ? 7 : 1;
};

export interface LinhaDaRotina {
  id: string;
  titulo: string | null;
  pedido: string;
  tipo: TipoDeTarefa;
  trabalhador_id: string;
  gatilho: "horario" | "evento";
  evento: EventoDeRotina | null;
  periodicidade: (typeof PERIODICIDADES)[number] | null;
  dia_semana: number | null;
  hora: string | null;
  fuso: string | null;
  proxima_em: string | null;
  parametros: Record<string, string | number | boolean>;
  modo_de_leitura: ModoDeLeitura | null;
  max_alvos: number;
  autonomia: Autonomia | null;
  situacao: "ativa" | "pausada";
  motivo_pausa: string | null;
  falhas_seguidas: number;
  criada_por: string | null;
  revisao: number;
}
const COLUNAS =
  "id, titulo, pedido, tipo, trabalhador_id, gatilho, evento, periodicidade, dia_semana, hora, fuso, proxima_em, parametros, modo_de_leitura, max_alvos, autonomia, situacao, motivo_pausa, falhas_seguidas, criada_por, revisao";
const COLUNAS_DO_DISPARO = "id, situacao, motivo, tarefa_id, quantidade, created_at";

function gatilhoDaLinha(l: LinhaDaRotina): Gatilho {
  if (l.gatilho === "horario") {
    return {
      gatilho: "horario",
      periodicidade: l.periodicidade ?? "diaria",
      dia_semana: l.dia_semana,
      hora: (l.hora ?? "").slice(0, 5),
      fuso: l.fuso ?? "",
    };
  }
  const { [OLHAR]: _olhar, canal_id: _canal, pipeline_id: _funil, ...parametros } = l.parametros;
  return { gatilho: "evento", evento: l.evento!, parametros };
}

export const recorteDaLinha = ({ parametros: { canal_id, pipeline_id } }: Pick<LinhaDaRotina, "parametros">) => ({
  canal_id: typeof canal_id === "string" ? canal_id : null,
  pipeline_id: typeof pipeline_id === "string" ? pipeline_id : null,
});

/** Muda quando muda algo que a pessoa edita. Ligar, pausar e rodar não mudam. */
const versaoDaLinha = (l: LinhaDaRotina): string =>
  createHash("sha256")
    .update(JSON.stringify([
      l.titulo, l.pedido, l.tipo, l.trabalhador_id, l.gatilho, l.evento, l.periodicidade, l.dia_semana, l.hora,
      Object.entries(l.parametros).sort(([a], [b]) => (a < b ? -1 : 1)), l.modo_de_leitura, l.max_alvos, l.autonomia,
    ]))
    .digest("hex");

type LinhaDeDisparo = Omit<DisparoDaRotina, "em"> & { created_at: string };
const disparo = ({ created_at, ...d }: LinhaDeDisparo): DisparoDaRotina => ({ ...d, em: created_at });

export async function listarRotinas(admin: SupabaseClient, orgId: string): Promise<Rotina[]> {
  const linhas = await ler<LinhaDaRotina[]>(
    admin
      .from("trabalhadores_rotinas")
      .select(COLUNAS)
      .eq("organization_id", orgId)
      .order("created_at", { ascending: false })
      .limit(200),
    "trabalhadores_rotinas",
  );
  const [trabalhadores, doRecorte] = await Promise.all([
    nomesDosTrabalhadores(admin, orgId, linhas.map((l) => l.trabalhador_id)),
    nomesDoRecorte(admin, orgId, linhas.map(recorteDaLinha)),
  ]);
  return Promise.all(
    linhas.map(async (l): Promise<Rotina> => {
      const [[ultimo], entrega] = await Promise.all([
        ler<LinhaDeDisparo[]>(
          admin
            .from("trabalhadores_disparos")
            .select(COLUNAS_DO_DISPARO)
            .eq("organization_id", orgId)
            .eq("rotina_id", l.id)
            .order("created_at", { ascending: false })
            .limit(1),
          "trabalhadores_disparos",
        ),
        ultimaEntrega(admin, orgId, l.id),
      ]);
      return {
        id: l.id,
        titulo: l.titulo,
        pedido: l.pedido,
        tipo: l.tipo,
        trabalhador: referencia(l.trabalhador_id, trabalhadores),
        gatilho: gatilhoDaLinha(l),
        canal: referencia(recorteDaLinha(l).canal_id, doRecorte),
        funil: referencia(recorteDaLinha(l).pipeline_id, doRecorte),
        versao: versaoDaLinha(l),
        dias: diasDaRotina(l),
        modo_de_leitura: l.modo_de_leitura,
        max_alvos: l.max_alvos,
        autonomia: l.autonomia ?? 2,
        ativa: l.situacao === "ativa",
        motivo_pausa: l.motivo_pausa,
        falhas_seguidas: l.falhas_seguidas,
        proxima_em: l.proxima_em,
        ultimo_disparo: ultimo ? disparo(ultimo) : null,
        ultima_entrega: entrega,
      };
    }),
  );
}

async function ultimaEntrega(admin: SupabaseClient, orgId: string, rotinaId: string): Promise<Rotina["ultima_entrega"]> {
  const tarefas = await ler<Array<{ id: string }>>(
    admin
      .from("trabalhadores_tarefas")
      .select("id")
      .eq("organization_id", orgId)
      .eq("rotina_id", rotinaId)
      .order("created_at", { ascending: false })
      .limit(20),
    "trabalhadores_tarefas",
  );
  if (tarefas.length === 0) return null;
  const [entrega] = await ler<
    Array<{ id: string; titulo: string; tipo: TipoDeEntrega; ref_id: string | null; tarefa_id: string; redigido_em: string | null; created_at: string }>
  >(
    admin
      .from("trabalhadores_entregas")
      .select("id, titulo, tipo, ref_id, tarefa_id, redigido_em, created_at")
      .eq("organization_id", orgId)
      .in("tarefa_id", tarefas.map((x) => x.id))
      .order("created_at", { ascending: false })
      .limit(1),
    "trabalhadores_entregas",
  );
  if (!entrega) return null;
  const { redigido_em, created_at, titulo, ...resto } = entrega;
  return { ...resto, titulo: redigido_em ? null : titulo, criada_em: created_at };
}

/** O fuso é sempre o da empresa: é nele que o relógio roda a rotina, mesmo que ela mude de cidade. */
function colunasDoGatilho(g: Gatilho, fuso: string) {
  if (g.gatilho === "evento") {
    return { gatilho: g.gatilho, evento: g.evento, periodicidade: null, dia_semana: null, hora: null, fuso: null };
  }
  if ((g.periodicidade === "semanal") !== (g.dia_semana !== null)) throw new ErroDeTrabalhador("gatilho_invalido");
  return { gatilho: g.gatilho, evento: null, periodicidade: g.periodicidade, dia_semana: g.dia_semana, hora: g.hora, fuso };
}

/** Só o limiar que o evento conhece, dentro dos limites dele. */
function parametrosDoGatilho(g: Gatilho): Record<string, number> {
  const limiar = limiarDoGatilho(g);
  return limiar ? { [limiar.chave]: limiar.valor } : {};
}

const FUNCAO_DO_TIPO: Record<TipoDeTarefa, readonly Funcao[]> = {
  investigar: ["analista", "coordenador"],
  preparar: ["treinador", "operador", "coordenador"],
  executar: ["operador", "coordenador"],
  testar: ["testador", "coordenador"],
  contribuir: ["contribuidor"],
};

/** Sem trabalhador escolhido, a mesma escolha da tarefa avulsa: o coordenador, senão quem faz o tipo. */
async function escolherTrabalhador(admin: SupabaseClient, orgId: string, tipo: TipoDeTarefa, escolhido: string | null): Promise<string> {
  const equipe = await ler<Array<{ id: string; funcoes: Funcao[] }>>(
    admin
      .from("trabalhadores_equipe")
      .select("id, funcoes")
      .eq("organization_id", orgId)
      .eq("situacao", "ativo")
      .is("arquivado_em", null)
      .order("created_at", { ascending: true }),
    "trabalhadores_equipe",
  );
  if (escolhido) {
    if (!equipe.some((q) => q.id === escolhido)) throw new ErroDeTrabalhador("trabalhador_indisponivel");
    return escolhido;
  }
  const servem = equipe.filter((q) => q.funcoes.some((f) => FUNCAO_DO_TIPO[tipo].includes(f)));
  const melhor = servem.find((q) => q.funcoes.includes("coordenador")) ?? servem[0];
  if (!melhor) throw new ErroDeTrabalhador("sem_trabalhador");
  return melhor.id;
}

async function conferirRecorte(admin: SupabaseClient, orgId: string, recorte: { canal_id?: string | null; pipeline_id?: string | null }): Promise<void> {
  const ids = [recorte.canal_id, recorte.pipeline_id].filter((id) => id != null);
  const nomes = await nomesDoRecorte(admin, orgId, [recorte]);
  if (ids.some((id) => !nomes.has(id))) throw new ErroDeTrabalhador("recorte_inexistente");
}

export async function criarRotina(
  admin: SupabaseClient,
  orgId: string,
  autor: string,
  r: z.output<typeof criarRotinaSchema>,
  origem: { tarefa_id?: string } = {},
): Promise<string> {
  const trabalhador_id = await escolherTrabalhador(admin, orgId, r.tipo, r.trabalhador_id);
  await conferirTitular(admin, orgId, autor, trabalhador_id);
  await conferirRecorte(admin, orgId, r);
  const linha = await ler<{ id: string }>(
    admin
      .from("trabalhadores_rotinas")
      .insert({
        organization_id: orgId,
        titulo: r.titulo,
        pedido: r.pedido,
        tipo: r.tipo,
        trabalhador_id,
        ...colunasDoGatilho(r.gatilho, await fusoDaEmpresa(admin, orgId)),
        parametros: {
          ...parametrosDoGatilho(r.gatilho),
          [OLHAR]: r.dias,
          ...(r.canal_id ? { canal_id: r.canal_id } : {}),
          ...(r.pipeline_id ? { pipeline_id: r.pipeline_id } : {}),
        },
        modo_de_leitura: r.modo_de_leitura,
        ...(r.max_alvos === null ? {} : { max_alvos: r.max_alvos }),
        autonomia: r.autonomia,
        criada_por: autor,
        // Com ela, apagar o texto da tarefa apaga também a cópia que ficou aqui.
        ...(origem.tarefa_id ? { tarefa_de_origem_id: origem.tarefa_id } : {}),
      })
      .select("id")
      .single(),
    "trabalhadores_rotinas",
  );
  return linha.id;
}

async function lerRotina(admin: SupabaseClient, orgId: string, id: string): Promise<LinhaDaRotina> {
  const linha = await ler<LinhaDaRotina | null>(
    admin.from("trabalhadores_rotinas").select(COLUNAS).eq("organization_id", orgId).eq("id", id).maybeSingle(),
    "trabalhadores_rotinas",
  );
  if (!linha) throw new ErroDeTrabalhador("rotina_inexistente");
  return linha;
}

/**
 * Quem muda ou liga a rotina passa a responder por ela: as tarefas dela rodam com o acesso dessa pessoa.
 * Pausar não muda o responsável.
 */
export async function mudarRotina(
  admin: SupabaseClient,
  orgId: string,
  autor: string,
  id: string,
  { ativa, gatilho, dias, trabalhador_id, max_alvos, canal_id, pipeline_id, versao, ...campos }: z.output<typeof mudarRotinaSchema>,
): Promise<void> {
  const atual = await lerRotina(admin, orgId, id);
  if (versao !== undefined && versao !== versaoDaLinha(atual)) throw new ErroDeTrabalhador("rotina_mudou");
  const mudou = [gatilho, dias, trabalhador_id, max_alvos, canal_id, pipeline_id, ...Object.values(campos)].some((v) => v !== undefined);
  const mudanca: Record<string, unknown> = { ...campos };
  if (max_alvos) mudanca.max_alvos = max_alvos;
  if (mudou || ativa) {
    const quem =
      trabalhador_id === undefined
        ? atual.trabalhador_id
        : await escolherTrabalhador(admin, orgId, campos.tipo ?? atual.tipo, trabalhador_id);
    await conferirTitular(admin, orgId, autor, quem);
    mudanca.trabalhador_id = quem;
    mudanca.criada_por = autor;
  }
  if (gatilho) Object.assign(mudanca, colunasDoGatilho(gatilho, await fusoDaEmpresa(admin, orgId)));
  if (gatilho || dias !== undefined || canal_id !== undefined || pipeline_id !== undefined) {
    await conferirRecorte(admin, orgId, { canal_id, pipeline_id });
    const antes = recorteDaLinha(atual);
    const canal = canal_id === undefined ? antes.canal_id : canal_id;
    const funil = pipeline_id === undefined ? antes.pipeline_id : pipeline_id;
    mudanca.parametros = {
      ...parametrosDoGatilho(gatilho ?? gatilhoDaLinha(atual)),
      [OLHAR]: dias ?? diasDaRotina(atual),
      ...(canal ? { canal_id: canal } : {}),
      ...(funil ? { pipeline_id: funil } : {}),
    };
  }
  if (ativa !== undefined) mudanca.situacao = ativa ? "ativa" : "pausada";
  if (Object.keys(mudanca).length === 0) return;
  let consulta = admin.from("trabalhadores_rotinas").update(mudanca).eq("organization_id", orgId).eq("id", id);
  // Entre a leitura e a gravação outra pessoa pode ter salvado: só grava por cima da revisão conferida acima.
  if (versao !== undefined) consulta = consulta.eq("revisao", atual.revisao);
  const gravadas = await ler<unknown[]>(consulta.select("id"), "trabalhadores_rotinas");
  if (gravadas.length === 0) throw new ErroDeTrabalhador(versao === undefined ? "rotina_inexistente" : "rotina_mudou");
}

export async function excluirRotina(admin: SupabaseClient, orgId: string, id: string): Promise<void> {
  await lerRotina(admin, orgId, id);
  await ler(admin.from("trabalhadores_rotinas").delete().eq("organization_id", orgId).eq("id", id), "trabalhadores_rotinas");
}

/** A rotina repete o trabalho, não o recorte de pessoas: vínculos da tarefa ficam de fora. */
export async function virarRotina(
  admin: SupabaseClient,
  orgId: string,
  autor: string,
  tarefaId: string,
  pedido: { titulo?: string; gatilho: Gatilho },
): Promise<string> {
  const t = await detalheDaTarefa(admin, orgId, tarefaId, { papelDeAdmin: false, porToken: true });
  const titulo = pedido.titulo ?? t.titulo;
  if (!t.pedido || !titulo) throw new ErroDeTrabalhador("pedido_vazio");
  const filtros = await ler<{ canal_id: string | null; pipeline_id: string | null }>(
    admin.from("trabalhadores_tarefas").select("canal_id, pipeline_id").eq("organization_id", orgId).eq("id", tarefaId).single(),
    "trabalhadores_tarefas",
  );
  const daTarefa = t.de && t.ate ? Math.round((Date.parse(t.ate) - Date.parse(t.de)) / 86_400_000) + 1 : DIAS_PADRAO;
  // O período era da tarefa avulsa: num acontecimento por dias parados ele pode acabar antes da última conversa.
  const dias = olharCurto(pedido.gatilho, daTarefa) ? olharSugerido(pedido.gatilho) : daTarefa;
  return criarRotina(
    admin,
    orgId,
    autor,
    {
      titulo,
      pedido: t.pedido,
      tipo: t.tipo,
      trabalhador_id: t.trabalhador?.id ?? null,
      gatilho: pedido.gatilho,
      dias: Math.min(90, Math.max(1, dias)),
      modo_de_leitura: t.modo_de_leitura,
      max_alvos: null,
      autonomia: t.autonomia,
      ...filtros,
    },
    { tarefa_id: tarefaId },
  );
}

const NA_PREVIA = 5;

export async function preverRotina(admin: SupabaseClient, orgId: string, gatilho: Gatilho): Promise<PreviaDaRotina> {
  if (gatilho.gatilho === "evento") return { proximas: [] };
  const { periodicidade, dia_semana, hora, fuso } = colunasDoGatilho(gatilho, await fusoDaEmpresa(admin, orgId));
  const proximas: string[] = [];
  let apos = new Date().toISOString();
  while (proximas.length < NA_PREVIA) {
    const proxima = await chamar<string | null>(admin, "fn_trabalhadores_proxima_em", {
      p_periodicidade: periodicidade,
      p_dia_semana: dia_semana,
      p_hora: hora,
      p_fuso: fuso,
      p_apos: apos,
    });
    if (!proxima) break;
    proximas.push(proxima);
    apos = proxima;
  }
  return { proximas };
}

const EXEMPLOS = 5;

/** O que aconteceria agora. Só lê: nada é criado nem anotado no histórico da rotina. */
export async function simularRotina(admin: SupabaseClient, orgId: string, id: string): Promise<SimulacaoDaRotina> {
  const r = await lerRotina(admin, orgId, id);
  const impedida = await impedimento(admin, orgId, r);
  const nao = (motivo: string): SimulacaoDaRotina => ({ dispararia: false, motivo, quantidade: 0, cortada: false, exemplos: [] });
  if (impedida) return nao(impedida);
  if (r.gatilho === "horario") {
    return { dispararia: true, motivo: null, ...(await conversasNoPeriodo(admin, orgId, r)), exemplos: [] };
  }
  const disparos = await DETECTORES[r.evento!]({ admin, orgId, rotinaId: r.id, parametros: r.parametros, limite: r.max_alvos });
  if (disparos.length === 0) return nao("nada_encontrado");
  const alvos = disparos.flatMap((d) => d.vinculos).slice(0, EXEMPLOS);
  const rotulos = await rotulosDosAlvos(admin, orgId, alvos);
  return {
    dispararia: true,
    motivo: null,
    quantidade: disparos.reduce((soma, d) => soma + d.quantidade, 0),
    cortada: false,
    exemplos: alvos.map((a) => ({ alvo_id: a.alvo_id, rotulo: rotulos.get(a.alvo_id) ?? null })),
  };
}

/** As mesmas recusas de `fn_trabalhadores_rodar_rotina`, sem gravar o disparo. */
export async function impedimento(
  admin: SupabaseClient, orgId: string, r: Pick<LinhaDaRotina, "id" | "situacao" | "motivo_pausa" | "criada_por" | "trabalhador_id" | "parametros">,
): Promise<string | null> {
  if (r.situacao !== "ativa") return "rotina_pausada";
  if (r.motivo_pausa === "login_vencido") return "login_vencido";
  const autorVale = await chamar<boolean>(admin, "fn_trabalhadores_autor_vale", { p_org: orgId, p_autor: r.criada_por });
  if (!autorVale) return "autor_sem_acesso";
  const trabalhador = await ler<{ id: string } | null>(
    admin
      .from("trabalhadores_equipe")
      .select("id")
      .eq("organization_id", orgId)
      .eq("id", r.trabalhador_id)
      .eq("situacao", "ativo")
      .is("arquivado_em", null)
      .maybeSingle(),
    "trabalhadores_equipe",
  );
  if (!trabalhador) return "trabalhador_indisponivel";
  const recorte = recorteDaLinha(r);
  if ((await nomesDoRecorte(admin, orgId, [recorte])).size < Object.values(recorte).filter(Boolean).length) return "limite_apagado";
  const abertas = await ler<Array<{ id: string }>>(
    admin
      .from("trabalhadores_tarefas")
      .select("id")
      .eq("organization_id", orgId)
      .eq("rotina_id", r.id)
      .in("situacao", ["na_fila", "em_execucao", "bloqueada"] satisfies SituacaoDaTarefa[])
      .limit(1),
    "trabalhadores_tarefas",
  );
  return abertas.length > 0 ? "anterior_em_andamento" : null;
}

/**
 * Conversas com mensagem no período. É o tamanho do trabalho, não a seleção: quem escolhe e corta contato
 * pessoal conversa a conversa é a análise, ao começar.
 */
async function conversasNoPeriodo(admin: SupabaseClient, orgId: string, r: LinhaDaRotina): Promise<Pick<SimulacaoDaRotina, "quantidade" | "cortada">> {
  const fuso = await fusoDaEmpresa(admin, orgId);
  const desde = inicioDoDia(diaMais(dataNoFuso(new Date(), fuso), -diasDaRotina(r)), fuso);
  const recorte = recorteDaLinha(r);
  if (recorte.canal_id || recorte.pipeline_id) {
    const { linhas, truncado, erro } = await lerPaginado<{ id: string }>((de, ate, contar) => {
      const daEmpresa = admin
        .from("conversations").select("id", contar ? { count: "exact" } : undefined)
        .eq("organization_id", orgId).eq("is_group", false).gte("last_message_at", desde.toISOString());
      return (recorte.canal_id ? daEmpresa.eq("channel_session_id", recorte.canal_id) : daEmpresa)
        .order("last_message_at", { ascending: false }).order("id").range(de, ate);
    });
    if (erro) throw new Error(`conversations: ${erro}`);
    // O funil só se separa depois de ler: contado sobre leitura parcial, o número não diria nada.
    if (truncado && recorte.pipeline_id) return { quantidade: null, cortada: true };
    const { size } = await conversasAoAlcance({ admin, orgId }, linhas.map((l) => l.id), recorte);
    return { quantidade: size, cortada: truncado };
  }
  const { count, error } = await admin
    .from("conversations")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", orgId)
    .eq("is_group", false)
    .gte("last_message_at", desde.toISOString());
  if (error) throw new Error(`conversations: ${error.message}`);
  return { quantidade: count ?? 0, cortada: false };
}

export async function disparosDaRotina(
  admin: SupabaseClient,
  orgId: string,
  rotinaId: string,
  { cursor, limit }: { cursor?: string; limit: number },
): Promise<Pagina<DisparoDaRotina>> {
  await lerRotina(admin, orgId, rotinaId);
  let consulta = admin
    .from("trabalhadores_disparos")
    .select(COLUNAS_DO_DISPARO)
    .eq("organization_id", orgId)
    .eq("rotina_id", rotinaId);
  const depois = cursor ? lerPagina(cursor) : null;
  if (depois) {
    consulta = consulta.or(`created_at.lt.${depois.instante},and(created_at.eq.${depois.instante},id.lt.${depois.id})`);
  }
  const linhas = await ler<LinhaDeDisparo[]>(
    consulta.order("created_at", { ascending: false }).order("id", { ascending: false }).limit(limit + 1),
    "trabalhadores_disparos",
  );
  const pagina = linhas.slice(0, limit);
  const ultima = pagina[pagina.length - 1];
  const tem_mais = linhas.length > limit;
  return {
    data: pagina.map(disparo),
    meta: { has_more: tem_mais, cursor: tem_mais && ultima ? codificarPagina(ultima.created_at, ultima.id) : null },
  };
}
