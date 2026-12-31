import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  abrirEmpresa, contratar, criar, encerrar, entregar, erro, execucoes, instalar, linhas, mudar, pessoa, pool, reivindicarSempre, tarefa,
  valor,
  type Empresa,
} from "./trabalhadores-apoio";

/** MÓDULO `trabalhadores`: rotinas por horário, no fuso da empresa, e por acontecimento. */
beforeAll(async () => {
  await instalar();
});
beforeEach(async () => {
  await pool.query("delete from public.trabalhadores_equipe");
});
afterAll(() => pool.end());

const proxima = async (periodicidade: string, dia: number | null, hora: string, fuso: string, apos: string) =>
  (await valor<Date>("select public.fn_trabalhadores_proxima_em($1, $2::smallint, $3::time, $4, $5)", [periodicidade, dia, hora, fuso, apos])).toISOString();
const rotina = (e: Empresa, colunas: Record<string, unknown> = {}): Promise<string> => {
  const linha: Record<string, unknown> = {
    organization_id: e.org, trabalhador_id: e.trabalhador, titulo: "Rotina fictícia", pedido: "Leia o dia fictício", criada_por: e.autor,
    ...(colunas.gatilho === "evento" ? {} : { periodicidade: "diaria", hora: "08:00", fuso: "America/Sao_Paulo" }), ...colunas,
  };
  const nomes = Object.keys(linha);
  return valor(
    `insert into public.trabalhadores_rotinas (${nomes.join(", ")}) values (${nomes.map((_, i) => `$${i + 1}`).join(", ")}) returning id`,
    Object.values(linha));
};
const atrasar = (id: string, quanto: string) =>
  pool.query("update public.trabalhadores_rotinas set proxima_em = now() - $2::interval where id = $1", [id, quanto]);
const agendar = (fora: string[] = []) => valor<Record<string, number>>("select public.fn_trabalhadores_agendar($1)", [fora]);
const NADA = { criadas: 0, perdidas: 0, agrupadas: 0, pausadas: 0, falhas: 0 };
const estado = async (id: string) =>
  (await linhas("select situacao, motivo_pausa, falhas_seguidas, proxima_em > now() as adiante from public.trabalhadores_rotinas where id = $1", [id]))[0];
const tarefasDa = async (id: string) =>
  (await linhas<{ id: string }>("select id from public.trabalhadores_tarefas where rotina_id = $1 order by created_at", [id])).map((l) => l.id);
const disparos = async (id: string) =>
  (await linhas<{ s: string }>("select concat_ws('/', situacao, motivo, quantidade) as s from public.trabalhadores_disparos where rotina_id = $1 order by created_at, chave", [id])).map((l) => l.s);

