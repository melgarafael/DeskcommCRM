import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { TIPOS_DE_ALVO } from "@/lib/trabalhadores/contratos";
import { collectExportData } from "@/lib/lgpd/export-collector";
import { createAdminClient } from "@/lib/supabase/admin";
import { clienteSqlDoColetor } from "@/tests/helpers/coletor-em-sql";

import {
  abrirEmpresa, comentar, contratar, criar, encerrar, entregar, erro, eventos, execucoes, instalar, linhas, membro, mudar, pessoa, pool,
  propor, reivindicar, reivindicarSempre, sinal, tarefa, valor, varrer, type Empresa, type Trabalho,
} from "./trabalhadores-apoio";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

/** MÓDULO `trabalhadores`: os encontros entre redação, verba, árvore, dependência e fila. Só dados fictícios. */
beforeAll(async () => {
  await instalar();
});
afterEach(async () => {
  await pool.query("delete from public.trabalhadores_equipe");
});
afterAll(() => pool.end());

const MARCA = "Marca fictícia";
const REDIGIDA = "trabalhadores_tarefa_redigida";
const gravar = (tabela: string, linha: Record<string, unknown>): Promise<string> => {
  const nomes = Object.keys(linha);
  return valor(
    `insert into public.trabalhadores_${tabela} (${nomes.join(", ")}) values (${nomes.map((_, i) => `$${i + 1}`).join(", ")}) returning id`,
    Object.values(linha));
};
const anonimizar = (e: Empresa, contato: string) =>
  pool.query("select public.fn_lgpd_cascade_redact_contact($1, $2, gen_random_uuid())", [e.org, contato]);
const delegar = (e: Empresa, t: Trabalho, dados = {}) => criar(e, { tarefa_mae_id: t.tarefa_id, execucao_mae_id: t.execucao_id, ...dados });
const campo = <T = string>(tabela: string, coluna: string, id: string) =>
  valor<T>(`select ${coluna} from public.trabalhadores_${tabela} where id = $1`, [id]);
async function credenciar(e: Empresa, t: Trabalho): Promise<string> {
  const token = await valor<string>(
    `insert into public.api_tokens (organization_id, created_by, name, prefix, token_hash)
     values ($1, $2, 'Execução fictícia', 'tok_x', decode(md5(gen_random_uuid()::text), 'hex')) returning id`, [e.org, e.autor]);
  await pool.query("update public.trabalhadores_execucoes set api_token_id = $2, ferramentas = '{trabalho_ver}' where id = $1", [t.execucao_id, token]);
  return token;
}
const entregarEEncerrar = async (t: Trabalho) => {
  await entregar(t);
  return encerrar(t);
};
/** Relatório com um achado que cita a conversa. */
async function achar(e: Empresa, t: Trabalho, conversa: string): Promise<{ relatorio: string; achado: string }> {
  const relatorio = await gravar("relatorios", {
    organization_id: e.org, execucao_id: t.execucao_id, periodo_inicio: "2030-01-01", periodo_fim: "2030-01-02", conversas_no_periodo: 1, conversas_lidas: 1,
  });
  const achado = await gravar("achados", { organization_id: e.org, relatorio_id: relatorio, ordem: 1, categoria: "oportunidade", titulo: MARCA, explicacao: MARCA });
  await gravar("provas", { organization_id: e.org, achado_id: achado, conversation_id: conversa });
  return { relatorio, achado };
}
const coletar = (e: Empresa, contato: string) => {
  vi.mocked(createAdminClient).mockReturnValue(clienteSqlDoColetor(pool) as never);
  return collectExportData({ organizationId: e.org, requestId: randomUUID(), contactId: contato, externalCustomerId: null });
};
const tarefasDaCopia = async (e: Empresa, contato: string) =>
  ((await coletar(e, contato)).trabalhadores_registros ?? []).filter((r) => r.tabela === "tarefas").map((r) => r.id).sort();

