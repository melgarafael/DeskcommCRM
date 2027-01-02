import { versoesConhecidas } from "../analise/versao";
import { TAREFA_ENCERRADA, type TipoDeEvento } from "../contratos";
import { contatosAoAlcance, conversasAoAlcance, negociosAoAlcance, recorteDaTarefa } from "./alcance";
import { AVISO_DO_PEDIDO_DELEGADO, textoDoCliente } from "./saida";
import { RecusaDoServico, type CtxDoTrabalhador, type ServicosDoTrabalhador } from "./servicos";

/** Os serviços que só dependem do banco: a própria tarefa, a equipe e as subtarefas. */
type Linha = Record<string, unknown>;
type Resposta<T> = { data: T | null; error: { message: string } | null };

const COMENTARIOS = 40;

/** `raise exception 'trabalhadores_<codigo>'` é recusa de regra; o resto é falha. */
function abrir<T>({ data, error }: Resposta<T>): T | null {
  if (!error) return data;
  const codigo = /^trabalhadores_([a-z0-9_]+)$/.exec(error.message)?.[1];
  throw codigo ? new RecusaDoServico(codigo) : new Error(error.message);
}
const lista = (r: Resposta<Linha[]>): Linha[] => abrir(r) ?? [];
/** Texto de trabalhador pode repetir o que um cliente escreveu: volta marcado, como a fala do cliente. */
const comMarca = (linhas: Linha[], ...campos: string[]): Linha[] =>
  linhas.map((l) => ({ ...l, ...Object.fromEntries(campos.map((c) => [c, textoDoCliente(l[c] as string | null)])) }));
const ehObjeto = (v: unknown): v is Linha => typeof v === "object" && v !== null && !Array.isArray(v);
const ids = (linhas: Linha[]): string[] => linhas.map((l) => l.id as string);

export type QuemChamou = Pick<CtxDoTrabalhador, "admin" | "orgId" | "tarefaId" | "execucaoId"> & {
  trabalhadorId: string | null;
};
export async function registrarEvento(
  ctx: QuemChamou,
  tipo: TipoDeEvento, dados: Record<string, string | number | boolean>,
): Promise<void> {
  abrir(
    await ctx.admin.rpc("fn_trabalhadores_evento", {
      p_org: ctx.orgId, p_tarefa: ctx.tarefaId, p_execucao: ctx.execucaoId, p_tipo: tipo,
      p_ator: "trabalhador", p_ator_id: ctx.trabalhadorId, p_dados: dados,
    }),
  );
}

const entregasDe = async (ctx: CtxDoTrabalhador, tarefas: string[]): Promise<Linha[]> =>
  tarefas.length === 0
    ? []
    : comMarca(
        lista(
          await ctx.admin
            .from("trabalhadores_entregas")
            .select("id, tarefa_id, tipo, titulo, resumo, ref_id")
            .eq("organization_id", ctx.orgId)
            .in("tarefa_id", tarefas)
            .order("created_at", { ascending: false })
            .limit(100),
        ),
        "titulo", "resumo",
      );

/** O que a parte anterior entregou. Os achados da análise vão junto: é com o id deles que a correção diz de onde nasceu. */
const doQueDepende = async (ctx: CtxDoTrabalhador, tarefas: string[]): Promise<Linha[]> => {
  const entregas = await entregasDe(ctx, tarefas);
  const analises = entregas.filter((e) => e.tipo === "analise" && e.ref_id).map((e) => e.ref_id as string);
  if (analises.length === 0) return entregas;
  const achados = comMarca(
    lista(
      await ctx.admin
        .from("trabalhadores_achados")
        .select("id, relatorio_id, categoria, titulo, explicacao")
        .eq("organization_id", ctx.orgId)
        .in("relatorio_id", analises)
        .is("redigido_em", null)
        .order("ordem", { ascending: true })
        .limit(100),
    ),
    "titulo", "explicacao",
  );
  return entregas.map((e) =>
    e.tipo === "analise"
      ? { ...e, achados: achados.filter((a) => a.relatorio_id === e.ref_id).map(({ relatorio_id: _, ...a }) => a) }
      : e,
  );
};

const propostasDe = async (ctx: CtxDoTrabalhador, tarefas: string[]): Promise<Linha[]> =>
  tarefas.length === 0
    ? []
    : comMarca(
        lista(
          await ctx.admin
            .from("trabalhadores_propostas")
            .select("id, tarefa_id, operacao, titulo, situacao, substitui_id")
            .eq("organization_id", ctx.orgId)
            .in("tarefa_id", tarefas)
            .order("created_at", { ascending: false })
            .limit(100),
        ),
        "titulo",
      );