describe("Trabalhadores: a próxima data", () => {
  it.each([
    ["diária, antes da hora", "diaria", null, "08:00", "America/Sao_Paulo", "2030-01-31T10:59:59Z", "2030-01-31T11:00:00.000Z"],
    ["diária, na hora exata: a seguinte, na virada do mês", "diaria", null, "08:00", "America/Sao_Paulo", "2030-01-31T11:00:00Z", "2030-02-01T11:00:00.000Z"],
    ["semanal, no próprio dia, antes", "semanal", 0, "08:00", "America/Sao_Paulo", "2030-01-06T10:00:00Z", "2030-01-06T11:00:00.000Z"],
    ["semanal, no próprio dia, depois", "semanal", 0, "08:00", "America/Sao_Paulo", "2030-01-06T12:00:00Z", "2030-01-13T11:00:00.000Z"],
    ["8h antes do horário de verão", "diaria", null, "08:00", "America/New_York", "2027-03-13T00:00:00Z", "2027-03-13T13:00:00.000Z"],
    ["8h depois do horário de verão", "diaria", null, "08:00", "America/New_York", "2027-03-13T13:00:00Z", "2027-03-14T12:00:00.000Z"],
    ["8h na volta do horário de verão", "diaria", null, "08:00", "America/New_York", "2027-11-06T12:00:00Z", "2027-11-07T13:00:00.000Z"],
    ["fuso inválido usa o do produto", "diaria", null, "08:00", "Lugar/Nenhum", "2030-01-01T00:00:00Z", "2030-01-01T11:00:00.000Z"],
  ] as const)("%s", async (_nome, periodicidade, dia, hora, fuso, apos, espera) => {
    expect(await proxima(periodicidade, dia, hora, fuso, apos)).toBe(espera);
  });

  it.each([["hora que não existe", "02:30", "2027-03-14"], ["hora que se repete", "01:30", "2027-11-07"]])("%s dispara uma vez no dia", async (_nome, hora, dia) => {
    const vistos: string[] = [];
    let apos = `${dia}T04:00:00Z`;
    for (let n = 0; n < 2; n += 1) vistos.push((apos = await proxima("diaria", null, hora, "America/New_York", apos)));
    expect(vistos[0]!.slice(0, 10)).toBe(dia);
    expect(vistos[1]!.slice(0, 10)).not.toBe(dia);
  });

  it("criar, trocar a hora, pausar e retomar: quem grava a rotina nunca calcula a data", async () => {
    const id = await rotina(await abrirEmpresa());
    const data = () => valor<Date | null>("select proxima_em from public.trabalhadores_rotinas where id = $1", [id]);
    const antes = (await data())!;
    expect(antes.getUTCHours()).toBe(11);
    await pool.query("update public.trabalhadores_rotinas set hora = '09:00' where id = $1", [id]);
    expect((await data())!.getUTCHours()).toBe(12);
    await pool.query("update public.trabalhadores_rotinas set situacao = 'pausada' where id = $1", [id]);
    expect(await data()).toBeNull();
    await pool.query("update public.trabalhadores_rotinas set situacao = 'ativa' where id = $1", [id]);
    expect([(await data())! > new Date(), await agendar()]).toEqual([true, NADA]);
  });
});