describe("Trabalhadores: a pessoa sai enquanto alguém trabalha", () => {
  it("quem rodava para, perde o acesso, e nada do que ele ainda tinha na memória entra", async () => {
    const e = await abrirEmpresa();
    const p = await pessoa(e.org);
    const id = await criar(e, { vinculos: [{ tipo: "contato", alvo_id: p.contato }] });
    const t = await reivindicarSempre();
    const token = await credenciar(e, t);
    const { relatorio, achado } = await achar(e, t, p.conversa);
    const entrega = await gravar("entregas", { organization_id: e.org, tarefa_id: id, execucao_id: t.execucao_id, tipo: "texto", titulo: MARCA });
    await anonimizar(e, p.contato);

    expect(await execucoes(id)).toEqual(["parando/texto_redigido"]);
    expect(await tarefa(id)).toBe("cancelada/texto_redigido");
    expect(await valor("select revoked_at is not null from public.api_tokens where id = $1", [token])).toBe(true);
    expect(await sinal(t)).toBe("pare");
    const daExecucao = { organization_id: e.org, tarefa_id: id, execucao_id: t.execucao_id };
    const tentativas: Record<string, () => Promise<unknown>> = {
      comentario: () => valor("select public.fn_trabalhadores_comentar($1, $2, 'comentario', $3, null, $4, $5, null)", [e.org, id, MARCA, e.trabalhador, t.execucao_id]),
      ponto: () => valor("select public.fn_trabalhadores_guardar_ponto($1, $2, $3)", [t.execucao_id, token, JSON.stringify({ x: MARCA })]),
      entrega: () => gravar("entregas", { ...daExecucao, tipo: "texto", titulo: MARCA }),
      entregaCorrigida: () => pool.query("update public.trabalhadores_entregas set titulo = $2 where id = $1", [entrega, MARCA]),
      proposta: () => propor(t, 0, { titulo: MARCA }),
      comentarioDireto: () => gravar("comentarios", { ...daExecucao, tipo: "comentario", texto: MARCA }),
      relatorio: () => pool.query("update public.trabalhadores_relatorios set resumo = $2 where id = $1", [relatorio, MARCA]),
      achado: () => gravar("achados", { organization_id: e.org, relatorio_id: relatorio, ordem: 2, categoria: "oportunidade", titulo: MARCA, explicacao: MARCA }),
      prova: async () => gravar("provas", { organization_id: e.org, achado_id: achado, conversation_id: (await pessoa(e.org)).conversa }),
      resumo: () => pool.query("update public.trabalhadores_tarefas set resumo_final = $2 where id = $1", [id, MARCA]),
    };
    const recusas: Record<string, string> = {};
    for (const [nome, tentativa] of Object.entries(tentativas)) recusas[nome] = await erro(tentativa());
    expect(recusas).toEqual({
      ...Object.fromEntries(Object.keys(tentativas).map((n) => [n, REDIGIDA])),
      comentario: "trabalhadores_comentario_invalido", ponto: "trabalhadores_execucao_encerrada",
      // Sem resumo antes, o relatório não tinha o que redigir: a guarda é a da execução.
    });
    expect(await campo("achados", "titulo", achado)).toBe("[redigido]");
    await encerrar(t);
    expect(await reivindicar()).toBeNull();
  });

  it("achado gravado e ainda sem prova, de quem estava rodando, também sai", async () => {
    const e = await abrirEmpresa();
    const p = await pessoa(e.org);
    await criar(e, { vinculos: [{ tipo: "contato", alvo_id: p.contato }] });
    const t = await reivindicarSempre();
    const { achado } = await achar(e, t, (await pessoa(e.org)).conversa);
    await anonimizar(e, p.contato);
    expect(await campo("achados", "titulo", achado)).toBe("[redigido]");
  });

  it("gravação já aberta quando a redação chega espera a vez e é apagada; a que chega depois é recusada", async () => {
    const e = await abrirEmpresa();
    const p = await pessoa(e.org);
    const id = await criar(e, { vinculos: [{ tipo: "contato", alvo_id: p.contato }] });
    const t = await reivindicarSempre();
    const GRAVAR = "insert into public.trabalhadores_entregas (organization_id, tarefa_id, execucao_id, tipo, titulo) values ($1, $2, $3, 'texto', $4)";
    const cliente = await pool.connect();
    try {
      await cliente.query("begin");
      await cliente.query(GRAVAR, [e.org, id, t.execucao_id, MARCA]);
      const saida = anonimizar(e, p.contato);
      await pool.query("select pg_sleep(0.4)");
      await cliente.query("commit");
      await saida;
      expect(await linhas("select titulo from public.trabalhadores_entregas where tarefa_id = $1", [id])).toEqual([{ titulo: "[redigido]" }]);

      const q = await pessoa(e.org);
      await encerrar(t);
      const outra = await criar(e, { vinculos: [{ tipo: "contato", alvo_id: q.contato }] });
      const u = await reivindicarSempre();
      await cliente.query("begin");
      await cliente.query("select public.fn_lgpd_cascade_redact_contact($1, $2, gen_random_uuid())", [e.org, q.contato]);
      const tardia = erro(pool.query(GRAVAR, [e.org, outra, u.execucao_id, MARCA]));
      await pool.query("select pg_sleep(0.4)");
      await cliente.query("commit");
      expect(await tardia).toBe(REDIGIDA);
    } finally {
      cliente.release();
    }
  });

  it("na fila não chega a rodar; o que ela tinha aberto termina com o motivo, e ninguém a reabre sem o pedido", async () => {
    const e = await abrirEmpresa();
    const p = await pessoa(e.org);
    const falhou = await criar(e, { vinculos: [{ tipo: "contato", alvo_id: p.contato }] });
    await encerrar(await reivindicarSempre(), "sem_login");
    const id = await criar(e, { vinculos: [{ tipo: "contato", alvo_id: p.contato }] });
    const depende = await criar(e, { depende_de: [id] });
    await anonimizar(e, p.contato);
    expect(await reivindicar()).toBeNull();
    expect([await tarefa(id), await execucoes(id)]).toEqual(["cancelada/texto_redigido", ["cancelada/texto_redigido"]]);
    expect(await tarefa(depende)).toBe("bloqueada/dependencia_falhou");
    expect(await tarefa(falhou)).toBe("falhou/sem_login");
    expect(await erro(mudar(e, falhou, "retomar"))).toBe(REDIGIDA);
    expect(await erro(comentar(e, falhou, "pedido_de_ajuste"))).toBe(REDIGIDA);
  });

  it("a medição já agendada segue: ela só guarda números", async () => {
    const e = await abrirEmpresa();
    const p = await pessoa(e.org);
    const id = await criar(e, { vinculos: [{ tipo: "contato", alvo_id: p.contato }] });
    const t = await reivindicarSempre();
    const avaliacao = await gravar("avaliacoes", {
      organization_id: e.org, tarefa_id: id, indicador: "atendimentos", grupo_total: 1, janela_inicio: "2030-01-01", medir_em: "2030-01-08",
    });
    await entregarEEncerrar(t);
    await anonimizar(e, p.contato);
    expect([await tarefa(id), await campo("avaliacoes", "situacao", avaliacao)]).toEqual(["acompanhando", "agendada"]);
    await pool.query("update public.trabalhadores_avaliacoes set situacao = 'medida' where id = $1", [avaliacao]);
    await varrer();
    expect(await tarefa(id)).toBe("concluida");
  });

  it("item no meio da aplicação: o recibo entra sem o detalhe", async () => {
    const e = await abrirEmpresa();
    const p = await pessoa(e.org);
    await criar(e, { vinculos: [{ tipo: "contato", alvo_id: p.contato }] });
    const t = await reivindicarSempre();
    const proposta = await propor(t, 2);
    await valor("select public.fn_trabalhadores_decidir($1, $2, 'impressao-1', 'aprovar', $3)", [e.org, proposta, e.autor]);
    const item = await valor<{ id: string }>("select public.fn_trabalhadores_pegar_item($1, $2)", [e.org, proposta]);
    await anonimizar(e, p.contato);
    await valor("select public.fn_trabalhadores_fechar_item($1, $2, 'aplicado', null, $3)", [e.org, item.id, JSON.stringify({ alvo_tipo: "contato", detalhe: MARCA })]);
    expect(await campo("itens", "recibo", item.id)).toEqual({ alvo_tipo: "contato" });
    expect(await campo("propostas", "situacao", proposta)).toBe("aplicada_em_parte");
  });
});

