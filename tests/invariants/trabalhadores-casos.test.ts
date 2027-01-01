import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  abrirEmpresa, comentar, contratar, criar, encerrar, entregar, erro, execucoes, instalar, linhas, membro, mudar, perguntar, pessoa, pool,
  propor, reivindicar, reivindicarSempre, sinal, tarefa, valor, varrer, type Empresa, type Trabalho,
} from "./trabalhadores-apoio";

/**
 * MÓDULO `trabalhadores`: as duas regras escritas como tabela de casos. De quem é o texto (sai com a pessoa, e só com ela)
 * e em nome de quem a execução abre, com que papel. Só dados fictícios.
 */
vi.setConfig({ testTimeout: 120_000 });
beforeAll(async () => {
  await instalar();
});
afterEach(async () => {
  await pool.query("delete from public.trabalhadores_tarefas");
  await pool.query("delete from public.trabalhadores_equipe");
});
afterAll(() => pool.end());

const MARCA = "Marca fictícia";
const FORA = "[redigido]";
type Pessoa = Awaited<ReturnType<typeof pessoa>>;
const gravar = (tabela: string, linha: Record<string, unknown>): Promise<string> => {
  const nomes = Object.keys(linha);
  return valor(
    `insert into public.trabalhadores_${tabela} (${nomes.join(", ")}) values (${nomes.map((_, i) => `$${i + 1}`).join(", ")}) returning id`,
    Object.values(linha));
};
const campo = <T = string>(tabela: string, coluna: string, id: string) =>
  valor<T>(`select ${coluna} from public.trabalhadores_${tabela} where id = $1`, [id]);
const pedido = (id: string) => campo("tarefas", "pedido", id);
const anonimizar = (e: Empresa, contato: string) =>
  pool.query("select public.fn_lgpd_cascade_redact_contact($1, $2, gen_random_uuid())", [e.org, contato]);
const apagar = (e: Empresa, contato: string) => pool.query("select public.fn_apagar_contato_com_historico($1, $2)", [contato, e.org]);
const nova = (e: Empresa, dados: Record<string, unknown> = {}) => criar(e, { pedido: MARCA, ...dados });
const ligada = (e: Empresa, tipo: string, alvo_id: string, dados = {}) => nova(e, { vinculos: [{ tipo, alvo_id }], ...dados });
const ler = (t: Trabalho, conversa: string) =>
  gravar("leituras", { organization_id: t.organization_id, execucao_id: t.execucao_id, conversation_id: conversa, inteira: true });
async function terminar(t: Trabalho, motivo: string | null = null): Promise<void> {
  if (!motivo) await entregar(t);
  await encerrar(t, motivo);
}
async function executar(id: string, conversa?: string): Promise<void> {
  const t = await reivindicarSempre();
  expect(t.tarefa_id).toBe(id);
  if (conversa) await ler(t, conversa);
  await terminar(t);
}
async function rotinaDe(e: Empresa, tarefa_de_origem_id: string, dados = {}) {
  const rotina = await gravar("rotinas", {
    organization_id: e.org, trabalhador_id: e.trabalhador, titulo: MARCA, pedido: MARCA, gatilho: "evento", evento: "negocio_parado",
    criada_por: e.autor, tarefa_de_origem_id, ...dados,
  });
  const disparo = () => valor<{ tarefa_id: string; motivo: string }>("select public.fn_trabalhadores_disparar($1, $2, $3, '[]', 1)", [e.org, rotina, randomUUID()]);
  return { rotina, disparo, disparar: async () => (await disparo()).tarefa_id };
}
const excluirRotina = (id: string) => pool.query("delete from public.trabalhadores_rotinas where id = $1", [id]);
const envelhecer = (id: string) => pool.query("update public.trabalhadores_tarefas set created_at = now() - interval '400 days' where raiz_id = $1", [id]);
const expurgar = () => valor<number>("select public.fn_expurgar_trabalhadores_vencidos(365, 1000)");
async function achadoDe(e: Empresa, conversa: string): Promise<string> {
  const id = await nova(e, { prioridade: "urgente" });
  const t = await reivindicarSempre();
  expect(t.tarefa_id).toBe(id);
  const relatorio_id = await gravar("relatorios", {
    organization_id: e.org, execucao_id: t.execucao_id, periodo_inicio: "2030-01-01", periodo_fim: "2030-01-02", conversas_no_periodo: 1, conversas_lidas: 1,
  });
  const achado = await gravar("achados", { organization_id: e.org, relatorio_id, ordem: 1, categoria: "oportunidade", titulo: MARCA, explicacao: MARCA });
  await gravar("provas", { organization_id: e.org, achado_id: achado, conversation_id: conversa });
  await terminar(t);
  return achado;
}