describe("Trabalhadores: agendar", () => {
  it("cria uma tarefa por batida, com o período do dia civil anterior, e avança", async () => {
    const e = await abrirEmpresa("America/New_York");
    const id = await rotina(e, { fuso: "America/New_York" });
    await atrasar(id, "5 hours 59 minutes");
    expect(await agendar()).toEqual({ ...NADA, criadas: 1 });
    expect(await agendar()).toEqual(NADA);
    const [criada] = await tarefasDa(id);
    expect(await linhas(
      `select origem, periodo_fim = ((now() - interval '5 hours 59 minutes') at time zone 'America/New_York')::date::timestamp at time zone 'America/New_York' as ate_hoje,
              (periodo_inicio at time zone 'America/New_York') = (periodo_fim at time zone 'America/New_York') - interval '1 day' as um_dia
         from public.trabalhadores_tarefas where id = $1`, [criada])).toEqual([{ origem: "rotina", ate_hoje: true, um_dia: true }]);
    expect(await execucoes(criada!)).toEqual(["na_fila"]);
    expect(await estado(id)).toMatchObject({ situacao: "ativa", adiante: true });
  });

  it("servidor parado: uma marca de horário perdido, não uma por dia", async () => {
    const id = await rotina(await abrirEmpresa());
    await atrasar(id, "3 days");
    expect(await agendar()).toEqual({ ...NADA, perdidas: 1 });
    expect(await agendar()).toEqual(NADA);
    expect([await tarefasDa(id), await disparos(id), (await estado(id))?.adiante]).toEqual([[], ["pulou/horario_perdido/1"], true]);
  });

  it("com a anterior ainda em andamento não acumula", async () => {
    const id = await rotina(await abrirEmpresa());
    await atrasar(id, "2 minutes");
    await agendar();
    await atrasar(id, "1 minute");
    expect(await agendar()).toEqual({ ...NADA, agrupadas: 1 });
    expect(await tarefasDa(id)).toHaveLength(1);
  });

  it("autor sem acesso pausa a rotina; empresa parada, desligada ou trabalhador pausado só esperam", async () => {
    const e = await abrirEmpresa();
    const id = await rotina(e);
    await atrasar(id, "1 minute");
    expect(await agendar([e.org])).toEqual(NADA);
    await pool.query("update public.trabalhadores_equipe set situacao = 'pausado' where id = $1", [e.trabalhador]);
    expect(await agendar()).toEqual(NADA);
    await pool.query("update public.trabalhadores_equipe set situacao = 'ativo' where id = $1", [e.trabalhador]);
    await pool.query("update public.user_organizations set revoked_at = now() where user_id = $1", [e.autor]);
    expect(await agendar()).toEqual({ ...NADA, pausadas: 1 });
    expect(await estado(id)).toMatchObject({ situacao: "pausada", motivo_pausa: "autor_sem_acesso" });
    expect(await tarefasDa(id)).toEqual([]);
  });

  it("uma rotina com problema não impede a seguinte", async () => {
    const e = await abrirEmpresa();
    const ruim = await rotina(e, { parametros: '{"canal_id": "isto não é um id"}' });
    const vazia = await rotina(e, { pedido: " " });
    const boa = await rotina(e, { trabalhador_id: await contratar(e.org) });
    for (const [id, quanto] of [[ruim, "3 minutes"], [vazia, "2 minutes"], [boa, "1 minute"]] as const) await atrasar(id, quanto);
    expect(await agendar()).toEqual({ ...NADA, criadas: 1, pausadas: 1, falhas: 1 });
    expect(await tarefasDa(boa)).toHaveLength(1);
    expect(await estado(vazia)).toMatchObject({ situacao: "pausada", motivo_pausa: "pedido_vazio" });
  });

  it("a empresa mudou de fuso: a rotina acompanha", async () => {
    const e = await abrirEmpresa("America/Manaus");
    const id = await rotina(e, { fuso: "America/Manaus" });
    const hora = async () => (await valor<Date>("select proxima_em from public.trabalhadores_rotinas where id = $1", [id])).getUTCHours();
    expect(await hora()).toBe(12);
    await pool.query("update public.organizations set timezone = 'America/Sao_Paulo' where id = $1", [e.org]);
    await agendar();
    expect(await hora()).toBe(11);
  });

  it("falhas seguidas contam, uma concluída zera e cancelada não mexe", async () => {
    const e = await abrirEmpresa();
    const id = await rotina(e);
    let minutos = 1;
    const rodar = async (motivo: string | null) => {
      // Um horário por vez: dois disparos no mesmo segundo são um só.
      await atrasar(id, `${(minutos += 1)} minutes`);
      await agendar();
      const t = await reivindicarSempre();
      if (!motivo) await entregar(t);
      await encerrar(t, motivo);
      return (await estado(id))?.falhas_seguidas;
    };
    expect([await rodar("sem_login"), await rodar("sem_login")]).toEqual([1, 2]);
    await atrasar(id, "1 minute");
    await agendar();
    await pool.query("select public.fn_trabalhadores_mudar($1, $2, 'cancelar', $3)", [e.org, (await tarefasDa(id)).at(-1), e.autor]);
    expect((await estado(id))?.falhas_seguidas).toBe(2);
    expect(await rodar(null)).toBe(0);
  });
});