describe("Trabalhadores: por onde uma tarefa chega a uma pessoa", () => {
  it("pelo achado que a cita: quem achou, a correção, a tarefa nascida dele e a proposta", async () => {
    const e = await abrirEmpresa();
    const p = await pessoa(e.org);
    const texto = { titulo: MARCA, pedido: MARCA };
    const achou = await criar(e, texto);
    const t = await reivindicarSempre();
    const { achado } = await achar(e, t, p.conversa);
    await encerrar(t);
    const correcao = await criar(e, texto);
    await pool.query("update public.trabalhadores_achados set tarefa_id = $2 where id = $1", [achado, correcao]);
    const nascida = await criar(e, { ...texto, origem: "achado", origem_id: achado });
    const comProposta = await criar(e, texto);
    await gravar("propostas", { organization_id: e.org, tarefa_id: comProposta, operacao: "memoria.anotar", titulo: MARCA, conteudo: "{}", impressao: "x", achado_id: achado });
    const alheia = await criar(e, texto);
    const ligadas = [achou, correcao, nascida, comProposta];
    expect(await tarefasDaCopia(e, p.contato)).toEqual([...ligadas].sort());
    await anonimizar(e, p.contato);
    expect(await Promise.all(ligadas.map((id) => campo("tarefas", "pedido", id)))).toEqual(ligadas.map(() => "[redigido]"));
    expect(await campo("tarefas", "pedido", alheia)).toBe(MARCA);
  });

  it.each([
    ["excluído", (n: string) => pool.query("delete from public.crm_leads where id = $1", [n])],
    ["passado a outra pessoa", async (n: string, e: Empresa) =>
      pool.query("update public.crm_leads set contact_id = $2 where id = $1", [n, (await pessoa(e.org)).contato])],
  ])("pelo negócio, mesmo depois de %s", async (_nome, mexer) => {
    const e = await abrirEmpresa();
    const p = await pessoa(e.org);
    const id = await criar(e, { pedido: MARCA, vinculos: [{ tipo: "negocio", alvo_id: p.negocio }] });
    const outra = await criar(e, { pedido: MARCA });
    const t = await reivindicarSempre();
    const proposta = await propor({ ...t, tarefa_id: outra, execucao_id: null as never }, 1, { justificativa: MARCA }, [{ tipo: "negocio", id: p.negocio }]);
    await mexer(p.negocio, e);
    expect(await tarefasDaCopia(e, p.contato)).toEqual([id, outra].sort());
    await anonimizar(e, p.contato);
    expect([await campo("tarefas", "pedido", id), await campo("tarefas", "pedido", outra), await campo("propostas", "justificativa", proposta)])
      .toEqual(["[redigido]", "[redigido]", "[redigido]"]);
  });

  it("excluir a empresa com negócio ligado a tarefa termina", async () => {
    const e = await abrirEmpresa();
    const p = await pessoa(e.org);
    await criar(e, { vinculos: [{ tipo: "negocio", alvo_id: p.negocio }] });
    expect(await erro(pool.query("delete from public.organizations where id = $1", [e.org]))).toBe("passou");
  });

  it("a rotina que nasceu da tarefa perde o texto e pausa; a que só repete o próprio pedido segue", async () => {
    const e = await abrirEmpresa();
    const p = await pessoa(e.org);
    const id = await criar(e, { pedido: MARCA, vinculos: [{ tipo: "contato", alvo_id: p.contato }] });
    const rotina = (colunas = {}) =>
      gravar("rotinas", {
        organization_id: e.org, trabalhador_id: e.trabalhador, titulo: MARCA, pedido: MARCA, periodicidade: "diaria", hora: "08:00",
        fuso: "America/Sao_Paulo", criada_por: e.autor, ...colunas,
      });
    const [nascida, propria] = [await rotina({ tarefa_de_origem_id: id }), await rotina()];
    expect(((await coletar(e, p.contato)).trabalhadores_registros ?? []).filter((r) => r.tabela === "rotinas").map((r) => r.id)).toEqual([nascida]);
    await anonimizar(e, p.contato);
    const ver = (r: string) => linhas("select titulo, pedido, situacao, motivo_pausa from public.trabalhadores_rotinas where id = $1", [r]);
    expect(await ver(nascida)).toEqual([{ titulo: "[redigido]", pedido: "[redigido]", situacao: "pausada", motivo_pausa: "texto_redigido" }]);
    expect(await ver(propria)).toEqual([{ titulo: MARCA, pedido: MARCA, situacao: "ativa", motivo_pausa: null }]);
    expect(await erro(rotina({ tarefa_de_origem_id: id }))).toBe(REDIGIDA);
    // Reativar sem escrever outro pedido não põe ninguém para trabalhar.
    await pool.query("update public.trabalhadores_rotinas set situacao = 'ativa' where id = $1", [nascida]);
    await pool.query("update public.trabalhadores_rotinas set proxima_em = now() - interval '1 minute' where id = $1", [nascida]);
    await pool.query("select public.fn_trabalhadores_agendar('{}')");
    expect(await ver(nascida)).toMatchObject([{ situacao: "pausada", motivo_pausa: "pedido_vazio" }]);
  });
});