/** `sai`: perde o texto com a pessoa. `fica`: não tem nada a ver com ela, embora esteja por perto. */
type Caso = (e: Empresa, p: Pessoa, outra: Pessoa) => Promise<{ sai: string[]; fica: string[] }>;
/** Uma tarefa que leu a pessoa, e uma mãe que depende dela com três filhas em volta da hora em que a entrega chegou. */
async function emVolta(e: Empresa, p: Pessoa) {
  const leu = await nova(e, { prioridade: "alta" });
  const mae = await nova(e);
  const recebeu = await nova(e, { tarefa_mae_id: mae, depende_de: [leu] });
  const irma = await nova(e, { tarefa_mae_id: mae, prioridade: "baixa" });
  await pool.query("update public.trabalhadores_execucoes set situacao = 'cancelada', terminada_em = now() where tarefa_id = $1", [mae]);
  await pool.query("update public.trabalhadores_tarefas set situacao = 'bloqueada' where id = $1", [mae]);
  await executar(leu, p.conversa);
  const t = await reivindicarSempre();
  expect(t.tarefa_id).toBe(recebeu);
  const neta = await nova(e, { tarefa_mae_id: recebeu, execucao_mae_id: t.execucao_id, prioridade: "alta" });
  await encerrar(t);
  await executar(neta);
  await executar(recebeu);
  return { leu, mae, recebeu, irma, neta };
}
/** Uma tarefa pronta, e outra que dependia dela, delegou algo e também terminou. */
async function comDependente(e: Empresa, dados: Record<string, unknown>) {
  const leu = await nova(e, { prioridade: "alta", ...dados });
  const dependente = await nova(e, { depende_de: [leu] });
  await executar(leu);
  const t = await reivindicarSempre();
  expect(t.tarefa_id).toBe(dependente);
  const neta = await nova(e, { tarefa_mae_id: dependente, execucao_mae_id: t.execucao_id });
  await encerrar(t);
  await executar(neta);
  await executar(dependente);
  return { leu, dependente, neta };
}
/** A mesma execução delega, lê a pessoa e delega de novo. */
async function delegouEmVolta(e: Empresa, p: Pessoa) {
  const mae = await nova(e);
  const t = await reivindicarSempre();
  const delegar = () => nova(e, { tarefa_mae_id: mae, execucao_mae_id: t.execucao_id });
  const antes = await delegar();
  await ler(t, p.conversa);
  const depois = await delegar();
  await encerrar(t);
  await executar(antes);
  await executar(depois);
  await executar(mae);
  return { mae, antes, depois };
}
const CASOS: Record<string, Caso> = {
  "tarefa mãe e filha: a árvore em que alguém a leu": async (e, p, outra) => {
    const mae = await nova(e);
    const t = await reivindicarSempre();
    const filha = await nova(e, { tarefa_mae_id: mae, execucao_mae_id: t.execucao_id });
    await encerrar(t);
    await executar(filha, p.conversa);
    await executar(mae);
    const vizinha = await nova(e);
    await executar(vizinha, outra.conversa);
    return { sai: [mae, filha], fica: [vizinha] };
  },
  "dependente que recebeu, o que ela delegou depois, e a mãe que ainda não voltou a rodar": async (e, p) => {
    const { leu, recebeu, neta, mae, irma } = await emVolta(e, p);
    return { sai: [leu, recebeu, neta], fica: [mae, irma] };
  },
  "a mãe da dependente leu o resultado: ela também, e o que ela delega dali em diante; a irmã, não": async (e, p) => {
    const { leu, recebeu, neta, mae, irma } = await emVolta(e, p);
    await executar(irma);
    const t = await reivindicarSempre();
    expect(t.tarefa_id).toBe(mae);
    const depois = await nova(e, { tarefa_mae_id: mae, execucao_mae_id: t.execucao_id });
    return { sai: [leu, recebeu, neta, mae, depois], fica: [irma] };
  },
  "dependente que ainda não rodou": async (e, p) => {
    const leu = await nova(e);
    const espera = await nova(e, { depende_de: [leu] });
    await executar(leu, p.conversa);
    return { sai: [leu], fica: [espera] };
  },
  "dependente que terminou antes de a pessoa entrar, e o que ela delegou; a que rodou depois, não": async (e, p) => {
    const { leu, dependente, neta } = await comDependente(e, {});
    await comentar(e, leu, "pedido_de_ajuste");
    await executar(leu, p.conversa);
    const depois = await nova(e, { depende_de: [leu] });
    await executar(depois);
    return { sai: [leu, depois], fica: [dependente, neta] };
  },
  "a pessoa estava no pedido desde o começo: a dependente também": async (e, p) => {
    const { leu, dependente, neta } = await comDependente(e, { vinculos: [{ tipo: "contato", alvo_id: p.contato }] });
    return { sai: [leu, dependente, neta], fica: [] };
  },
  "dependente que terminou antes de a proposta mexer na pessoa": async (e, p) => {
    const { leu, dependente, neta } = await comDependente(e, {});
    await comentar(e, leu, "pedido_de_ajuste");
    const t = await reivindicarSempre();
    await propor(t, 1, {}, [{ tipo: "contato", id: p.contato }]);
    await encerrar(t);
    return { sai: [leu], fica: [dependente, neta] };
  },
  "dependente que terminou antes de o negócio passar a ser dela": async (e, p, outra) => {
    const { leu, dependente, neta } = await comDependente(e, { vinculos: [{ tipo: "negocio", alvo_id: outra.negocio }] });
    await comentar(e, leu, "pedido_de_ajuste");
    await pool.query("update public.crm_leads set contact_id = $2 where id = $1", [outra.negocio, p.contato]);
    await executar(leu);
    return { sai: [leu], fica: [dependente, neta] };
  },
  "cópia do que foi delegado: antes de a pessoa entrar, e depois": async (e, p) => {
    const { mae, antes, depois } = await delegouEmVolta(e, p);
    const [deAntes, deDepois] = [await (await rotinaDe(e, antes)).disparar(), await (await rotinaDe(e, depois)).disparar()];
    return { sai: [mae, antes, depois, deDepois], fica: [deAntes] };
  },
  "cópia de rotina: a pessoa estava no pedido": async (e, p, outra) => {
    const origem = await ligada(e, "contato", p.contato);
    await executar(origem);
    const copia = await (await rotinaDe(e, origem)).disparar();
    const limpa = await ligada(e, "contato", outra.contato);
    await executar(copia);
    await executar(limpa);
    const deOutra = await (await rotinaDe(e, limpa)).disparar();
    return { sai: [origem, copia], fica: [limpa, deOutra] };
  },
  "cópia de rotina: a origem só leu a pessoa": async (e, p) => {
    const origem = await nova(e);
    await executar(origem, p.conversa);
    return { sai: [origem], fica: [await (await rotinaDe(e, origem)).disparar()] };
  },
  "cópia da cópia, com as duas rotinas já excluídas, e o que a cópia delegou": async (e, p) => {
    const origem = await ligada(e, "contato", p.contato);
    await executar(origem);
    const primeira = await rotinaDe(e, origem);
    const copia = await primeira.disparar();
    const t = await reivindicarSempre();
    const filha = await nova(e, { tarefa_mae_id: copia, execucao_mae_id: t.execucao_id });
    await encerrar(t);
    await executar(filha);
    const segunda = await rotinaDe(e, copia);
    const daCopia = await segunda.disparar();
    await excluirRotina(primeira.rotina);
    await excluirRotina(segunda.rotina);
    return { sai: [origem, copia, filha, daCopia], fica: [] };
  },
  "cópia da cópia, com a tarefa do meio já fora do prazo de guarda": async (e, p, outra) => {
    const cadeia = async (de: Pessoa) => {
      const origem = await ligada(e, "contato", de.contato);
      await executar(origem);
      const meio = await (await rotinaDe(e, origem)).disparar();
      await executar(meio);
      const ultima = await (await rotinaDe(e, meio)).disparar();
      await executar(ultima);
      await envelhecer(meio);
      return [origem, ultima];
    };
    const [dela, deOutra] = [await cadeia(p), await cadeia(outra)];
    expect(await expurgar()).toBe(2);
    return { sai: dela, fica: deOutra };
  },
  "tarefa nascida de um achado que a cita, e a cópia dela": async (e, p, outra) => {
    const [dela, deOutra] = [await achadoDe(e, p.conversa), await achadoDe(e, outra.conversa)];
    const com = async (origem_id: string) => {
      const id = await nova(e, { origem: "achado", origem_id });
      await executar(id);
      return [id, await (await rotinaDe(e, id)).disparar()];
    };
    const sai = await com(dela);
    await executar(sai[1]!);
    return { sai, fica: await com(deOutra) };
  },
  "item de proposta": async (e, p, outra) => {
    const com = async (alvo: Pessoa) => {
      const id = await nova(e);
      const t = await reivindicarSempre();
      await propor(t, 1, {}, [{ tipo: "contato", id: alvo.contato }]);
      await encerrar(t);
      return id;
    };
    return { sai: [await com(p)], fica: [await com(outra)] };
  },
  "negócio que era dela e trocou de dono: antes, durante e depois da troca": async (e, p, outra) => {
    const antes = await ligada(e, "negocio", p.negocio);
    await executar(antes);
    const durante = await ligada(e, "negocio", p.negocio);
    await pool.query("update public.crm_leads set contact_id = $2 where id = $1", [p.negocio, outra.contato]);
    await executar(durante);
    const depois = await ligada(e, "negocio", p.negocio);
    await executar(depois);
    return { sai: [antes, durante], fica: [depois] };
  },
  "negócio que passou a ser dela: antes, durante e depois da troca": async (e, p, outra) => {
    const antes = await ligada(e, "negocio", outra.negocio);
    await executar(antes);
    const durante = await ligada(e, "negocio", outra.negocio);
    await pool.query("update public.crm_leads set contact_id = $2 where id = $1", [outra.negocio, p.contato]);
    await executar(durante);
    const depois = await ligada(e, "negocio", outra.negocio);
    await executar(depois);
    return { sai: [durante, depois], fica: [antes] };
  },
  "negócio que saiu dela, voltou e saiu de novo; e a cópia do pedido de cada época": async (e, p, outra) => {
    const passar = (para: Pessoa) => pool.query("update public.crm_leads set contact_id = $2 where id = $1", [p.negocio, para.contato]);
    const nela: string[] = [];
    const fora: string[] = [];
    for (const [n, dono] of [p, outra, p, outra].entries()) {
      if (n > 0) await passar(dono);
      const id = await ligada(e, "negocio", p.negocio);
      await executar(id);
      const copia = await (await rotinaDe(e, id)).disparar();
      await executar(copia);
      (dono === p ? nela : fora).push(id, copia);
    }
    return { sai: nela, fica: fora };
  },
};