describe("Trabalhadores: o aviso da rotina na Central", () => {
  const avisos = (id: string) =>
    linhas("select status, title, kind, ref_kind from public.agent_inbox_items where ref_id = $1 order by created_at, status", [id]);
  const pausada = { title: "Uma rotina dos trabalhadores foi pausada sozinha", kind: "other", ref_kind: "trabalhadores_rotina" };
  const falhando = { ...pausada, title: "Uma rotina dos trabalhadores falhou duas vezes seguidas" };
  const mudarRotina = (id: string, campos: string) => pool.query(`update public.trabalhadores_rotinas set ${campos} where id = $1`, [id]);

  it("pausada pelo servidor: um aviso só, que fecha quando ela volta", async () => {
    const e = await abrirEmpresa();
    const id = await rotina(e, { titulo: "Maria Fictícia", pedido: "Ligue para Maria Fictícia" });
    await pool.query("update public.user_organizations set revoked_at = now() where user_id = $1", [e.autor]);
    await atrasar(id, "1 minute");
    await agendar();
    expect(await avisos(id)).toEqual([{ status: "open", ...pausada }]);
    expect(await valor("select title || body from public.agent_inbox_items where ref_id = $1", [id])).not.toContain("Fictícia");
    // Alguém resolveu e a rotina segue pausada: a rodada seguinte não abre outro.
    await pool.query("update public.agent_inbox_items set status = 'resolved' where ref_id = $1", [id]);
    await agendar();
    await pool.query("select public.fn_trabalhadores_disparar($1, $2, 'outro', '[]', 1)", [e.org, id]);
    expect(await avisos(id)).toEqual([{ status: "resolved", ...pausada }]);
    await pool.query("update public.agent_inbox_items set status = 'open' where ref_id = $1", [id]);
    await mudarRotina(id, "situacao = 'ativa'");
    expect(await avisos(id)).toEqual([{ status: "resolved", ...pausada }]);
  });

  it("duas falhas seguidas avisam uma vez; a terceira não repete, e dar certo fecha", async () => {
    const id = await rotina(await abrirEmpresa());
    for (const n of [1, 2, 3]) {
      await mudarRotina(id, `falhas_seguidas = ${n}`);
      expect(await avisos(id)).toEqual(n === 1 ? [] : [{ status: "open", ...falhando }]);
    }
    await mudarRotina(id, "falhas_seguidas = 0");
    expect(await avisos(id)).toEqual([{ status: "resolved", ...falhando }]);
  });

  it("pausar de propósito não avisa e fecha o que havia; excluir também fecha; em espanhol, o texto acompanha a empresa", async () => {
    const e = await abrirEmpresa();
    const id = await rotina(e);
    await mudarRotina(id, "situacao = 'pausada'");
    expect(await avisos(id)).toEqual([]);
    await mudarRotina(id, "situacao = 'ativa'");
    await mudarRotina(id, "falhas_seguidas = 2");
    await mudarRotina(id, "situacao = 'pausada'");
    expect(await avisos(id)).toEqual([{ status: "resolved", ...falhando }]);
    await pool.query("update public.organizations set locale = 'es' where id = $1", [e.org]);
    const outra = await rotina(e);
    await mudarRotina(outra, "falhas_seguidas = 2");
    expect(await avisos(outra)).toMatchObject([{ status: "open", title: "Una rutina de los trabajadores falló dos veces seguidas" }]);
    await pool.query("delete from public.trabalhadores_rotinas where id = $1", [outra]);
    expect(await avisos(outra)).toMatchObject([{ status: "resolved" }]);
  });
});

