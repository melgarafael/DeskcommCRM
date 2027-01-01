import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  abrirEmpresa, comentar, contratar, criar, encerrar, entregar, erro, execucoes, instalar, ligarConta, linhas, membro, mudar, perguntar, pessoa,
  pool, propor, reivindicar, reivindicarSempre, tarefa, valor, varrer, type Empresa, type Trabalho,
} from "./trabalhadores-apoio";

/** MÓDULO `trabalhadores`: quem manda, o que a filha alcança e o que não entra mais depois que a pessoa sai. Só dados fictícios. */
beforeAll(async () => {
  await instalar();
});
afterEach(async () => {
  await pool.query("delete from public.trabalhadores_equipe");
  await pool.query("delete from public.trabalhadores_contas");
});
afterAll(() => pool.end());

const MARCA = "Marca fictícia";
const REDIGIDA = "trabalhadores_tarefa_redigida";
const ALVO_FORA = "trabalhadores_alvo_fora";
const gravar = (tabela: string, linha: Record<string, unknown>): Promise<string> => {
  const nomes = Object.keys(linha);
  return valor(
    `insert into public.trabalhadores_${tabela} (${nomes.join(", ")}) values (${nomes.map((_, i) => `$${i + 1}`).join(", ")}) returning id`,
    Object.values(linha));
};
const campo = <T = string>(tabela: string, coluna: string, id: string) =>
  valor<T>(`select ${coluna} from public.trabalhadores_${tabela} where id = $1`, [id]);
const pessoal = (e: Empresa, contato: string, com: { query: typeof pool.query } = pool) =>
  com.query("update public.contacts set is_personal = true, personal_owner_user_id = $2 where id = $1", [contato, e.autor]);
const ler = (e: Empresa, t: Trabalho, conversa: string) =>
  gravar("leituras", { organization_id: e.org, execucao_id: t.execucao_id, conversation_id: conversa, inteira: true });
const relatorio = (e: Empresa, t: Trabalho) =>
  gravar("relatorios", {
    organization_id: e.org, execucao_id: t.execucao_id, periodo_inicio: "2030-01-01", periodo_fim: "2030-01-02", conversas_no_periodo: 1,
    conversas_lidas: 1, resumo: MARCA,
  });
const achado = (e: Empresa, relatorio_id: string, ordem = 1) =>
  gravar("achados", { organization_id: e.org, relatorio_id, ordem, categoria: "oportunidade", titulo: MARCA, explicacao: MARCA });
const espera = () => pool.query("select pg_sleep(0.4)");