describe("Trabalhadores: o que é da pessoa some, o que é de outro cliente fica", () => {
  it.each(Object.entries(CASOS))("%s", async (_nome, montar) => {
    for (const quemSai of ["ela", "alguém de fora"]) {
      const e = await abrirEmpresa();
      const [p, outra, deFora] = [await pessoa(e.org), await pessoa(e.org), await pessoa(e.org)];
      const { sai, fica } = await montar(e, p, outra);
      const dela = await linhas<{ id: string }>("select x ->> 'id' as id from jsonb_array_elements(public.fn_trabalhadores_registros_da_pessoa($1, $2)) x where x ->> 'tabela' = 'tarefas'", [e.org, p.contato]);
      const listadas = dela.map((l) => l.id);
      expect([sai.filter((id) => !listadas.includes(id)), fica.filter((id) => listadas.includes(id))]).toEqual([[], []]);
      await anonimizar(e, quemSai === "ela" ? p.contato : deFora.contato);
      expect(await Promise.all(sai.map(pedido)), quemSai).toEqual(sai.map(() => (quemSai === "ela" ? FORA : MARCA)));
      expect(await Promise.all(fica.map(pedido)), quemSai).toEqual(fica.map(() => MARCA));
      await pool.query("delete from public.trabalhadores_tarefas where organization_id = $1", [e.org]);
    }
  });

  /** O que uma pessoa pode fazer com o texto copiado. Em todos, a rotina continua sendo de quem a tarefa de origem falava. */
  const EDICOES: Record<string, string> = {
    "vírgula corrigida nos dois campos": "titulo = titulo || ',', pedido = pedido || ','",
    "texto acrescentado": "pedido = pedido || ' e confira o prazo fictício'",
    "título nulo": "titulo = null, pedido = pedido || '.'",
    "campos trocados": "titulo = pedido, pedido = titulo",
    "texto todo novo": "titulo = 'Outro título', pedido = 'Outro assunto'",
  };
  const COPIADAS = { titulo: "Título fictício", pedido: MARCA };
  const origemDa = async (id: string) => (await linhas("select tarefa_de_origem_id, pedido_de_trabalhador from public.trabalhadores_rotinas where id = $1", [id]))[0];
  const textoDa = async (id: string) => (await linhas("select coalesce(titulo, '[redigido]') as titulo, pedido, situacao, motivo_pausa from public.trabalhadores_rotinas where id = $1", [id]))[0];
  const SAIU = { titulo: FORA, pedido: FORA, situacao: "pausada", motivo_pausa: "texto_redigido" };

  it.each(Object.entries(EDICOES))("a rotina editada continua sendo da pessoa: %s", async (_nome, edicao) => {
    const e = await abrirEmpresa();
    const p = await pessoa(e.org);
    const origem = await ligada(e, "contato", p.contato);
    await executar(origem);
    const r = await rotinaDe(e, origem, COPIADAS);
    const antes = await r.disparar();
    await executar(antes);
    const ligacao = await origemDa(r.rotina);
    expect(ligacao).toEqual({ tarefa_de_origem_id: origem, pedido_de_trabalhador: false });
    await pool.query(`update public.trabalhadores_rotinas set ${edicao} where id = $1`, [r.rotina]);
    expect(await origemDa(r.rotina)).toEqual(ligacao);
    const depois = await r.disparar();
    await executar(depois);
    await anonimizar(e, p.contato);
    expect(await textoDa(r.rotina)).toEqual(SAIU);
    expect([await pedido(antes), await pedido(depois)]).toEqual([FORA, FORA]);
  });

  it("a tarefa de origem vence: a rotina editada perde o texto antes de perder a origem; a de outro assunto fica", async () => {
    const e = await abrirEmpresa();
    const p = await pessoa(e.org);
    const [origem, semPessoa] = [await ligada(e, "contato", p.contato), await nova(e)];
    await executar(origem);
    await executar(semPessoa);
    const [dela, livre] = [await rotinaDe(e, origem, COPIADAS), await rotinaDe(e, semPessoa, COPIADAS)];
    for (const r of [dela, livre]) await pool.query(`update public.trabalhadores_rotinas set ${EDICOES["texto todo novo"]} where id = $1`, [r.rotina]);
    const daRotina = await dela.disparar();
    await executar(daRotina);
    await envelhecer(origem);
    await envelhecer(semPessoa);
    expect(await expurgar()).toBe(2);
    expect([await textoDa(dela.rotina), await pedido(daRotina)]).toEqual([SAIU, FORA]);
    expect(await textoDa(livre.rotina)).toEqual({ titulo: "Outro título", pedido: "Outro assunto", situacao: "ativa", motivo_pausa: null });
    expect([(await origemDa(dela.rotina))!.tarefa_de_origem_id, (await origemDa(livre.rotina))!.tarefa_de_origem_id]).toEqual([null, null]);
  });

  it("entrega de contribuição: na cópia sai só o título, que é o da tarefa; e ela entra na cópia do titular", async () => {
    const e = await abrirEmpresa();
    const [p, outra] = [await pessoa(e.org), await pessoa(e.org)];
    const trazer = async (de: Pessoa) => {
      const origem = await ligada(e, "contato", de.contato, { trabalhador_id: null, tipo: "contribuir" });
      const copia = await (await rotinaDe(e, origem, { tipo: "contribuir" })).disparar();
      return valor<string>("select public.fn_trabalhadores_registrar_contribuicao($1, $2, $3, 'Resumo fictício', '{\"texto\": \"fictício\"}')", [e.org, copia, e.autor]);
    };
    const [dela, deOutra] = [await trazer(p), await trazer(outra)];
    const listadas = await linhas<{ id: string }>("select x ->> 'id' as id from jsonb_array_elements(public.fn_trabalhadores_registros_da_pessoa($1, $2)) x where x ->> 'tabela' = 'entregas'", [e.org, p.contato]);
    expect(listadas).toEqual([{ id: dela }]);
    await anonimizar(e, p.contato);
    expect([await campo("entregas", "titulo", dela), await campo("entregas", "resumo", dela)]).toEqual([FORA, "Resumo fictício"]);
    expect(await campo("entregas", "titulo", deOutra)).toBe(MARCA);
  });

  it("quem recebeu não escreve mais nada depois que a conversa lida deixou de poder ser usada; a irmã escreve", async () => {
    const e = await abrirEmpresa();
    const { mae, irma } = await emVolta(e, await pessoa(e.org));
    await pool.query("update public.conversations set is_group = true, group_chat_id = '1@g.us' where organization_id = $1", [e.org]);
    const daIrma = await reivindicarSempre();
    expect(daIrma.tarefa_id).toBe(irma);
    expect(await erro(entregar(daIrma))).toBe("passou");
    await encerrar(daIrma);
    const daMae = await reivindicarSempre();
    expect(daMae.tarefa_id).toBe(mae);
    expect(await erro(entregar(daMae))).toBe("trabalhadores_alvo_fora");
  });

  it("a árvore vence: a cópia do que foi delegado antes de a pessoa entrar segue; a de depois perde o pedido", async () => {
    const e = await abrirEmpresa();
    const { mae, antes, depois } = await delegouEmVolta(e, await pessoa(e.org));
    const rotinas = [(await rotinaDe(e, antes)).rotina, (await rotinaDe(e, depois)).rotina];
    // A idade anda por igual: é a ordem entre a leitura e as delegações que decide.
    const antiga = "- interval '400 days'";
    await pool.query(`update public.trabalhadores_leituras set lida_em = lida_em ${antiga}, created_at = created_at ${antiga} where organization_id = $1`, [e.org]);
    await pool.query(`update public.trabalhadores_tarefas set created_at = created_at ${antiga} where raiz_id = $1`, [mae]);
    expect(await expurgar()).toBe(3);
    expect(await Promise.all(rotinas.map((id) => campo("rotinas", "pedido", id)))).toEqual([MARCA, FORA]);
  });

  it("a árvore que entregou algo a outra mais nova não vence antes dela", async () => {
    const e = await abrirEmpresa();
    const p = await pessoa(e.org);
    const leu = await nova(e);
    const recebeu = await nova(e, { depende_de: [leu] });
    await executar(leu, p.conversa);
    await executar(recebeu);
    await envelhecer(leu);
    expect(await expurgar()).toBe(0);
    await anonimizar(e, p.contato);
    expect(await pedido(recebeu)).toBe(FORA);
    await envelhecer(recebeu);
    expect(await expurgar()).toBe(2);
  });
});