describe("Trabalhadores: o alvo de um item", () => {
  it("é de um tipo conhecido, e cada tipo é conferido na empresa", async () => {
    const [e, outra] = [await abrirEmpresa(), await abrirEmpresa()];
    await criar(e);
    const proposta = await propor(await reivindicarSempre(), 0);
    let ordem = 0;
    const item = (alvo_tipo: string, alvo_id: string | null) =>
      erro(gravar("itens", { organization_id: e.org, proposta_id: proposta, ordem: (ordem += 1), alvo_tipo, alvo_id, acao: "criar" }));
    for (const tipo of TIPOS_DE_ALVO) {
      expect([tipo, await item(tipo, randomUUID())]).toEqual([tipo, "trabalhadores_referencia_de_outra_empresa"]);
      expect([tipo, await item(tipo, null)]).toEqual([tipo, "passou"]);
    }
    expect(await item("qualquer_coisa", null)).toContain("trabalhadores_itens_alvo_tipo_check");
    expect(await item("qualquer_coisa", randomUUID())).not.toBe("passou");
    const etapa = (org: string, negocio: string) => valor<string>("select stage_id from public.crm_leads where id = $1 and organization_id = $2", [negocio, org]);
    expect(await item("etapa", await etapa(outra.org, (await pessoa(outra.org)).negocio))).toBe("trabalhadores_referencia_de_outra_empresa");
    expect(await item("etapa", await etapa(e.org, (await pessoa(e.org)).negocio))).toBe("passou");
    expect([await item("jornada", outra.autor), await item("jornada", e.autor)]).toEqual(["trabalhadores_referencia_de_outra_empresa", "passou"]);
    // Trocar só o tipo também confere.
    const p = await pessoa(e.org);
    const id = await gravar("itens", { organization_id: e.org, proposta_id: proposta, ordem: 900, alvo_tipo: "contato", alvo_id: p.contato, acao: "criar" });
    expect(await erro(pool.query("update public.trabalhadores_itens set alvo_tipo = 'etapa' where id = $1", [id]))).toBe("trabalhadores_referencia_de_outra_empresa");
  });
});