describe("Trabalhadores: a conta só trabalha para quem a conectou", () => {
  /** O trabalhador roda na conta de `e.autor`; `colega` também é gestor. */
  async function comConta() {
    const e = await abrirEmpresa("America/Sao_Paulo", { programa: "claude_code", modalidade: "conta" });
    const conta = await ligarConta(e);
    return { e, conta, colega: { ...e, autor: await membro(e.org) } };
  }
  const pegar = () => reivindicar("claude_code", "conta");
  const autorDaUltima = (id: string) =>
    valor<string>("select autor from public.trabalhadores_execucoes where tarefa_id = $1 order by tentativa desc limit 1", [id]);
  const ESPERA = "na_fila/conta_de_outra_pessoa";

  it("tarefa de um colega espera com o motivo; a do titular passa na frente, com a conta sem resumo", async () => {
    const { e, conta, colega } = await comConta();
    const dele = await criar(e);
    // A última barreira: por onde quer que ela tenha entrado, a execução é de um colega.
    await pool.query("update public.trabalhadores_execucoes set autor = $2 where tarefa_id = $1", [dele, colega.autor]);
    const minha = await criar(e);
    expect(await pegar()).toMatchObject({ tarefa_id: minha, conta_id: conta, autor: e.autor });
    expect([await tarefa(dele), await campo("contas", "resumo", conta)]).toEqual([ESPERA, null]);
  });

  const RECUSA = "trabalhadores_conta_de_outra_pessoa";
  /** Cada caminho direto por que um colega poria a conta para trabalhar. */
  const caminhos: Record<string, (e: Empresa, colega: Empresa, t: Trabalho) => Promise<unknown>> = {
    "resposta com a tarefa parada": async (e, colega, t) => {
      await perguntar(e, t);
      await encerrar(t);
      return comentar(colega, t.tarefa_id, "resposta");
    },
    "resposta durante a execução": async (e, colega, t) => {
      await perguntar(e, t);
      return comentar(colega, t.tarefa_id, "resposta");
    },
    "pedido de ajuste depois de concluída": async (_e, colega, t) => {
      await entregar(t);
      await encerrar(t);
      return comentar(colega, t.tarefa_id, "pedido_de_ajuste");
    },
    "ajuste de proposta": async (e, colega, t) => {
      const proposta = await propor(t);
      await encerrar(t);
      return pool.query("select public.fn_trabalhadores_decidir($1, $2, 'impressao-1', 'pedir_ajuste', $3, '{}', 'Ajuste fictício')", [e.org, proposta, colega.autor]);
    },
    retomar: async (e, colega, t) => {
      await mudar(e, t.tarefa_id, "pausar");
      await encerrar(t);
      return mudar(colega, t.tarefa_id, "retomar");
    },
    "filha nova, mesmo de outro trabalhador": async (_e, colega, t) =>
      criar(colega, { tarefa_mae_id: t.tarefa_id, trabalhador_id: await contratar(colega.org) }),
  };
  it.each(Object.entries(caminhos))("%s, por um colega, é recusado, e nada muda", async (_nome, caminho) => {
    const { e, colega } = await comConta();
    const id = await criar(e);
    const t = (await pegar())!;
    expect(await erro(caminho(e, colega, t))).toBe(RECUSA);
    expect(await autorDaUltima(id)).toBe(e.autor);
    expect(await valor("select count(*)::int from public.trabalhadores_tarefas where organization_id = $1", [e.org])).toBe(1);
  });

  it("tarefa e troca de trabalhador, só do titular; quem escolhe responde pela vez que ainda não começou", async () => {
    const { e, colega } = await comConta();
    expect(await erro(criar(colega))).toBe(RECUSA);
    const dele = await criar(colega, { trabalhador_id: await contratar(e.org) });
    expect(await erro(mudar(colega, dele, `atribuir:${e.trabalhador}`))).toBe(RECUSA);
    await mudar(e, dele, `atribuir:${e.trabalhador}`);
    expect(await pegar()).toMatchObject({ tarefa_id: dele, autor: e.autor });
  });

  it("comentário simples de um colega não muda de quem é a execução", async () => {
    const { e, colega } = await comConta();
    const id = await criar(e);
    await comentar(colega, id, "comentario");
    expect(await pegar()).toMatchObject({ tarefa_id: id, autor: e.autor });
  });

  it("rotina de um colega não cria tarefa, e diz por quê", async () => {
    const { colega } = await comConta();
    const rotina = await gravar("rotinas", {
      organization_id: colega.org, trabalhador_id: colega.trabalhador, titulo: "Rotina fictícia", pedido: "Leia", gatilho: "evento",
      evento: "negocio_parado", criada_por: colega.autor,
    });
    expect(await valor("select public.fn_trabalhadores_disparar($1, $2, 'um', '[]', 1)", [colega.org, rotina])).toEqual({
      situacao: "pulou", motivo: "conta_de_outra_pessoa", tarefa_id: null });
  });
});