describe("Trabalhadores: em nome de quem a execução abre, e com que papel", () => {
  interface Mundo { e: Empresa; admin: Empresa; mae: string; filha: string; t: Trabalho }
  /** Uma gerente pede; a mãe delega a uma filha e segue rodando. */
  async function mundo(): Promise<Mundo> {
    const e = await abrirEmpresa();
    const mae = await criar(e);
    const t = await reivindicarSempre();
    const filha = await criar(e, { tarefa_mae_id: mae, execucao_mae_id: t.execucao_id });
    return { e, admin: { ...e, autor: await membro(e.org, "admin") }, mae, filha, t };
  }
  const decidir = (m: Mundo, proposta: string, decisao: string) =>
    valor("select public.fn_trabalhadores_decidir($1, $2, 'impressao-1', $3, $4, '{}', 'Ajuste fictício')", [m.e.org, proposta, decisao, m.admin.autor]);
  /** O administrador retoma a mãe, já sem filha para esperar. */
  const assumir = async (m: Mundo) => {
    await pool.query("update public.trabalhadores_tarefas set prioridade = 'urgente' where id = $1", [m.mae]);
    await mudar(m.e, m.filha, "cancelar");
    await encerrar(m.t);
    await pool.query("update public.trabalhadores_execucoes set situacao = 'cancelada' where id = $1", [m.t.execucao_id]);
    await pool.query("update public.trabalhadores_tarefas set situacao = 'pausada', encerrada_em = null where id = $1", [m.mae]);
    await mudar(m.admin, m.mae, "retomar");
  };
  /** A proposta da mãe, decidida pelo administrador com a filha já pronta. */
  const comProposta = (decisao: string, item?: string) => async (m: Mundo) => {
    const proposta = await propor(m.t);
    await encerrar(m.t);
    await terminar(await reivindicarSempre());
    expect(await tarefa(m.mae)).toBe("em_revisao");
    await decidir(m, proposta, decisao);
    if (item) {
      const pego = await valor<{ id: string }>("select public.fn_trabalhadores_pegar_item($1, $2)", [m.e.org, proposta]);
      await valor("select public.fn_trabalhadores_fechar_item($1, $2, $3, null, null)", [m.e.org, pego.id, item]);
    }
    if (item === "aplicado") await valor("select public.fn_trabalhadores_medicoes_agendadas($1, $2)", [m.e.org, proposta]);
    return m.mae;
  };
  // caminho -> [quem fica como autor, papel que vale]. O papel é o menor entre o do autor e o de quem criou.
  const CAMINHOS: Record<string, [(m: Mundo) => Promise<string>, "gerente" | "admin", "manager" | "admin"]> = {
    "a gerente cria": [async (m) => criar(m.e), "gerente", "manager"],
    "o administrador cria": [async (m) => criar(m.admin), "admin", "admin"],
    "a filha terminou": [async (m) => {
      await encerrar(m.t);
      await terminar(await reivindicarSempre());
      return m.mae;
    }, "gerente", "manager"],
    "o administrador cancela a filha": [async (m) => {
      await encerrar(m.t);
      await mudar(m.admin, m.filha, "cancelar");
      return m.mae;
    }, "gerente", "manager"],
    "o administrador retoma a dependência já pronta": [async (m) => {
      await terminar(m.t);
      const antes = m.filha;
      const depende = await criar(m.e, { depende_de: [antes] });
      const t = await reivindicarSempre();
      await mudar(m.e, antes, "pausar");
      await terminar(t);
      expect(await mudar(m.admin, antes, "retomar")).toBe("concluida");
      return depende;
    }, "gerente", "manager"],
    "o relógio": [async (m) => {
      await encerrar(m.t);
      await pool.query("update public.trabalhadores_execucoes set situacao = 'cancelada', terminada_em = now() where tarefa_id = $1", [m.filha]);
      await pool.query("update public.trabalhadores_tarefas set situacao = 'falhou', encerrada_em = now() where id = $1", [m.filha]);
      await varrer();
      return m.mae;
    }, "gerente", "manager"],
    "o administrador retoma esta tarefa": [async (m) => {
      await assumir(m);
      return m.mae;
    }, "admin", "manager"],
    "o administrador responde": [async (m) => {
      await perguntar(m.e, m.t);
      await encerrar(m.t);
      await comentar(m.admin, m.mae, "resposta");
      return m.mae;
    }, "admin", "manager"],
    "o administrador pede ajuste": [async (m) => {
      await terminar(m.t);
      await terminar(await reivindicarSempre());
      await terminar(await reivindicarSempre());
      expect(await tarefa(m.mae)).toBe("concluida");
      await comentar(m.admin, m.mae, "pedido_de_ajuste");
      return m.mae;
    }, "admin", "manager"],
    "o administrador rejeita a proposta": [comProposta("rejeitar"), "admin", "manager"],
    "o administrador pede ajuste na proposta": [comProposta("pedir_ajuste"), "admin", "manager"],
    "o administrador aprova, e nada foi aplicado": [comProposta("aprovar", "recusado"), "admin", "manager"],
    "o administrador aprova, e as medições entram": [comProposta("aprovar", "aplicado"), "admin", "manager"],
    "a gerente retoma o que o administrador criou": [async (m) => {
      await encerrar(m.t);
      const id = await criar(m.admin, { prioridade: "urgente" });
      const t = await reivindicarSempre();
      expect(t.tarefa_id).toBe(id);
      await mudar(m.admin, id, "pausar");
      await encerrar(t);
      await mudar(m.e, id, "retomar");
      return id;
    }, "gerente", "manager"],
    "a filha que a execução dele delega numa tarefa da gerente": [async (m) => {
      await assumir(m);
      const t = await reivindicarSempre();
      expect(t.tarefa_id).toBe(m.mae);
      return criar(m.admin, { tarefa_mae_id: m.mae, execucao_mae_id: t.execucao_id });
    }, "admin", "manager"],
  };
  const ultima = async (id: string) =>
    (await linhas<{ id: string; autor: string; papel: string | null }>(
      `select e.id, e.autor, public.fn_trabalhadores_papel(e.organization_id, e.id) as papel
         from public.trabalhadores_execucoes e where e.tarefa_id = $1 order by e.tentativa desc limit 1`, [id]))[0]!;

  it.each(Object.entries(CAMINHOS))("%s", async (_nome, [caminho, quem, papel]) => {
    const m = await mundo();
    const id = await caminho(m);
    expect(await tarefa(id)).toBe("na_fila");
    expect(await ultima(id)).toMatchObject({ autor: (quem === "admin" ? m.admin : m.e).autor, papel });
  });

  it("a porta das ferramentas responde esse papel; quem criou perdeu o acesso, nada roda", async () => {
    const m = await mundo();
    await assumir(m);
    const t = await reivindicarSempre();
    expect(t).toMatchObject({ tarefa_id: m.mae, autor: m.admin.autor, papel: "manager" });
    const token = await valor<string>(
      `insert into public.api_tokens (organization_id, created_by, name, prefix, token_hash)
       values ($1, $2, 'fictício', $3, decode(md5($3), 'hex')) returning id`, [m.e.org, m.admin.autor, `x${randomUUID()}`]);
    await pool.query("update public.trabalhadores_execucoes set api_token_id = $2, ferramentas = '{trabalho_ver}' where id = $1", [t.execucao_id, token]);
    const abrir = () => valor("select public.fn_trabalhadores_abrir_chamada($1, $2, $3, 'trabalho_ver')", [m.e.org, t.execucao_id, token]);
    expect(await abrir()).toMatchObject({ ok: true, papel: "manager", autor: m.admin.autor });
    const espera = await criar(m.e);
    await pool.query("update public.user_organizations set revoked_at = now() where user_id = $1", [m.e.autor]);
    expect(await abrir()).toMatchObject({ ok: false, motivo: "autor_sem_acesso" });
    // O administrador assumiu a vez, mas a tarefa segue sendo de quem não está mais aqui.
    await pool.query("update public.trabalhadores_execucoes set autor = $2 where tarefa_id = $1", [espera, m.admin.autor]);
    expect(await reivindicar()).toBeNull();
    await varrer();
    expect(await tarefa(espera)).toBe("cancelada/autor_sem_acesso");
  });
});