/** Só o que pode ser visto nesta tarefa: quem está fora do recorte, ou foi marcado pessoal ou anonimizado depois, some daqui. */
async function vinculosVisiveis(ctx: CtxDoTrabalhador): Promise<Linha[]> {
  const todos = lista(
    await ctx.admin.from("trabalhadores_vinculos").select("tipo, alvo_id").eq("organization_id", ctx.orgId).eq("tarefa_id", ctx.tarefaId).limit(500),
  );
  const alvos = (tipo: string) => todos.filter((v) => v.tipo === tipo).map((v) => v.alvo_id as string);
  const recorte = await recorteDaTarefa(ctx);
  const visiveis = new Map([
    ["conversa", await conversasAoAlcance(ctx, alvos("conversa"), recorte)],
    ["negocio", await negociosAoAlcance(ctx, alvos("negocio"), recorte)],
    ["contato", await contatosAoAlcance(ctx, alvos("contato"), recorte)],
  ]);
  return todos.filter((v) => visiveis.get(v.tipo as string)?.has(v.alvo_id as string) ?? true);
}

/** O achado de onde a tarefa nasceu, lido na hora: o pedido não tem cópia dele. Texto apagado não sai. */
async function achadoDeOrigem(ctx: CtxDoTrabalhador, id: string): Promise<Linha | null> {
  const achado = abrir(
    await ctx.admin
      .from("trabalhadores_achados")
      .select("id, categoria, titulo, explicacao, situacao, versao_do_agente, redigido_em")
      .eq("organization_id", ctx.orgId)
      .eq("id", id)
      .maybeSingle(),
  ) as Linha | null;
  if (!achado) return null;
  if (achado.redigido_em) return { id, texto_apagado: true };
  const provas = lista(
    await ctx.admin
      .from("trabalhadores_provas")
      .select("conversation_id, message_id")
      .eq("organization_id", ctx.orgId)
      .eq("achado_id", id)
      .not("conversation_id", "is", null)
      .limit(100),
  );
  const visiveis = await conversasAoAlcance(ctx, provas.map((p) => p.conversation_id as string), await recorteDaTarefa(ctx));
  const versaoDe = await versoesConhecidas(ctx.admin, ctx.orgId, [achado.versao_do_agente as string | null]);
  return {
    id,
    categoria: achado.categoria,
    situacao: achado.situacao,
    titulo: textoDoCliente(achado.titulo as string),
    explicacao: textoDoCliente(achado.explicacao as string),
    versao_do_agente: versaoDe(achado.versao_do_agente as string | null),
    provas: provas.filter((p) => visiveis.has(p.conversation_id as string)),
  };
}

const comentar: ServicosDoTrabalhador["comentar"] = async (ctx, { tipo, texto }) => {
  const id = abrir(
    await ctx.admin.rpc("fn_trabalhadores_comentar", {
      p_org: ctx.orgId, p_tarefa: ctx.tarefaId, p_tipo: tipo, p_texto: texto,
      p_autor: null, p_trabalhador: ctx.trabalhadorId, p_execucao: ctx.execucaoId, p_responde_a: null,
    }),
  );
  return { comentario_id: id as string };
};

/** Esta execução já deixou algo que a tarefa reconhece como resultado? */
async function jaDeixouResultado(ctx: CtxDoTrabalhador): Promise<boolean> {
  const daExecucao = await Promise.all([
    ctx.admin.from("trabalhadores_entregas").select("id").eq("organization_id", ctx.orgId).eq("execucao_id", ctx.execucaoId).limit(1),
    ctx.admin.from("trabalhadores_propostas").select("id").eq("organization_id", ctx.orgId).eq("execucao_id", ctx.execucaoId).limit(1),
    ctx.admin.from("trabalhadores_comentarios").select("id").eq("organization_id", ctx.orgId).eq("execucao_id", ctx.execucaoId).eq("tipo", "pergunta").limit(1),
    ctx.admin.from("trabalhadores_tarefas").select("id").eq("organization_id", ctx.orgId).eq("tarefa_mae_id", ctx.tarefaId).eq("origem_id", ctx.execucaoId).limit(1),
  ]);
  return daExecucao.some((r) => lista(r).length > 0);
}