describe("Trabalhadores: rotina por acontecimento", () => {
  const disparar = (e: Empresa, id: string, chave: string, negocios: string[] = [], quantidade = 1) =>
    valor<{ situacao: string; motivo: string | null; tarefa_id: string | null }>("select public.fn_trabalhadores_disparar($1, $2, $3, $4, $5)", [
      e.org, id, chave, JSON.stringify(negocios.map((alvo_id) => ({ tipo: "negocio", alvo_id }))), quantidade]);
  const alvos = (t: string) => valor<number>("select count(*)::int from public.trabalhadores_vinculos where tarefa_id = $1", [t]);

  it("disparo igual não cria outra tarefa; diferente, com ela ainda na fila, junta o alvo", async () => {
    const e = await abrirEmpresa();
    const id = await rotina(e, { gatilho: "evento", evento: "negocio_parado", max_alvos: 2 });
    const [a, b, c] = [(await pessoa(e.org)).negocio, (await pessoa(e.org)).negocio, (await pessoa(e.org)).negocio];
    const primeiro = await disparar(e, id, "negocio:a", [a]);
    expect(primeiro).toMatchObject({ situacao: "criou", motivo: null });
    const t = primeiro.tarefa_id!;
    expect(await disparar(e, id, "negocio:a", [a], 4)).toEqual({ situacao: "juntou", motivo: "disparo_repetido", tarefa_id: t });
    expect(await disparar(e, id, "negocio:b", [b])).toEqual({ situacao: "juntou", motivo: null, tarefa_id: t });
    expect(await alvos(t)).toBe(2);
    // O teto de alvos também vale para o que se junta.
    expect(await disparar(e, id, "negocio:c", [c])).toEqual({ situacao: "pulou", motivo: "limite_de_alvos", tarefa_id: null });
    expect(await alvos(t)).toBe(2);
    expect([await tarefasDa(id), await disparos(id)]).toEqual([[t], ["criou/5", "juntou/1", "pulou/limite_de_alvos/1"]]);
  });

  it("com a tarefa já começada, pula; a mesma chave vale de novo depois", async () => {
    const e = await abrirEmpresa();
    const id = await rotina(e, { gatilho: "evento", evento: "cliente_aguardando" });
    await disparar(e, id, "um");
    const t = await reivindicarSempre();
    expect(await disparar(e, id, "dois")).toEqual({ situacao: "pulou", motivo: "anterior_em_andamento", tarefa_id: null });
    await entregar(t);
    await encerrar(t);
    expect(await tarefa(t.tarefa_id)).toBe("concluida");
    expect(await disparar(e, id, "dois")).toMatchObject({ situacao: "criou" });
  });

  it("pausada, desligada, sem autor, de outra empresa e com alvo pessoal: nada nasce", async () => {
    const e = await abrirEmpresa();
    const id = await rotina(e, { gatilho: "evento", evento: "negocio_parado" });
    const p = await pessoa(e.org);
    await pool.query("update public.contacts set is_personal = true, personal_owner_user_id = $2 where id = $1", [p.contato, e.autor]);
    expect((await disparar(e, id, "pessoal", [p.negocio])).motivo).toBe("alvo_fora");
    expect((await estado(id))?.situacao).toBe("ativa");
    expect(await erro(disparar(await abrirEmpresa(), id, "x"))).toBe("trabalhadores_rotina_inexistente");
    expect(await erro(disparar(e, id, " "))).toBe("trabalhadores_chave_vazia");
    await pool.query("update public.trabalhadores_rotinas set situacao = 'pausada' where id = $1", [id]);
    expect((await disparar(e, id, "x")).motivo).toBe("rotina_pausada");
    await pool.query("update public.trabalhadores_rotinas set situacao = 'ativa' where id = $1", [id]);
    await pool.query("update public.organizations set settings = '{}' where id = $1", [e.org]);
    expect((await disparar(e, id, "y")).motivo).toBe("empresa_desligada");
    expect(await tarefasDa(id)).toEqual([]);
  });

  it("a forma acompanha o gatilho", async () => {
    const e = await abrirEmpresa();
    const FORMA = "trabalhadores_rotinas_forma_do_gatilho_check";
    expect(await erro(rotina(e, { gatilho: "evento" }))).toContain(FORMA);
    expect(await erro(rotina(e, { evento: "negocio_parado" }))).toContain(FORMA);
    expect(await erro(rotina(e, { gatilho: "evento", evento: "negocio_parado", hora: "08:00" }))).toContain(FORMA);
    expect(await erro(rotina(e, { hora: null }))).toContain(FORMA);
  });
});