describe("Trabalhadores: quem criou a tarefa saiu da empresa", () => {
  type Quem = { e: Empresa; colega: Empresa };
  const sair = (e: Empresa) => pool.query("update public.user_organizations set revoked_at = now() where user_id = $1", [e.autor]);
  const comPropostaAberta = async (e: Empresa) => {
    const id = await criar(e);
    const t = await reivindicarSempre();
    const proposta = await propor(t);
    await encerrar(t);
    return { id, proposta };
  };
  const REABRIR: Record<string, (q: Quem) => Promise<{ id: string; tentar: () => Promise<unknown> }>> = {
    "pedir ajuste na concluída": async ({ e, colega }) => {
      const id = await criar(e);
      await executar(id);
      return { id, tentar: () => comentar(colega, id, "pedido_de_ajuste") };
    },
    "pedir ajuste com proposta esperando decisão": async ({ e, colega }) => {
      const { id } = await comPropostaAberta(e);
      return { id, tentar: () => comentar(colega, id, "pedido_de_ajuste") };
    },
    "pedir ajuste na proposta": async ({ e, colega }) => {
      const { id, proposta } = await comPropostaAberta(e);
      return { id, tentar: () => valor("select public.fn_trabalhadores_decidir($1, $2, 'impressao-1', 'pedir_ajuste', $3, '{}', 'Ajuste fictício')", [e.org, proposta, colega.autor]) };
    },
    "responder": async ({ e, colega }) => {
      const id = await criar(e);
      const t = await reivindicarSempre();
      await perguntar(e, t);
      await encerrar(t);
      return { id, tentar: () => comentar(colega, id, "resposta") };
    },
    "retomar a pausada": async ({ e, colega }) => {
      const id = await criar(e);
      await mudar(e, id, "pausar");
      return { id, tentar: () => mudar(colega, id, "retomar") };
    },
    "retomar a que falhou": async ({ e, colega }) => {
      const id = await criar(e);
      await encerrar(await reivindicarSempre(), "sem_login");
      return { id, tentar: () => mudar(colega, id, "retomar") };
    },
    "pedir ajuste na que um trabalhador delegou abaixo da dele": async ({ e, colega }) => {
      const mae = await criar(e);
      const t = await reivindicarSempre();
      const id = await criar(colega, { tarefa_mae_id: mae, execucao_mae_id: t.execucao_id });
      await encerrar(t);
      await executar(id);
      return { id, tentar: () => comentar(colega, id, "pedido_de_ajuste") };
    },
  };
  const retrato = (org: string) => linhas(
    `select t.id, t.situacao, t.motivo, t.evento_seq, t.encerrada_em,
        (select count(*)::int from public.trabalhadores_comentarios c where c.tarefa_id = t.id) as comentarios,
        (select jsonb_agg(to_jsonb(x) order by x.tentativa) from public.trabalhadores_execucoes x where x.tarefa_id = t.id) as execucoes,
        (select jsonb_agg(jsonb_build_array(p.situacao, (select count(*) from public.trabalhadores_decisoes d where d.proposta_id = p.id)))
           from public.trabalhadores_propostas p where p.tarefa_id = t.id) as propostas
       from public.trabalhadores_tarefas t where t.organization_id = $1 order by t.id`, [org]);

  it.each(Object.entries(REABRIR))("%s: recusado, e nada muda, nem na varredura seguinte", async (_nome, preparar) => {
    const e = await abrirEmpresa();
    const colega = { ...e, autor: await membro(e.org) };
    const { id, tentar } = await preparar({ e, colega });
    await varrer();
    await sair(e);
    // A mãe que ainda esperava a vez sai pela regra do relógio, e não por causa do pedido.
    await varrer();
    const antes = await retrato(e.org);
    expect(await erro(tentar())).toBe("trabalhadores_autor_sem_acesso");
    expect(await retrato(e.org)).toEqual(antes);
    await varrer();
    expect(await retrato(e.org)).toEqual(antes);
    // Comentar não reabre nada: segue livre.
    expect(await erro(comentar(colega, id, "comentario"))).toBe("passou");
    // Controle: de volta, o mesmo pedido passa.
    await pool.query("update public.user_organizations set revoked_at = null where user_id = $1", [e.autor]);
    expect(await erro(tentar())).toBe("passou");
  });

  it("a proposta que esperava decisão ainda pode ser aprovada por um colega", async () => {
    const e = await abrirEmpresa();
    const { proposta } = await comPropostaAberta(e);
    const colega = await membro(e.org);
    await sair(e);
    expect(await valor("select public.fn_trabalhadores_decidir($1, $2, 'impressao-1', 'aprovar', $3)", [e.org, proposta, colega])).toBe("aprovada");
  });
});