describe("Trabalhadores: a tarefa delegada não alcança mais do que a mãe", () => {
  const FORA = "trabalhadores_fora_do_alcance_da_mae";
  const PERIODO = { de: "2030-01-10", ate: "2030-01-20" };
  const delegar = (e: Empresa, t: Trabalho, dados = {}) => criar(e, { tarefa_mae_id: t.tarefa_id, execucao_mae_id: t.execucao_id, ...dados });
  const recorte = async (id: string) => (await linhas(
    `select canal_id, pipeline_id, modo_de_leitura, (periodo_inicio at time zone 'America/Sao_Paulo')::text as de, (periodo_fim at time zone 'America/Sao_Paulo')::text as ate
       from public.trabalhadores_tarefas where id = $1`, [id]))[0];
  const vinculos = async (id: string) =>
    (await linhas<{ v: string }>("select tipo || ':' || alvo_id as v from public.trabalhadores_vinculos where tarefa_id = $1 order by 1", [id])).map((l) => l.v);
  async function mae(dados = {}) {
    const e = await abrirEmpresa();
    const p = await pessoa(e.org);
    const funil = await valor<string>("select pipeline_id from public.crm_leads where id = $1", [p.negocio]);
    await criar(e, { ...PERIODO, canal_id: p.canal, pipeline_id: funil, modo_de_leitura: "completa", ...dados });
    return { e, p, funil, t: await reivindicarSempre() };
  }

  it("sem dizer nada, herda tudo", async () => {
    const { e, p, funil, t } = await mae();
    expect(await recorte(await delegar(e, t))).toEqual({
      canal_id: p.canal, pipeline_id: funil, modo_de_leitura: "completa", de: "2030-01-10 00:00:00", ate: "2030-01-21 00:00:00",
    });
  });

  it("estreitar pode; alargar, campo por campo, não", async () => {
    const { e, p, t } = await mae();
    const outra = await pessoa(e.org);
    const outroFunil = await valor<string>("select pipeline_id from public.crm_leads where id = $1", [outra.negocio]);
    expect(await recorte(await delegar(e, t, { de: "2030-01-12", ate: "2030-01-13", modo_de_leitura: "rapida" }))).toMatchObject({
      canal_id: p.canal, modo_de_leitura: "rapida", de: "2030-01-12 00:00:00", ate: "2030-01-14 00:00:00",
    });
    expect(await recorte(await delegar(e, t, { de: "2030-01-15" }))).toMatchObject({ de: "2030-01-15 00:00:00", ate: "2030-01-21 00:00:00" });
    const tentativas = {
      canal: { canal_id: outra.canal }, funil: { pipeline_id: outroFunil }, comeco: { de: "2030-01-09" }, fim: { ate: "2030-01-21" },
      instante: { periodo_inicio: "2029-01-01T00:00:00Z" }, modo: { modo_de_leitura: "continua" },
      conversa: { vinculos: [{ tipo: "conversa", alvo_id: outra.conversa }] }, contato: { vinculos: [{ tipo: "contato", alvo_id: outra.contato }] },
      negocio: { vinculos: [{ tipo: "negocio", alvo_id: outra.negocio }] },
    };
    const recusas: Record<string, string> = {};
    for (const [nome, dados] of Object.entries(tentativas)) recusas[nome] = await erro(delegar(e, t, dados));
    expect(recusas).toEqual(Object.fromEntries(Object.keys(tentativas).map((n) => [n, FORA])));
    // Da mesma mãe, uma pessoa cria o que quiser.
    expect(await erro(criar(e, { tarefa_mae_id: t.tarefa_id, ...tentativas.canal, ...tentativas.conversa, de: "2029-01-01", ate: "2029-02-01" }))).toBe("passou");
  });

  it("vínculo: o da mãe e a conversa que ela leu; sem nenhum, as mesmas pessoas da mãe", async () => {
    const e = await abrirEmpresa();
    const [p, lida, outra] = [await pessoa(e.org), await pessoa(e.org), await pessoa(e.org)];
    await criar(e, { vinculos: [{ tipo: "contato", alvo_id: p.contato }] });
    const t = await reivindicarSempre();
    await ler(e, t, lida.conversa);
    const conversa = (alvo_id: string) => ({ vinculos: [{ tipo: "conversa", alvo_id }] });
    expect(await vinculos(await delegar(e, t))).toEqual([`contato:${p.contato}`]);
    expect(await vinculos(await delegar(e, t, conversa(lida.conversa)))).toEqual([`conversa:${lida.conversa}`]);
    expect(await erro(delegar(e, t, conversa(outra.conversa)))).toBe(FORA);
  });

  it("período da mãe que começa no meio do dia: a data daquele dia vale até a hora dela", async () => {
    const { e, t } = await mae({ de: undefined, ate: undefined, periodo_inicio: "2030-01-10T15:00:00Z", periodo_fim: "2030-01-20T15:00:00Z" });
    expect(await recorte(await delegar(e, t, PERIODO))).toMatchObject({ de: "2030-01-10 12:00:00", ate: "2030-01-20 12:00:00" });
    expect(await erro(delegar(e, t, { ...PERIODO, de: "2030-01-09" }))).toBe(FORA);
  });

  it("a neta também não alarga, e sem a mãe a execução não serve", async () => {
    const { e, t } = await mae();
    await delegar(e, t, { de: "2030-01-12", ate: "2030-01-13" });
    await encerrar(t);
    const filha = await reivindicarSempre();
    expect(await erro(delegar(e, filha, PERIODO))).toBe(FORA);
    expect(await recorte(await delegar(e, filha))).toMatchObject({ de: "2030-01-12 00:00:00", ate: "2030-01-14 00:00:00" });
    expect(await erro(criar(e, { execucao_mae_id: filha.execucao_id }))).toBe("trabalhadores_tarefa_inexistente");
  });
});