describe("Trabalhadores: a verba da árvore", () => {
  const DEMAIS = "trabalhadores_verba_maior_que_a_da_mae";
  const sinalizar = (t: Trabalho, centavos: number) => sinal(t, { custo_microdolares: centavos * 10_000 });

  it("o que a neta gastou conta para a avó", async () => {
    const e = await abrirEmpresa();
    await criar(e, { verba_centavos: 100 });
    const t = await reivindicarSempre();
    const filha = await delegar(e, t, { verba_centavos: 100 });
    const neta = await criar(e, { tarefa_mae_id: filha, verba_centavos: 100 });
    await pool.query("update public.trabalhadores_tarefas set gasto_microdolares = 900000 where id = $1", [neta]);
    await pool.query("update public.trabalhadores_tarefas set situacao = 'concluida' where id = any($1)", [[filha, neta]]);
    expect(await erro(delegar(e, t, { verba_centavos: 11 }))).toBe(DEMAIS);
    expect(await erro(delegar(e, t, { verba_centavos: 10 }))).toBe("passou");
  });

  it("o gasto da execução ainda aberta conta, ao delegar e ao sinalizar", async () => {
    const e = await abrirEmpresa();
    await criar(e, { verba_centavos: 100 });
    const t = await reivindicarSempre();
    expect(await sinalizar(t, 90)).toBe("continue");
    expect(await erro(delegar(e, t, { verba_centavos: 11 }))).toBe(DEMAIS);
    await delegar(e, t, { verba_centavos: 9 });
    expect(await sinalizar(t, 90)).toBe("continue");
    expect(await sinalizar(t, 91)).toBe("pare");
  });

  it.each(["retomar", "pedido_de_ajuste"])("%s numa filha encerrada confere a verba de novo", async (como) => {
    const e = await abrirEmpresa();
    await criar(e, { verba_centavos: 100 });
    const t = await reivindicarSempre();
    const a = await delegar(e, t, { verba_centavos: 100 });
    await encerrar(t);
    await encerrar(await reivindicarSempre(), "sem_login");
    // A mãe acordou: a verba da filha que falhou voltou para ela.
    const volta = await reivindicarSempre();
    const b = await delegar(e, volta, { verba_centavos: 100 });
    const reabrir = () => (como === "retomar" ? mudar(e, a, "retomar") : comentar(e, a, "pedido_de_ajuste"));
    expect(await erro(reabrir())).toBe(DEMAIS);
    expect(await tarefa(a)).toBe("falhou/sem_login");
    await mudar(e, b, "cancelar");
    expect(await erro(reabrir())).toBe("passou");
    expect(await tarefa(a)).toBe("na_fila");
  });

  it("chamada ao modelo que termina depois da execução ainda entra na conta, uma vez", async () => {
    const e = await abrirEmpresa();
    const id = await criar(e);
    const t = await reivindicarSempre();
    await sinalizar(t, 3);
    await encerrar(t, "sem_login");
    const somar = (posse: string) =>
      valor("select public.fn_trabalhadores_somar_uso($1, $2, $3)", [t.execucao_id, posse, JSON.stringify({ saida: 5, custo_microdolares: 20_000 })]);
    expect([await somar(randomUUID()), await somar(t.posse_id)]).toEqual(["pare", "pare"]);
    // O acumulado repetido não soma outra vez.
    expect([await sinalizar(t, 5), await encerrar(t, null, { custo_microdolares: 50_000 })]).toEqual(["pare", "falhou"]);
    expect(await linhas(
      `select t.gasto_microdolares::int as gasto, e.custo_microdolares::int as custo, e.saida::int, t.situacao from public.trabalhadores_tarefas t
         join public.trabalhadores_execucoes e on e.tarefa_id = t.id where t.id = $1`, [id])).toEqual([{ gasto: 50_000, custo: 50_000, saida: 5, situacao: "falhou" }]);
  });
});