describe("Trabalhadores: contribuir não precisa de ninguém contratado", () => {
  it("sem equipe, a tarefa nasce sem trabalhador, aceita filha com autonomia, conclui, e sai com a pessoa", async () => {
    const e = await abrirEmpresa();
    await pool.query("delete from public.trabalhadores_equipe where organization_id = $1", [e.org]);
    const semNinguem = { trabalhador_id: null, tipo: "contribuir" };
    const id = await nova(e, semNinguem);
    expect([await tarefa(id), await campo("tarefas", "trabalhador_id", id), await execucoes(id)]).toEqual(["na_fila", null, []]);
    expect(await erro(nova(e, { trabalhador_id: null }))).toBe("trabalhadores_sem_trabalhador");
    await valor("select public.fn_trabalhadores_registrar_contribuicao($1, $2, $3, 'Resumo fictício', '{\"texto\": \"fictício\"}')", [e.org, id, e.autor]);
    expect(await tarefa(id)).toBe("concluida");
    const [p, q] = [await pessoa(e.org), await pessoa(e.org)];
    const [dela, doNegocio] = [await ligada(e, "contato", p.contato, semNinguem), await ligada(e, "negocio", q.negocio, semNinguem)];
    await pool.query("delete from public.crm_leads where id = $1", [q.negocio]);
    await anonimizar(e, p.contato);
    await anonimizar(e, q.contato);
    expect(await Promise.all([id, dela, doNegocio].map(pedido))).toEqual([MARCA, FORA, FORA]);
    const mae = await nova(e, semNinguem);
    await contratar(e.org);
    expect(await tarefa(await nova(e, { trabalhador_id: null, tarefa_mae_id: mae, autonomia: 4 }))).toBe("na_fila");
  });

  it("a mãe que contribui não entra na regra da conta: um colega cria a filha; na que executa, segue recusado", async () => {
    const e = await abrirEmpresa();
    const daConta = await contratar(e.org, { programa: "claude_code", modalidade: "conta", funcoes: ["contribuidor", "analista"] });
    const filha = (mae: string, autor: string) => erro(criar({ ...e, autor }, { tarefa_mae_id: mae }));
    await pool.query(
      `insert into public.trabalhadores_contas (organization_id, titular, programa, modalidade, situacao, conectada_em)
       values ($1, $2, 'claude_code', 'conta', 'conectada', now())`, [e.org, e.autor]);
    const colega = await membro(e.org);
    expect(await filha(await criar(e, { trabalhador_id: daConta, tipo: "contribuir" }), colega)).toBe("passou");
    expect(await filha(await criar(e, { trabalhador_id: daConta }), colega)).toBe("trabalhadores_conta_de_outra_pessoa");
    await pool.query("delete from public.trabalhadores_contas where organization_id = $1", [e.org]);
  });
});