describe("Trabalhadores: quantos dias a rotina olha", () => {
  const rotina = (e: Empresa, colunas = {}) =>
    gravar("rotinas", { organization_id: e.org, trabalhador_id: e.trabalhador, titulo: "Rotina fictícia", pedido: "Leia", criada_por: e.autor, ...colunas });
  const dias = (id: string) => valor<number | null>(
    `select extract(day from (periodo_fim at time zone 'America/Sao_Paulo') - (periodo_inicio at time zone 'America/Sao_Paulo'))::int
       from public.trabalhadores_tarefas where rotina_id = $1`, [id]);

  it("na hora marcada vale o que a pessoa escolheu; fora da faixa ou ausente, o padrão do ritmo", async () => {
    const e = await abrirEmpresa();
    const horario = { periodicidade: "diaria", hora: "08:00", fuso: "America/Sao_Paulo" };
    const [trinta, demais, semanal] = [
      await rotina(e, { ...horario, parametros: '{"olhar_dias": 30}' }), await rotina(e, { ...horario, parametros: '{"olhar_dias": 400}' }),
      await rotina(e, { ...horario, periodicidade: "semanal", dia_semana: 1 }),
    ];
    await pool.query("update public.trabalhadores_rotinas set proxima_em = now() - interval '1 minute' where organization_id = $1", [e.org]);
    await pool.query("select public.fn_trabalhadores_agendar()");
    expect([await dias(trinta), await dias(demais), await dias(semanal)]).toEqual([30, 1, 7]);
  });

  it("no evento, os dias inteiros de antes e o de hoje até agora; sem a escolha, sem período", async () => {
    const e = await abrirEmpresa();
    const evento = { gatilho: "evento", evento: "cliente_aguardando" };
    const [tres, sem] = [await rotina(e, { ...evento, parametros: '{"olhar_dias": 3}' }), await rotina(e, evento)];
    for (const id of [tres, sem]) await pool.query("select public.fn_trabalhadores_disparar($1, $2, 'um', '[]', 1)", [e.org, id]);
    expect([await dias(tres), await dias(sem)]).toEqual([3, null]);
    expect(await valor("select periodo_fim = created_at from public.trabalhadores_tarefas where rotina_id = $1", [tres])).toBe(true);
  });
});