describe("Trabalhadores: mãe, filhas e dependências", () => {
  it("quem seguiu sem a dependência que falhou não volta a esperar por ela", async () => {
    const e = await abrirEmpresa();
    const x = await criar(e);
    const d = await criar(e, { depende_de: [x] });
    await encerrar(await reivindicarSempre(), "sem_login");
    expect(await mudar(e, d, "retomar")).toBe("na_fila");
    const t = await reivindicarSempre();
    const filha = await delegar(e, t);
    await encerrar(t);
    expect(await tarefa(d)).toBe("bloqueada");
    const daFilha = await reivindicarSempre();
    expect(daFilha.tarefa_id).toBe(filha);
    await entregarEEncerrar(daFilha);
    expect(await tarefa(d)).toBe("na_fila");
  });

  it("uma dependência que falhou enquanto a tarefa estava pausada continua dita, e a pessoa segue sem ela", async () => {
    const e = await abrirEmpresa();
    const [x, y] = [await criar(e), await criar(e, { prioridade: "baixa" })];
    const d = await criar(e, { depende_de: [x, y] });
    await mudar(e, d, "pausar");
    await encerrar(await reivindicarSempre(), "sem_login");
    expect(await mudar(e, d, "retomar")).toBe("bloqueada");
    expect(await tarefa(d)).toBe("bloqueada/dependencia_falhou");
    await entregarEEncerrar(await reivindicarSempre());
    expect(await mudar(e, d, "retomar")).toBe("na_fila");
  });

  it("o relógio acorda a bloqueada que não espera mais ninguém, e só ela", async () => {
    const e = await abrirEmpresa();
    const mae = await criar(e);
    const t = await reivindicarSempre();
    const filha = await delegar(e, t);
    await encerrar(t);
    const espera = await criar(e, { depende_de: [filha] });
    expect(await varrer()).toBe(0);
    // Como ficaria se o aviso da filha se perdesse.
    await pool.query("update public.trabalhadores_execucoes set situacao = 'concluida', terminada_em = now() where tarefa_id = $1", [filha]);
    await pool.query("update public.trabalhadores_tarefas set situacao = 'falhou', encerrada_em = now() where id = $1", [filha]);
    expect(await varrer()).toBe(1);
    expect([await tarefa(mae), await tarefa(espera)]).toEqual(["na_fila", "bloqueada"]);
  });

  it("a mãe com proposta e filhas lê o resultado delas antes de concluir", async () => {
    const e = await abrirEmpresa();
    const mae = await criar(e);
    const t = await reivindicarSempre();
    await delegar(e, t);
    const proposta = await propor(t);
    await encerrar(t);
    expect(await tarefa(mae)).toBe("em_revisao");
    await entregarEEncerrar(await reivindicarSempre());
    expect(await tarefa(mae)).toBe("em_revisao");
    await valor("select public.fn_trabalhadores_decidir($1, $2, 'impressao-1', 'rejeitar', $3)", [e.org, proposta, e.autor]);
    expect(await tarefa(mae)).toBe("na_fila");
    const volta = await reivindicarSempre();
    expect(volta).toMatchObject({ tarefa_id: mae, continua_de: t.execucao_id });
    await entregarEEncerrar(volta);
    expect(await tarefa(mae)).toBe("concluida");
  });

  it.each([
    ["esperou_demais", (_e: Empresa, mae: string) =>
      pool.query("update public.trabalhadores_execucoes set created_at = now() - interval '8 days' where tarefa_id = $1 and situacao = 'na_fila'", [mae])],
    ["autor_sem_acesso", async (e: Empresa, mae: string) =>
      pool.query("update public.trabalhadores_execucoes set autor = $2 where tarefa_id = $1 and situacao = 'na_fila'", [mae, await membro(e.org, "agent")])],
  ])("a mãe cancelada pelo relógio (%s) leva as filhas, as propostas e as medições", async (motivo, preparar) => {
    const e = await abrirEmpresa();
    const mae = await criar(e);
    const t = await reivindicarSempre();
    const filha = await delegar(e, t);
    const neta = await criar(e, { tarefa_mae_id: filha });
    const proposta = await propor(t);
    await encerrar(t);
    await comentar(e, mae, "pedido_de_ajuste");
    await preparar(e, mae);
    await varrer();
    expect([await tarefa(mae), await tarefa(filha), await tarefa(neta)]).toEqual([
      `cancelada/${motivo}`, "cancelada/tarefa_mae_cancelada", "cancelada/tarefa_mae_cancelada"]);
    expect(await campo("propostas", "situacao", proposta)).toBe("vencida");
    expect(await reivindicar()).toBeNull();
  });
});