describe("Trabalhadores: o canal ou o funil da tarefa foi apagado", () => {
  const LIMITES = { canal_id: "channel_sessions", pipeline_id: "crm_pipelines" } as const;
  const alvos = async (org: string) => {
    const [canal_id, pipeline_id] = [randomUUID(), randomUUID()];
    await pool.query("insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted) values ($1, $2, $3, '\\x00')", [canal_id, org, `c-${canal_id}`]);
    await pool.query("insert into public.crm_pipelines (id, organization_id, name, slug) values ($1, $2, 'Funil', $3)", [pipeline_id, org, `f-${pipeline_id}`]);
    return { canal_id, pipeline_id };
  };
  const APAGADO = "trabalhadores_limite_apagado";

  it.each(Object.entries(LIMITES))("%s: não começa, não segue, não delega, não reabre, e encerra dizendo por quê", async (coluna, tabela) => {
    const e = await abrirEmpresa();
    const id = (await alvos(e.org))[coluna as keyof typeof LIMITES];
    const limite = { [coluna]: id };
    const pronta = await criar(e, limite);
    await executar(pronta);
    const parada = await criar(e, limite);
    const rodando = await reivindicarSempre();
    const filha = await criar(e, { tarefa_mae_id: parada, execucao_mae_id: rodando.execucao_id });
    const naFila = await criar(e, limite);
    const livre = await criar(e, { prioridade: "baixa" });
    await pool.query(`delete from public.${tabela} where id = $1`, [id]);
    // Quem grava depois também não apaga a marca.
    await pool.query("update public.trabalhadores_tarefas set limitada_a_canal = false, limitada_a_funil = false where id = $1", [naFila]);
    expect(await erro(criar(e, { tarefa_mae_id: parada, execucao_mae_id: rodando.execucao_id }))).toBe(APAGADO);
    expect(await erro(comentar(e, pronta, "pedido_de_ajuste"))).toBe(APAGADO);
    expect(await erro(comentar(e, pronta, "comentario"))).toBe("passou");
    await mudar(e, naFila, "pausar");
    expect(await erro(mudar(e, naFila, "retomar"))).toBe(APAGADO);
    await pool.query("update public.trabalhadores_tarefas set situacao = 'na_fila' where id = $1", [naFila]);
    await encerrar(rodando);
    expect((await reivindicarSempre()).tarefa_id).toBe(livre);
    await varrer();
    expect(await Promise.all([parada, filha, naFila].map(async (x) => [await campo("tarefas", "situacao", x)]))).toEqual([["cancelada"], ["cancelada"], ["cancelada"]]);
    expect(await tarefa(naFila)).toBe("cancelada/limite_apagado");
    expect([await tarefa(pronta), await tarefa(livre)]).toEqual(["concluida", "em_execucao"]);
    // Uma rotina não nasce de uma tarefa que já perdeu o limite.
    expect(await erro(rotinaDe(e, pronta))).toBe(APAGADO);
    expect(await erro(rotinaDe(e, livre))).toBe("passou");
  });

  it.each(Object.entries(LIMITES))("%s: apagado com ela rodando, a próxima chamada e o próximo sinal já param", async (coluna, tabela) => {
    const e = await abrirEmpresa();
    const id = (await alvos(e.org))[coluna as keyof typeof LIMITES];
    const limitada = await criar(e, { [coluna]: id });
    const t = await reivindicarSempre();
    const token = await valor<string>(
      `insert into public.api_tokens (organization_id, created_by, name, prefix, token_hash)
       values ($1, $2, 'fictício', $3, decode(md5($3), 'hex')) returning id`, [e.org, e.autor, `x${randomUUID()}`]);
    await pool.query("update public.trabalhadores_execucoes set api_token_id = $2, ferramentas = '{trabalho_ver}' where id = $1", [t.execucao_id, token]);
    const abrir = () => valor("select public.fn_trabalhadores_abrir_chamada($1, $2, $3, 'trabalho_ver')", [e.org, t.execucao_id, token]);
    expect([await abrir(), await sinal(t)]).toMatchObject([{ ok: true }, "continue"]);
    await pool.query(`delete from public.${tabela} where id = $1`, [id]);
    expect(await abrir()).toEqual({ ok: false, motivo: "limite_apagado" });
    expect(await campo<number>("execucoes", "chamadas", t.execucao_id)).toBe(1);
    expect([await sinal(t), await execucoes(limitada)]).toEqual(["pare", ["parando/limite_apagado"]]);
    expect([await encerrar(t), await tarefa(limitada)]).toEqual(["cancelada", "cancelada/limite_apagado"]);
  });

  it("a rotina pausa com o motivo, e a que não se limitava segue", async () => {
    const e = await abrirEmpresa();
    const { canal_id, pipeline_id } = await alvos(e.org);
    const origem = await criar(e);
    const com = (parametros: object) => rotinaDe(e, origem, { parametros: JSON.stringify(parametros) });
    const rotinas = [await com({ canal_id }), await com({ pipeline_id }), await com({})];
    await pool.query("delete from public.channel_sessions where id = $1", [canal_id]);
    await pool.query("delete from public.crm_pipelines where id = $1", [pipeline_id]);
    const feitos = [];
    for (const r of rotinas) feitos.push([(await r.disparo()).motivo, await campo("rotinas", "situacao", r.rotina), await campo("rotinas", "motivo_pausa", r.rotina)]);
    expect(feitos).toEqual([["limite_apagado", "pausada", "limite_apagado"], ["limite_apagado", "pausada", "limite_apagado"], [null, "ativa", null]]);
  });
});