describe("Trabalhadores: a contribuição que a pessoa trouxe", () => {
  const registrar = (e: Empresa, id: string, com: { query: typeof pool.query } = pool) =>
    com.query("select public.fn_trabalhadores_registrar_contribuicao($1, $2, $3, 'Resumo fictício', '{\"texto\": \"fictício\"}') as id", [e.org, id, e.autor]);
  async function contribuicao(dados = {}) {
    const e = await abrirEmpresa();
    const trabalhador_id = await contratar(e.org, { nome: "Bia", funcoes: ["contribuidor"] });
    return { e, id: await criar(e, { trabalhador_id, tipo: "contribuir", titulo: MARCA, ...dados }) };
  }

  it("grava a entrega com o título da linha, registra quem trouxe e conclui, uma vez só", async () => {
    const { e, id } = await contribuicao();
    const entrega = (await registrar(e, id)).rows[0]!.id;
    expect(await linhas("select titulo, tipo, resumo, conteudo from public.trabalhadores_entregas where id = $1 and tarefa_id = $2", [entrega, id])).toEqual([
      { titulo: MARCA, tipo: "contribuicao", resumo: "Resumo fictício", conteudo: { texto: "fictício" } },
    ]);
    expect([await tarefa(id), await execucoes(id)]).toEqual(["concluida", []]);
    expect(await linhas("select ator, ator_id, dados from public.trabalhadores_eventos where tarefa_id = $1 and tipo = 'entrega_criada'", [id])).toEqual([
      { ator: "pessoa", ator_id: e.autor, dados: { entrega_id: entrega, tipo: "contribuicao" } },
    ]);
    expect(await erro(registrar(e, id))).toBe("trabalhadores_tarefa_encerrada");
    expect(await valor("select count(*)::int from public.trabalhadores_entregas where tarefa_id = $1", [id])).toBe(1);
  });

  it("recusa outro tipo, outra empresa e quem não é gestor", async () => {
    const { e, id } = await contribuicao();
    expect(await erro(registrar(e, await criar(e)))).toBe("trabalhadores_outro_tipo");
    expect(await erro(registrar(await abrirEmpresa(), id))).toBe("trabalhadores_tarefa_inexistente");
    expect(await erro(registrar({ ...e, autor: await membro(e.org, "agent") }, id))).toBe("trabalhadores_autor_sem_acesso");
    expect(await tarefa(id)).toBe("na_fila");
  });

  it("chega junto com a saída da pessoa: quem entra depois é recusado, e nada volta", async () => {
    const p = { ...(await contribuicao()) };
    const cliente = await pessoa(p.e.org);
    await gravar("vinculos", { organization_id: p.e.org, tarefa_id: p.id, tipo: "contato", alvo_id: cliente.contato });
    const c = await pool.connect();
    try {
      await c.query("begin");
      await pessoal(p.e, cliente.contato, c);
      const tentativa = erro(registrar(p.e, p.id));
      await espera();
      await c.query("commit");
      expect(await tentativa).toBe(REDIGIDA);
    } finally {
      c.release();
    }
    expect(await valor("select count(*)::int from public.trabalhadores_entregas where tarefa_id = $1", [p.id])).toBe(0);
  });

  it("não vence por esperar; as outras, sim", async () => {
    const { e, id } = await contribuicao();
    const outra = await criar(e);
    await pool.query("update public.trabalhadores_execucoes set created_at = now() - interval '8 days' where organization_id = $1", [e.org]);
    await varrer();
    expect([await tarefa(id), await tarefa(outra)]).toEqual(["na_fila", "cancelada/esperou_demais"]);
  });

  it("não tem execução em momento nenhum: nem ao nascer, nem com ajuste, retomada, dependência ou nova instalação", async () => {
    const { e, id } = await contribuicao();
    const outra = await criar(e);
    const espera = await criar(e, { trabalhador_id: await contratar(e.org, { funcoes: ["contribuidor"] }), tipo: "contribuir", depende_de: [outra] });
    await comentar(e, id, "pedido_de_ajuste");
    expect(await tarefa(id)).toBe("na_fila");
    await mudar(e, id, "pausar");
    expect(await mudar(e, id, "retomar")).toBe("na_fila");
    const t = await reivindicarSempre();
    await entregar(t);
    await encerrar(t);
    expect(await tarefa(espera)).toBe("na_fila");
    await pool.query("select public.fn_trabalhadores_provisionar()");
    expect([...(await execucoes(id)), ...(await execucoes(espera))]).toEqual([]);
    expect(await erro(registrar(e, id))).toBe("passou");
  });
});

describe("Trabalhadores: depois que a pessoa sai", () => {
  it("nenhum texto novo entra na tarefa, com execução ou sem", async () => {
    const e = await abrirEmpresa();
    const p = await pessoa(e.org);
    const id = await criar(e, { vinculos: [{ tipo: "contato", alvo_id: p.contato }] });
    const t = await reivindicarSempre();
    const proposta = await propor(t);
    const item = await valor<string>("select id from public.trabalhadores_itens where proposta_id = $1", [proposta]);
    await pessoal(e, p.contato);
    const daTarefa = { organization_id: e.org, tarefa_id: id };
    const texto = JSON.stringify({ texto: MARCA });
    const mexer = (coluna: string, v: string | null) => pool.query(`update public.trabalhadores_itens set ${coluna} = $2 where id = $1`, [item, v]);
    const tentativas: Record<string, () => Promise<unknown>> = {
      comentarioDaPessoa: () => comentar(e, id, "comentario"),
      entregaDaPessoa: () => gravar("entregas", { ...daTarefa, tipo: "texto", titulo: MARCA }),
      propostaDaPessoa: () => gravar("propostas", { ...daTarefa, operacao: "memoria.anotar", titulo: MARCA, conteudo: "{}", impressao: "x" }),
      itemNovo: () => gravar("itens", { organization_id: e.org, proposta_id: proposta, ordem: 2, alvo_tipo: "anotacao", acao: "criar", depois: texto }),
      antes: () => mexer("antes", texto),
      depois: () => mexer("depois", texto),
      recibo: () => mexer("recibo", JSON.stringify({ detalhe: { texto: MARCA } })),
    };
    const recusas: Record<string, string> = {};
    for (const [nome, tentativa] of Object.entries(tentativas)) recusas[nome] = await erro(tentativa());
    expect(recusas).toEqual(Object.fromEntries(Object.keys(tentativas).map((n) => [n, REDIGIDA])));
    expect(await erro(mexer("recibo", JSON.stringify({ alvo_tipo: "anotacao", alvo_id: null })))).toBe("passou");
  });

  it("achado apagado não vira tarefa", async () => {
    const e = await abrirEmpresa();
    await criar(e);
    const t = await reivindicarSempre();
    const a = await achado(e, await relatorio(e, t));
    expect(await erro(criar(e, { origem: "achado", origem_id: a }))).toBe("passou");
    expect(await erro(criar(await abrirEmpresa(), { origem: "achado", origem_id: a }))).toBe("trabalhadores_referencia_de_outra_empresa");
    await pool.query("select public.fn_trabalhadores_redigir_achados($1, array[$2]::uuid[])", [e.org, a]);
    expect(await erro(criar(e, { origem: "achado", origem_id: a }))).toBe("trabalhadores_achado_redigido");
  });
});