describe("Trabalhadores: o pedido da pessoa não se perde", () => {
  it("ajuste pedido durante a última tentativa abre mais uma, e só uma", async () => {
    const e = await abrirEmpresa();
    const id = await criar(e);
    await encerrar(await reivindicarSempre(), "fornecedor_fora");
    const segunda = await reivindicarSempre();
    await comentar(e, id, "pedido_de_ajuste");
    expect(await encerrar(segunda, "fornecedor_fora")).toBe("falhou");
    expect(await tarefa(id)).toBe("na_fila");
    await encerrar(await reivindicarSempre(), "fornecedor_fora");
    expect(await tarefa(id)).toBe("falhou/fornecedor_fora");
  });

  it("retomar o que já foi entregue não refaz o trabalho; com um pedido novo, refaz", async () => {
    const e = await abrirEmpresa();
    const pausarEntregando = async () => {
      const id = await criar(e);
      const t = await reivindicarSempre();
      await mudar(e, id, "pausar");
      expect(await entregarEEncerrar(t)).toBe("concluida");
      return id;
    };
    const pronta = await pausarEntregando();
    expect(await mudar(e, pronta, "retomar")).toBe("concluida");
    expect(await execucoes(pronta)).toEqual(["concluida"]);
    expect((await eventos(pronta)).slice(-2).sort()).toEqual(["tarefa_encerrada", "tarefa_retomada"]);
    const comPedido = await pausarEntregando();
    await comentar(e, comPedido, "pedido_de_ajuste");
    expect(await mudar(e, comPedido, "retomar")).toBe("na_fila");
  });
});

describe("Trabalhadores: os alvos de um disparo", () => {
  const negocio = (alvo_id: string) => ({ tipo: "negocio", alvo_id });
  const disparar = (e: Empresa, rotina: string, chave: string, alvos: string[]) =>
    valor<{ situacao: string; motivo: string | null; tarefa_id: string | null }>("select public.fn_trabalhadores_disparar($1, $2, $3, $4, 1)", [
      e.org, rotina, chave, JSON.stringify(alvos.map(negocio))]);
  const rotinaDe = (e: Empresa, colunas = {}) =>
    gravar("rotinas", {
      organization_id: e.org, trabalhador_id: e.trabalhador, pedido: "Leia", criada_por: e.autor, gatilho: "evento", evento: "negocio_parado", ...colunas,
    });
  const alvosDe = async (id: string) =>
    (await linhas<{ a: string }>("select alvo_id as a from public.trabalhadores_vinculos where tarefa_id = $1 order by 1", [id])).map((l) => l.a);

  it("o que sumiu no caminho é descartado sem parar a rotina", async () => {
    const e = await abrirEmpresa();
    const id = await rotinaDe(e);
    expect(await disparar(e, id, "a", [randomUUID()])).toEqual({ situacao: "pulou", motivo: "alvo_fora", tarefa_id: null });
    const [vivo, alheio] = [(await pessoa(e.org)).negocio, (await pessoa((await abrirEmpresa()).org)).negocio];
    const feito = await disparar(e, id, "b", [randomUUID(), alheio, vivo]);
    expect(feito).toMatchObject({ situacao: "criou", motivo: null });
    expect(await alvosDe(feito.tarefa_id!)).toEqual([vivo]);
    expect(await campo("rotinas", "situacao", id)).toBe("ativa");
    // Funil da própria rotina que não vale: aí ela para e diz por quê.
    const deFora = await valor<string>("select pipeline_id from public.crm_leads where id = $1", [alheio]);
    for (const [pipeline_id, motivo] of [[randomUUID(), "limite_apagado"], [deFora, "referencia_de_outra_empresa"]]) {
      const quebrada = await rotinaDe(e, { parametros: JSON.stringify({ pipeline_id }) });
      await disparar(e, quebrada, "a", [vivo]);
      expect(await campo("rotinas", "motivo_pausa", quebrada)).toBe(motivo);
    }
  });

  it("alvo que não coube fica para a próxima vez, com a mesma chave", async () => {
    const e = await abrirEmpresa();
    const id = await rotinaDe(e, { max_alvos: 1 });
    const [a, b] = [(await pessoa(e.org)).negocio, (await pessoa(e.org)).negocio];
    const primeira = (await disparar(e, id, "a", [a])).tarefa_id!;
    // O que já está ligado não ocupa outro lugar.
    expect(await disparar(e, id, "a2", [a])).toEqual({ situacao: "juntou", motivo: null, tarefa_id: primeira });
    expect(await disparar(e, id, "b", [b])).toEqual({ situacao: "pulou", motivo: "limite_de_alvos", tarefa_id: null });
    await entregarEEncerrar(await reivindicarSempre());
    const segunda = await disparar(e, id, "b", [b]);
    expect(segunda.situacao).toBe("criou");
    expect(await alvosDe(segunda.tarefa_id!)).toEqual([b]);
  });
});