describe("Trabalhadores: excluir ao mesmo tempo que outra gravação", () => {
  const VOLTAS = 30;
  const comDetalhe = (promessa: Promise<unknown>) =>
    promessa.then(() => "passou", (x: Error & { detail?: string; where?: string }) => [x.message, x.detail, x.where].join("\n"));
  const maisConversas = async (e: Empresa, contato: string) => {
    for (let n = 0; n < 3; n += 1) {
      const canal = randomUUID();
      await pool.query("insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted) values ($1, $2, $3, '\\x00')", [canal, e.org, `c-${canal}`]);
      const conversa = await valor<string>("insert into public.conversations (organization_id, contact_id, channel_session_id) values ($1, $2, $3) returning id", [e.org, contato, canal]);
      await pool.query(
        "insert into public.messages (organization_id, conversation_id, contact_id, channel_session_id, direction, type, body, status) values ($1, $2, $3, $4, 'inbound', 'text', 'Olá fictício', 'delivered')",
        [e.org, conversa, contato, canal]);
    }
  };

  // Excluir e anonimizar a MESMA ficha disputam travas do núcleo, com ou sem o módulo: uma das duas pode ser recusada.
  it("a mesma ficha, ou a absorvida por ela, com várias conversas: uma termina, o texto sai, e a de outra pessoa não espera por isso", async () => {
    const e = await abrirEmpresa();
    for (let n = 0; n < VOLTAS; n += 1) {
      const [p, absorvida, outra] = [await pessoa(e.org), await pessoa(e.org), await pessoa(e.org)];
      await maisConversas(e, p.contato);
      await pool.query("update public.contacts set is_merged_into = $2 where id = $1", [absorvida.contato, p.contato]);
      const id = await ligada(e, "conversa", p.conversa);
      await pool.query("delete from public.crm_leads where contact_id = any($1)", [[p.contato, absorvida.contato]]);
      // Uma ficha e a que ela absorveu, anonimizadas juntas, disputam travas do núcleo: por isso nunca as duas na mesma volta.
      const quem = n % 4 < 2 ? p : absorvida;
      const comandos = [() => apagar(e, p.contato), () => anonimizar(e, quem.contato), () => anonimizar(e, outra.contato)];
      const feitos = await Promise.all((n % 2 === 0 ? comandos : comandos.reverse()).map((comando) => comDetalhe(comando())));
      if (n % 2) feitos.reverse();
      expect(feitos[2], `volta ${n}`).toBe("passou");
      expect(feitos.slice(0, 2), `volta ${n}`).toContain("passou");
      expect(await pedido(id)).toBe(FORA);
    }
  });

  /** Quatro fichas, cada uma com a conversa lida e um compromisso cancelado, excluídas enquanto a outra gravação corre. */
  const regra = async (e: Empresa, ligada: boolean) => {
    const admin = await membro(e.org, "admin");
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: admin, role: "authenticated", aal: "aal2" })]);
      await c.query("select public.fn_definir_cliente_pela_agenda($1, $2)", [e.org, ligada]);
      await c.query("commit");
    } catch (x) {
      await c.query("rollback");
      throw x;
    } finally {
      c.release();
    }
  };
  type Ficha = Pessoa & { compromisso: string };
  const JUNTOS: Record<string, { regraAntes: boolean; comandos: (e: Empresa, fichas: Ficha[]) => (() => Promise<unknown>)[] }> = {
    "ligar a regra de cliente pela agenda": { regraAntes: false, comandos: (e) => [() => regra(e, true)] },
    "remarcar com a regra ligada": {
      regraAntes: true,
      comandos: (_e, fichas) => fichas.map((f) => () => pool.query(
        "update public.calendar_appointments set status = 'confirmed', cancelled_at = null, starts_at = starts_at + interval '10 minutes' where id = $1", [f.compromisso])),
    },
    "marcar como pessoal": {
      regraAntes: false,
      comandos: (_e, fichas) => fichas.map((f) => () => pool.query("update public.contacts set is_personal = true where id = $1", [f.contato])),
    },
  };
  it.each(Object.entries(JUNTOS))("%s: ninguém trava ninguém", async (_nome, { regraAntes, comandos }) => {
    for (let n = 0; n < VOLTAS / 2; n += 1) {
      const e = await abrirEmpresa();
      await regra(e, regraAntes);
      const fichas: Ficha[] = [];
      for (let i = 0; i < 4; i += 1) {
        const p = await pessoa(e.org);
        await pool.query("delete from public.crm_leads where contact_id = $1", [p.contato]);
        const compromisso = await valor<string>(
          `insert into public.calendar_appointments (organization_id, contact_id, conversation_id, owner_user_id, title, starts_at, ends_at, status, cancelled_at)
           values ($1, $2, $3, $4, 'Fictício', now() + make_interval(hours => $5), now() + make_interval(hours => $5 + 1), 'cancelled', now()) returning id`,
          [e.org, p.contato, p.conversa, e.autor, 2 * i + 1]);
        fichas.push({ ...p, compromisso });
      }
      const [excluir, outros] = [fichas.map((f) => () => apagar(e, f.contato)), comandos(e, fichas)];
      const ordem = n % 2 ? [...outros, ...excluir] : fichas.flatMap((_, i) => [excluir[i]!, ...outros.slice(i, i + 1)]);
      const feitos = await Promise.all(ordem.map((comando) => comDetalhe(comando())));
      expect(feitos.filter((f) => /deadlock/i.test(f)), `volta ${n}`).toEqual([]);
    }
  });

  it("conversas de vários contatos num comando só, contra a anonimização de cada um", async () => {
    const e = await abrirEmpresa();
    for (let n = 0; n < VOLTAS; n += 1) {
      const pessoas = await Promise.all([1, 2, 3, 4].map(() => pessoa(e.org)));
      const id = await ligada(e, "conversa", pessoas[3]!.conversa);
      const excluir = comDetalhe(pool.query("delete from public.conversations where id = any($1)", [pessoas.map((p) => p.conversa)]));
      expect(await Promise.all([excluir, ...pessoas.map((p) => comDetalhe(anonimizar(e, p.contato)))]), `volta ${n}`).toEqual(Array(5).fill("passou"));
      expect(await pedido(id)).toBe(FORA);
    }
  });
});

describe("Trabalhadores: em quem não instalou o módulo", () => {
  it("trocar e excluir negócio, conversa e contato, e anonimizar, seguem funcionando", async () => {
    const e = await abrirEmpresa();
    const [p, outra] = [await pessoa(e.org), await pessoa(e.org)];
    const c = await pool.connect();
    try {
      await c.query("begin");
      const { rows } = await c.query("select relname from pg_class where relkind = 'r' and relname like 'trabalhadores\\_%' and relnamespace = 'public'::regnamespace");
      expect(rows.length).toBeGreaterThan(20);
      await c.query(`drop table ${rows.map((r) => `public.${r.relname}`).join(", ")} cascade`);
      // Conexão nova de plano: o que foi planejado com as tabelas não vale.
      await c.query("discard plans");
      await c.query("update public.crm_leads set contact_id = $2 where id = $1", [p.negocio, outra.contato]);
      await c.query("delete from public.crm_leads where organization_id = $1", [e.org]);
      await c.query("select public.fn_apagar_contato_com_historico($1, $2)", [p.contato, e.org]);
      await c.query("select public.fn_lgpd_cascade_redact_contact($1, $2, gen_random_uuid())", [e.org, outra.contato]);
    } finally {
      await c.query("rollback");
      c.release();
    }
  });
});