describe("Trabalhadores: a análise só fala de quem ainda pode aparecer", () => {
  const delegar = (e: Empresa, t: Trabalho) => criar(e, { tarefa_mae_id: t.tarefa_id, execucao_mae_id: t.execucao_id });
  /** A conversa lida passa a ser de quem não entra, por um caminho que não apaga a tarefa. */
  const saidas: Record<string, (e: Empresa, conversa: string) => Promise<unknown>> = {
    "contato pessoal": async (e, conversa) => {
      const outra = await pessoa(e.org);
      await pessoal(e, outra.contato);
      await pool.query("update public.conversations set contact_id = $2 where id = $1", [conversa, outra.contato]);
    },
    anonimizado: async (e, conversa) => {
      const outra = await pessoa(e.org);
      await pool.query("select public.fn_lgpd_cascade_redact_contact($1, $2, gen_random_uuid())", [e.org, outra.contato]);
      await pool.query("update public.conversations set contact_id = $2 where id = $1", [conversa, outra.contato]);
    },
    grupo: (_e, conversa) => pool.query("update public.conversations set is_group = true where id = $1", [conversa]),
  };
  it.each(Object.entries(saidas))("lida e não citada, virou %s: nada que a execução escreva entra", async (_nome, sair) => {
    const e = await abrirEmpresa();
    const [p, outra] = [await pessoa(e.org), await pessoa(e.org)];
    const id = await criar(e);
    const t = await reivindicarSempre();
    await ler(e, t, p.conversa);
    const r = await relatorio(e, t);
    const a = await achado(e, r);
    const proposta = await propor(t);
    const prova = (conversation_id: string) => () => gravar("provas", { organization_id: e.org, achado_id: a, conversation_id });
    expect(await erro(prova(outra.conversa)())).toBe("passou");
    await sair(e, p.conversa);
    const tentativas: Record<string, () => Promise<unknown>> = {
      relatorio: () => pool.query("update public.trabalhadores_relatorios set resumo = 'Outro resumo' where id = $1", [r]),
      achado: () => achado(e, r, 2), prova: prova(outra.conversa),
      entrega: () => gravar("entregas", { organization_id: e.org, tarefa_id: id, execucao_id: t.execucao_id, tipo: "analise", titulo: MARCA }),
      proposta: () => propor(t, 0),
      item: () => gravar("itens", { organization_id: e.org, proposta_id: proposta, ordem: 2, alvo_tipo: "anotacao", acao: "criar" }),
      itemCorrigido: () => pool.query("update public.trabalhadores_itens set depois = '{\"texto\": \"outro\"}' where proposta_id = $1", [proposta]),
      comentario: () => valor("select public.fn_trabalhadores_comentar($1, $2, 'comentario', $3, null, $4, $5, null)", [e.org, id, MARCA, e.trabalhador, t.execucao_id]),
    };
    const recusas: Record<string, string> = {};
    for (const [nome, tentativa] of Object.entries(tentativas)) recusas[nome] = await erro(tentativa());
    expect(recusas).toEqual(Object.fromEntries(Object.keys(tentativas).map((n) => [n, ALVO_FORA])));
    // O que a pessoa escreve e o recibo do que já foi feito não são a execução falando.
    expect(await erro(comentar(e, id, "comentario"))).toBe("passou");
    expect(await erro(pool.query("update public.trabalhadores_itens set recibo = '{\"detalhe\": \"feito\"}' where proposta_id = $1", [proposta]))).toBe("passou");
  });

  it("vale para o que a filha leu e para o que a tarefa de que ela depende leu", async () => {
    const e = await abrirEmpresa();
    const [daFilha, daOutra] = [await pessoa(e.org), await pessoa(e.org)];
    const executar = async (conversa: string) => {
      const t = await reivindicarSempre();
      await ler(e, t, conversa);
      await entregar(t);
      await encerrar(t);
    };
    const mae = await criar(e);
    await delegar(e, await reivindicarSempre());
    await encerrar(await valor<Trabalho>(
      "select jsonb_build_object('execucao_id', id, 'posse_id', posse_id) from public.trabalhadores_execucoes where situacao = 'rodando'"));
    await executar(daFilha.conversa);
    const volta = await reivindicarSempre();
    expect(volta.tarefa_id).toBe(mae);
    expect(await erro(entregar(volta))).toBe("passou");
    await saidas["contato pessoal"]!(e, daFilha.conversa);
    expect(await erro(entregar(volta))).toBe(ALVO_FORA);
    await encerrar(volta);

    const antes = await criar(e);
    await criar(e, { depende_de: [antes] });
    await executar(daOutra.conversa);
    const depois = await reivindicarSempre();
    expect(await erro(entregar(depois))).toBe("passou");
    await saidas.grupo!(e, daOutra.conversa);
    expect(await erro(entregar(depois))).toBe(ALVO_FORA);
  });

  it("citada sem ter sido lida: a prova recusa pessoal, grupo e outra empresa", async () => {
    const e = await abrirEmpresa();
    const [p, grupo, deFora] = [await pessoa(e.org), await pessoa(e.org), await pessoa((await abrirEmpresa()).org)];
    await criar(e);
    const a = await achado(e, await relatorio(e, await reivindicarSempre()));
    await pessoal(e, p.contato);
    await pool.query("update public.conversations set is_group = true where id = $1", [grupo.conversa]);
    const prova = (conversation_id: string) => erro(gravar("provas", { organization_id: e.org, achado_id: a, conversation_id }));
    expect([await prova(p.conversa), await prova(grupo.conversa), await prova(deFora.conversa)]).toEqual([
      ALVO_FORA, ALVO_FORA, "trabalhadores_conversa_de_outra_empresa",
    ]);
  });

  it("a pessoa sai no meio da leitura: a leitura espera e é recusada", async () => {
    const e = await abrirEmpresa();
    const p = await pessoa(e.org);
    await criar(e);
    const t = await reivindicarSempre();
    const c = await pool.connect();
    try {
      await c.query("begin");
      await pessoal(e, p.contato, c);
      const leitura = erro(ler(e, t, p.conversa));
      await espera();
      await c.query("commit");
      expect(await leitura).toBe(ALVO_FORA);
    } finally {
      c.release();
    }
  });

  it("a leitura entra antes: a redação espera por ela e apaga a tarefa", async () => {
    const e = await abrirEmpresa();
    const p = await pessoa(e.org);
    const id = await criar(e);
    const t = await reivindicarSempre();
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("insert into public.trabalhadores_leituras (organization_id, execucao_id, conversation_id, inteira) values ($1, $2, $3, true)", [
        e.org, t.execucao_id, p.conversa]);
      const saida = pessoal(e, p.contato);
      await espera();
      await c.query("commit");
      await saida;
    } finally {
      c.release();
    }
    expect(await campo("tarefas", "pedido", id)).toBe("[redigido]");
    expect(await erro(relatorio(e, t))).toBe(REDIGIDA);
  });
});