export const servicosDoBanco = {
  async verTrabalho(ctx) {
    const lida = abrir(
      await ctx.admin
        .from("trabalhadores_tarefas")
        .select(
          "id, titulo, pedido, objetivo, criterio, tipo, prioridade, prazo_em, periodo_inicio, periodo_fim, modo_de_leitura, canal_id, pipeline_id, verba_centavos, tarefa_mae_id, profundidade, mandato, origem, origem_id, pedido_de_trabalhador, redigido_em",
        )
        .eq("organization_id", ctx.orgId)
        .eq("id", ctx.tarefaId)
        .maybeSingle(),
    ) as Linha | null;
    if (!lida) throw new RecusaDoServico("tarefa_inexistente");
    const { origem, origem_id, pedido_de_trabalhador, redigido_em, ...tarefa } = lida;
    const execucao = abrir(
      await ctx.admin
        .from("trabalhadores_execucoes")
        .select("tentativa, ponto, prazo_em, chamadas, teto_de_chamadas")
        .eq("organization_id", ctx.orgId)
        .eq("id", ctx.execucaoId)
        .maybeSingle(),
    ) as Linha | null;
    const comentarios = lista(
      await ctx.admin
        .from("trabalhadores_comentarios")
        .select("id, tipo, texto, trabalhador_id, responde_a, created_at")
        .eq("organization_id", ctx.orgId)
        .eq("tarefa_id", ctx.tarefaId)
        .is("redigido_em", null)
        .order("created_at", { ascending: false })
        .limit(COMENTARIOS),
    ).reverse();
    const dependencias = lista(
      await ctx.admin.from("trabalhadores_dependencias").select("depende_de_id").eq("organization_id", ctx.orgId).eq("tarefa_id", ctx.tarefaId).limit(20),
    ).map((d) => d.depende_de_id as string);
    const propostas = await propostasDe(ctx, [ctx.tarefaId]);
    const pedidos = lista(
      await ctx.admin
        .from("trabalhadores_eventos")
        .select("dados")
        .eq("organization_id", ctx.orgId)
        .eq("tarefa_id", ctx.tarefaId)
        .eq("tipo", "ensaio_iniciado")
        .order("seq", { ascending: false })
        .limit(5),
    ).map((v) => (v.dados as Linha).ensaio_id as string);
    const testes = pedidos.length === 0
      ? []
      : lista(
          await ctx.admin
            .from("trabalhadores_ensaios")
            .select("id, proposta_id, situacao, placar")
            .eq("organization_id", ctx.orgId)
            .in("id", pedidos)
            .order("created_at", { ascending: false }),
        );
    const decisoes = propostas.length === 0
      ? []
      : lista(
          await ctx.admin
            .from("trabalhadores_decisoes")
            .select("proposta_id, decisao, comentario, created_at")
            .eq("organization_id", ctx.orgId)
            .in("proposta_id", ids(propostas))
            .order("created_at", { ascending: true }),
        );
    return {
      tarefa,
      ...(pedido_de_trabalhador ? { aviso_do_pedido: AVISO_DO_PEDIDO_DELEGADO } : {}),
      achado_de_origem: origem === "achado" && !redigido_em ? await achadoDeOrigem(ctx, origem_id as string) : null,
      execucao: {
        tentativa: execucao?.tentativa ?? null,
        // Quem trabalha não tem relógio: a hora do fim, sozinha, não diz quanto falta.
        minutos_restantes: execucao?.prazo_em ? Math.max(0, Math.floor((Date.parse(execucao.prazo_em as string) - Date.now()) / 60_000)) : null,
        chamadas_restantes: Math.max(0, Number(execucao?.teto_de_chamadas ?? 0) - Number(execucao?.chamadas ?? 0)),
        ponto: execucao?.ponto ? { texto_do_cliente: execucao.ponto } : null,
      },
      funcoes: ctx.funcoes,
      autonomia: ctx.autonomia,
      vinculos: await vinculosVisiveis(ctx),
      comentarios: comentarios.map(({ trabalhador_id, ...c }) =>
        trabalhador_id === null ? { ...c, de: "pessoa" } : { ...c, texto: textoDoCliente(c.texto as string), de: "trabalhador" },
      ),
      entregas: await entregasDe(ctx, [ctx.tarefaId]),
      propostas: propostas.map((p) => ({ ...p, decisoes: decisoes.filter((d) => d.proposta_id === p.id) })),
      testes: testes.map(({ id, ...teste }) => ({ ensaio_id: id, ...teste })),
      depende_de: await doQueDepende(ctx, dependencias),
    };
  },

  comentar,

  async guardarPonto(ctx, { ponto: enviado }) {
    // A marca de `verTrabalho` volta junto quando ele reaproveita o ponto: o que se guarda é o de dentro.
    let ponto = enviado;
    while (ehObjeto(ponto.texto_do_cliente)) {
      const { texto_do_cliente: dentro, ...resto } = ponto;
      ponto = { ...(dentro as Linha), ...resto };
    }
    abrir(await ctx.admin.rpc("fn_trabalhadores_guardar_ponto", { p_execucao: ctx.execucaoId, p_token: ctx.tokenId, p_ponto: ponto }));
  },

  async concluir(ctx, { titulo, resumo, texto }) {
    const daVez = abrir(
      await ctx.admin
        .from("trabalhadores_entregas")
        .select("id")
        .eq("organization_id", ctx.orgId)
        .eq("execucao_id", ctx.execucaoId)
        .eq("tipo", "texto")
        .limit(1)
        .maybeSingle(),
    ) as Linha | null;
    let entregaId = (daVez?.id as string | undefined) ?? null;
    const conteudo = { titulo, resumo, conteudo: { texto: texto ?? resumo } };
    if (entregaId) {
      // Concluir de novo corrige a mesma entrega.
      abrir(await ctx.admin.from("trabalhadores_entregas").update(conteudo).eq("organization_id", ctx.orgId).eq("id", entregaId));
    } else if (texto !== undefined || !(await jaDeixouResultado(ctx))) {
      const nova = abrir(
        await ctx.admin
          .from("trabalhadores_entregas")
          .insert({ organization_id: ctx.orgId, tarefa_id: ctx.tarefaId, execucao_id: ctx.execucaoId, tipo: "texto", ...conteudo })
          .select("id")
          .single(),
      ) as Linha;
      entregaId = nova.id as string;
      await registrarEvento(ctx, "entrega_criada", { entrega_id: entregaId, tipo: "texto" });
    }
    abrir(
      await ctx.admin
        .from("trabalhadores_tarefas")
        .update({ resumo_final: resumo })
        .eq("organization_id", ctx.orgId)
        .eq("id", ctx.tarefaId)
        .not("situacao", "in", `(${TAREFA_ENCERRADA.join(",")})`),
    );
    return { entrega_id: entregaId };
  },

  async verEquipe(ctx) {
    const equipe = lista(
      await ctx.admin
        .from("trabalhadores_equipe")
        .select("id, nome, funcoes, missao, autonomia")
        .eq("organization_id", ctx.orgId)
        .eq("situacao", "ativo")
        .is("arquivado_em", null)
        .order("created_at", { ascending: true })
        .limit(100),
    );
    const abertas = lista(
      await ctx.admin
        .from("trabalhadores_tarefas")
        .select("trabalhador_id")
        .eq("organization_id", ctx.orgId)
        .in("situacao", ["na_fila", "em_execucao"])
        .limit(1000),
    );
    return {
      equipe: equipe.map((e) => ({ ...e, sou_eu: e.id === ctx.trabalhadorId, na_fila: abertas.filter((t) => t.trabalhador_id === e.id).length })),
    };
  },

  async delegar(ctx, tarefa) {
    if (tarefa.depende_de.length > 0) {
      const irmas = lista(
        await ctx.admin
          .from("trabalhadores_tarefas")
          .select("id")
          .eq("organization_id", ctx.orgId)
          .eq("tarefa_mae_id", ctx.tarefaId)
          .in("id", tarefa.depende_de),
      );
      if (irmas.length !== new Set(tarefa.depende_de).size) throw new RecusaDoServico("dependencia_inexistente");
    }
    const id = abrir(
      await ctx.admin.rpc("fn_trabalhadores_criar_tarefa", {
        p_org: ctx.orgId,
        p_autor: ctx.autor,
        p_dados: { ...tarefa, tarefa_mae_id: ctx.tarefaId, execucao_mae_id: ctx.execucaoId },
      }),
    );
    return { tarefa_id: id as string };
  },

  async acompanhar(ctx) {
    const filhas = lista(
      await ctx.admin
        .from("trabalhadores_tarefas")
        .select("id, titulo, tipo, situacao, motivo, trabalhador_id, resumo_final")
        .eq("organization_id", ctx.orgId)
        .eq("tarefa_mae_id", ctx.tarefaId)
        .order("created_at", { ascending: true }),
    );
    if (filhas.length === 0) return { tarefas: [] };
    const perguntas = lista(
      await ctx.admin
        .from("trabalhadores_comentarios")
        .select("tarefa_id, tipo, texto, created_at")
        .eq("organization_id", ctx.orgId)
        .in("tarefa_id", ids(filhas))
        .in("tipo", ["pergunta", "resposta"])
        .is("redigido_em", null)
        .order("created_at", { ascending: true })
        .limit(200),
    );
    const [entregas, propostas] = await Promise.all([entregasDe(ctx, ids(filhas)), propostasDe(ctx, ids(filhas))]);
    const respostas = perguntas.map((p) => (p.tipo === "pergunta" ? { ...p, texto: textoDoCliente(p.texto as string) } : p));
    const da = (linhas: Linha[], filha: Linha) => linhas.filter((l) => l.tarefa_id === filha.id);
    return {
      tarefas: comMarca(filhas, "resumo_final").map((f) => ({
        ...f, entregas: da(entregas, f), propostas: da(propostas, f), perguntas: da(respostas, f),
      })),
    };
  },
} satisfies Partial<ServicosDoTrabalhador>;