describe("Trabalhadores: quem escreveu o pedido", () => {
  const marca = (tabela: "tarefas" | "rotinas", id: string) =>
    valor<boolean>(`select pedido_de_trabalhador from public.trabalhadores_${tabela} where id = $1`, [id]);
  const copiar = (e: Empresa, tarefa_de_origem_id: string, colunas = {}) =>
    rotina(e, { gatilho: "evento", evento: "negocio_parado", tarefa_de_origem_id, ...colunas });
  const disparar = async (e: Empresa, id: string) =>
    (await valor<{ tarefa_id: string }>("select public.fn_trabalhadores_disparar($1, $2, 'k' || gen_random_uuid(), '[]', 1)", [e.org, id])).tarefa_id;
  /** A mãe é de uma pessoa; a filha, do trabalhador que a executava. */
  async function maeEFilha(e: Empresa) {
    const mae = await criar(e);
    const t = await reivindicarSempre();
    const filha = await criar(e, { tarefa_mae_id: mae, execucao_mae_id: t.execucao_id });
    await entregar(t);
    await encerrar(t);
    return { mae, filha };
  }

  it("o que um trabalhador delegou leva a marca para a rotina, a tarefa dela e a cópia seguinte; o da pessoa, não", async () => {
    const e = await abrirEmpresa();
    const { mae, filha } = await maeEFilha(e);
    const deGente = await criar(e, { tarefa_mae_id: mae });
    expect([await marca("tarefas", mae), await marca("tarefas", filha), await marca("tarefas", deGente)]).toEqual([false, true, false]);
    const [dela, daPessoa] = [await copiar(e, filha), await copiar(e, mae)];
    const [tDela, tDaPessoa] = [await disparar(e, dela), await disparar(e, daPessoa)];
    const segunda = await copiar(e, tDela);
    expect([await marca("rotinas", dela), await marca("tarefas", tDela), await marca("rotinas", segunda)]).toEqual([true, true, true]);
    expect([await marca("rotinas", daPessoa), await marca("tarefas", tDaPessoa)]).toEqual([false, false]);
  });

  it("apagar a tarefa de origem não apaga a marca", async () => {
    const e = await abrirEmpresa();
    const { mae, filha } = await maeEFilha(e);
    const id = await copiar(e, filha);
    const antes = await disparar(e, id);
    await pool.query("delete from public.trabalhadores_tarefas where raiz_id = $1", [mae]);
    expect(await valor("select tarefa_de_origem_id from public.trabalhadores_rotinas where id = $1", [id])).toBeNull();
    await mudar(e, antes, "cancelar");
    expect([await marca("rotinas", id), await marca("tarefas", antes), await marca("tarefas", await disparar(e, id))]).toEqual([true, true, true]);
  });

  it("só o banco preenche: gravar a coluna não muda nada, e editar o texto da rotina também não", async () => {
    const e = await abrirEmpresa();
    const { mae, filha } = await maeEFilha(e);
    const [dela, daPessoa] = [await copiar(e, filha, { pedido_de_trabalhador: false }), await copiar(e, mae, { pedido_de_trabalhador: true })];
    const trocar = (tabela: string, id: string, coluna: string, para: unknown) =>
      pool.query(`update public.trabalhadores_${tabela} set ${coluna} = $2 where id = $1`, [id, para]);
    await trocar("tarefas", filha, "pedido_de_trabalhador", false);
    await trocar("tarefas", mae, "pedido_de_trabalhador", true);
    await trocar("rotinas", dela, "pedido_de_trabalhador", false);
    await trocar("rotinas", daPessoa, "pedido_de_trabalhador", true);
    await trocar("rotinas", dela, "titulo", "Outro título fictício");
    await trocar("rotinas", dela, "pedido", "Leia o dia fictício");
    const todas = async () => [await marca("tarefas", filha), await marca("tarefas", mae), await marca("rotinas", dela), await marca("rotinas", daPessoa)];
    expect(await todas()).toEqual([true, false, true, false]);
    await pool.query("update public.trabalhadores_rotinas set titulo = 'Título novo fictício', pedido = 'Outro pedido fictício' where id = any($1)", [[dela, daPessoa]]);
    expect(await todas()).toEqual([true, false, true, false]);
    expect(await marca("tarefas", await disparar(e, dela))).toBe(true);
  });
});