describe("Trabalhadores: prazo de guarda e a rotina que copiou o pedido", () => {
  const expurgar = () => valor<number>("select public.fn_expurgar_trabalhadores_vencidos(365, 1000)");
  const estado = async (id: string) =>
    (await linhas("select pedido, situacao, motivo_pausa, tarefa_de_origem_id as origem from public.trabalhadores_rotinas where id = $1", [id]))[0];
  /** Uma tarefa vencida, a rotina que nasceu dela e uma tarefa recente dessa rotina, já com entrega. */
  async function cenario(ligar: (e: Empresa, t: Trabalho) => Promise<unknown>) {
    const e = await abrirEmpresa();
    const origem = await criar(e, { pedido: MARCA });
    const t = await reivindicarSempre();
    await ligar(e, t);
    await entregar(t);
    await encerrar(t);
    const copiar = async (tarefa_de_origem_id: string) => {
      const rotina = await gravar("rotinas", {
        organization_id: e.org, trabalhador_id: e.trabalhador, titulo: MARCA, pedido: MARCA, gatilho: "evento", evento: "negocio_parado",
        criada_por: e.autor, tarefa_de_origem_id,
      });
      const { tarefa_id } = await valor<{ tarefa_id: string }>("select public.fn_trabalhadores_disparar($1, $2, 'um', '[]', 1)", [e.org, rotina]);
      return { rotina, tarefa_id };
    };
    const primeira = await copiar(origem);
    const feita = await reivindicarSempre();
    await entregar(feita);
    await encerrar(feita);
    // Da tarefa da rotina nasceu outra rotina: a cópia da cópia.
    const segunda = await copiar(primeira.tarefa_id);
    await pool.query("update public.trabalhadores_tarefas set created_at = now() - interval '400 days' where id = $1", [origem]);
    return { e, origem, primeira, segunda };
  }

  const achar = async (e: Empresa, t: Trabalho) => {
    const a = await achado(e, await relatorio(e, t));
    await gravar("provas", { organization_id: e.org, achado_id: a, conversation_id: (await pessoa(e.org)).conversa });
    return a;
  };
  it.each<[string, (e: Empresa, t: Trabalho) => Promise<unknown>]>([
    ["com vínculo de pessoa", async (e, t) => gravar("vinculos", { organization_id: e.org, tarefa_id: t.tarefa_id, tipo: "contato", alvo_id: (await pessoa(e.org)).contato })],
    ["nascida de achado", async (e, t) =>
      pool.query("update public.trabalhadores_tarefas set origem = 'achado', origem_id = $2 where id = $1", [t.tarefa_id, await achar(e, t)])],
  ])("origem %s: a rotina perde o texto e para, e as cópias dela também", async (_nome, ligar) => {
    const { origem, primeira, segunda } = await cenario(ligar);
    expect(await expurgar()).toBe(1);
    expect(await valor("select count(*)::int from public.trabalhadores_tarefas where id = $1", [origem])).toBe(0);
    for (const c of [primeira, segunda]) {
      expect(await estado(c.rotina)).toEqual({ pedido: "[redigido]", situacao: "pausada", motivo_pausa: "texto_redigido", origem: null });
      expect(await campo("tarefas", "pedido", c.tarefa_id)).toBe("[redigido]");
    }
    // O resultado da que terminou fica; a que estava na fila não tem mais o que fazer.
    expect(await valor("select titulo from public.trabalhadores_entregas where tarefa_id = $1", [primeira.tarefa_id])).toBe("Entrega fictícia");
    expect([await tarefa(primeira.tarefa_id), await tarefa(segunda.tarefa_id)]).toEqual(["concluida", "cancelada/texto_redigido"]);
  });

  it.each<[string, (e: Empresa, t: Trabalho) => Promise<unknown>]>([
    ["ninguém", async () => null],
    ["alguém que ela só leu", async (e, t) => ler(e, t, (await pessoa(e.org)).conversa)],
    ["alguém que ela só citou", achar],
  ])("origem com %s: a rotina só perde o vínculo", async (_nome, ligar) => {
    const { primeira, segunda } = await cenario(ligar);
    expect(await expurgar()).toBe(1);
    expect(await estado(primeira.rotina)).toEqual({ pedido: MARCA, situacao: "ativa", motivo_pausa: null, origem: null });
    expect(await estado(segunda.rotina)).toMatchObject({ pedido: MARCA, origem: primeira.tarefa_id });
    expect(await tarefa(segunda.tarefa_id)).toBe("na_fila");
  });
});