describe("Trabalhadores: por que ainda está na fila", () => {
  const ontem = (org: string) =>
    pool.query("update public.trabalhadores_execucoes set iniciada_em = iniciada_em - interval '2 days' where organization_id = $1 and iniciada_em is not null", [org]);

  it("o limite do dia aparece enquanto segura, e some quando ela roda", async () => {
    const e = await abrirEmpresa("America/Sao_Paulo", { limite_por_dia: 1 });
    const folgado = await contratar(e.org, { limite_por_dia: 24 });
    await criar(e);
    await entregarEEncerrar(await reivindicarSempre());
    const presa = await criar(e);
    const livre = await criar(e, { trabalhador_id: folgado });
    expect((await reivindicarSempre()).tarefa_id).toBe(livre);
    expect(await tarefa(presa)).toBe("na_fila/limite_do_dia");
    expect(await mudar(e, presa, "pausar")).toBe("pausada");
    expect(await tarefa(presa)).toBe("pausada");
    expect(await mudar(e, presa, "retomar")).toBe("na_fila");
    await pool.query("update public.trabalhadores_execucoes set situacao = 'concluida', terminada_em = now() where situacao = 'rodando'");
    expect(await reivindicar()).toBeNull();
    expect(await tarefa(presa)).toBe("na_fila/limite_do_dia");
    const depois = await criar(e, { prioridade: "baixa" });
    await ontem(e.org);
    expect((await reivindicarSempre()).tarefa_id).toBe(presa);
    expect([await tarefa(presa), await tarefa(depois)]).toEqual(["em_execucao", "na_fila"]);
  });

  it("os tetos da empresa valem para a soma dos trabalhadores", async () => {
    const e = await abrirEmpresa();
    const configurar = (bloco: object) =>
      pool.query("update public.organizations set settings = $2 where id = $1", [e.org, JSON.stringify({ trabalhadores: { ativa: true, ...bloco } })]);
    await criar(e);
    const t = await reivindicarSempre();
    await entregar(t);
    await encerrar(t, null, { custo_microdolares: 1_000_000 });
    const id = await criar(e, { trabalhador_id: await contratar(e.org) });
    await configurar({ execucoes_por_dia: 1 });
    expect([await reivindicar(), await tarefa(id)]).toEqual([null, "na_fila/limite_do_dia"]);
    await configurar({ custo_por_mes_centavos: 100 });
    expect([await reivindicar(), await tarefa(id)]).toEqual([null, "na_fila/limite_do_mes"]);
    // Valor que a tela recusaria vale o padrão.
    await configurar({ execucoes_por_dia: "muitas", custo_por_mes_centavos: -5 });
    expect((await reivindicarSempre()).tarefa_id).toBe(id);
  });

  it("atendimento em primeiro lugar: marca quem espera, e a próxima rodada normal desfaz", async () => {
    const e = await abrirEmpresa();
    const [um, dois] = [await criar(e), await criar(e)];
    const segurar = (programa = "simulado") => valor("select public.fn_trabalhadores_atendimento_primeiro($1, 'simulada')", [programa]);
    expect([await segurar("codex"), await segurar(), await segurar()]).toEqual([0, 2, 0]);
    expect([await tarefa(um), await tarefa(dois)]).toEqual(["na_fila/atendimento_primeiro", "na_fila/atendimento_primeiro"]);
    expect((await reivindicarSempre()).tarefa_id).toBe(um);
    expect([await tarefa(um), await tarefa(dois)]).toEqual(["em_execucao", "na_fila"]);
  });
});

describe("Trabalhadores: a pessoa sai no instante em que a filha termina", () => {
  it("os dois terminam, em qualquer ordem", async () => {
    const e = await abrirEmpresa();
    for (let n = 0; n < 25; n += 1) {
      await pool.query("delete from public.trabalhadores_tarefas where organization_id = $1", [e.org]);
      const p = await pessoa(e.org);
      await criar(e, { vinculos: [{ tipo: "contato", alvo_id: p.contato }] });
      const t = await reivindicarSempre();
      await delegar(e, t);
      await encerrar(t);
      const filha = await reivindicarSempre();
      await entregar(filha);
      const juntos = [erro(anonimizar(e, p.contato)), erro(encerrar(filha)), erro(sinal(filha, { custo_microdolares: 1 })), erro(varrer())];
      expect(await Promise.all(juntos)).toEqual(["passou", "passou", "passou", "passou"]);
      expect(await valor("select count(*)::int from public.trabalhadores_tarefas where organization_id = $1 and pedido <> '[redigido]'", [e.org])).toBe(0);
    }
  });

  it("a fila é a primeira trava, depois da ficha: com a fila ocupada, a redação não segura tarefa nenhuma", async () => {
    const e = await abrirEmpresa();
    const p = await pessoa(e.org);
    const id = await criar(e, { vinculos: [{ tipo: "contato", alvo_id: p.contato }] });
    const cliente = await pool.connect();
    try {
      await cliente.query("begin");
      await cliente.query("select pg_advisory_xact_lock(hashtext('trabalhadores_fila'))");
      const saida = erro(anonimizar(e, p.contato));
      await pool.query("select pg_sleep(0.4)");
      await cliente.query("select 1 from public.trabalhadores_tarefas where id = $1 for update nowait", [id]);
      await cliente.query("commit");
      expect(await saida).toBe("passou");
    } finally {
      cliente.release();
    }
    expect(await campo("tarefas", "pedido", id)).toBe("[redigido]");
  });
});