describe("Trabalhadores: até onde cada um leu", () => {
  const ACIMA = "2030-01-01T00:00:00Z";
  const marcar = (e: Empresa, conversa: string, quem: { rotina_id?: string; trabalhador_id?: string }) =>
    pool.query(
      `insert into public.trabalhadores_marcos (organization_id, conversation_id, criada_em, mensagem_id, rotina_id, trabalhador_id)
       values ($1, $2, $3, gen_random_uuid(), $4, $5)`, [e.org, conversa, ACIMA, quem.rotina_id ?? null, quem.trabalhador_id ?? null]);
  const deQuem = async (e: Empresa) =>
    (await linhas<{ q: string }>("select coalesce(rotina_id, trabalhador_id)::text as q from public.trabalhadores_marcos where organization_id = $1", [e.org]))
      .map((l) => l.q).sort();

  it("cada rotina e cada trabalhador tem o seu ponto na mesma conversa, e um só", async () => {
    const e = await abrirEmpresa();
    const p = await pessoa(e.org);
    const [a, b, colega] = [await rotina(e), await rotina(e), await contratar(e.org)];
    const quem = [{ rotina_id: a }, { rotina_id: b }, { trabalhador_id: e.trabalhador }, { trabalhador_id: colega }];
    for (const q of quem) await marcar(e, p.conversa, q);
    for (const q of quem) expect(await erro(marcar(e, p.conversa, q))).toMatch(/duplicate key/);
    expect(await deQuem(e)).toEqual([a, b, e.trabalhador, colega].sort());
    // De ninguém, ou dos dois.
    expect(await erro(marcar(e, p.conversa, {}))).toMatch(/quem_le_check/);
    expect(await erro(marcar(e, p.conversa, { rotina_id: a, trabalhador_id: colega }))).toMatch(/quem_le_check/);
    // Um ponto não segura quem lê: sai a rotina, sai o trabalhador, e só o ponto dele vai junto.
    await pool.query("delete from public.trabalhadores_rotinas where id = $1", [a]);
    await pool.query("delete from public.trabalhadores_equipe where id = $1", [colega]);
    expect(await deQuem(e)).toEqual([b, e.trabalhador].sort());
  });

  it("a fusão, a anonimização, o prazo de guarda e a reinstalação mantêm os pontos; a exclusão da conversa os leva", async () => {
    const e = await abrirEmpresa();
    const [p, absorvida] = [await pessoa(e.org), await pessoa(e.org)];
    const quem = { rotina_id: await rotina(e) };
    for (const conversa of [p.conversa, absorvida.conversa]) {
      await marcar(e, conversa, quem);
      await marcar(e, conversa, { trabalhador_id: e.trabalhador });
    }
    const total = () => valor<number>("select count(*)::int from public.trabalhadores_marcos where organization_id = $1", [e.org]);
    const id = await criar(e, { vinculos: [{ tipo: "contato", alvo_id: absorvida.contato }] });
    await pool.query("select public.fn_mesclar_contatos($1, $2, $3)", [e.org, p.contato, [absorvida.contato]]);
    expect(await total()).toBe(4);
    await pool.query("select public.fn_lgpd_cascade_redact_contact($1, $2, gen_random_uuid())", [e.org, p.contato]);
    expect([await tarefa(id), await total()]).toEqual(["cancelada/texto_redigido", 4]);
    await pool.query("update public.trabalhadores_tarefas set created_at = now() - interval '400 days' where id = $1", [id]);
    expect(await valor("select public.fn_expurgar_trabalhadores_vencidos(365, 1000)")).toBe(1);
    await pool.query("select public.fn_trabalhadores_provisionar()");
    expect(await total()).toBe(4);
    await pool.query("delete from public.conversations where id = $1", [absorvida.conversa]);
    expect(await total()).toBe(2);
  });
});