describe("Trabalhadores: uma medição por mudança e indicador", () => {
  it("a segunda não passa a valer, nem de outra tarefa; cancelada e sem proposta não contam", async () => {
    const e = await abrirEmpresa();
    const [um, outra] = [await criar(e), await criar(e)];
    const proposta_id = await gravar("propostas", { organization_id: e.org, tarefa_id: um, operacao: "memoria.anotar", titulo: MARCA, conteudo: "{}", impressao: "x" });
    const avaliar = (dados = {}) => gravar("avaliacoes", {
      organization_id: e.org, tarefa_id: um, proposta_id, indicador: "atendimentos", janela_inicio: "2030-01-01", medir_em: "2030-01-08", ...dados });
    await avaliar();
    expect(await erro(avaliar({ tarefa_id: outra }))).toContain("trabalhadores_avaliacoes_uma_por_proposta");
    const reserva = await avaliar({ situacao: "cancelada" });
    expect(await erro(pool.query("update public.trabalhadores_avaliacoes set situacao = 'agendada' where id = $1", [reserva]))).toContain("uma_por_proposta");
    for (const dados of [{ indicador: "ganhos_no_periodo" }, { proposta_id: null }, { proposta_id: null }]) expect(await erro(avaliar(dados))).toBe("passou");
  });
});
