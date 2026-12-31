import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  abrirEmpresa, comentar, criar, encerrar, erro, instalar, linhas, membro, mudar, pessoa, pool, propor, reivindicarSempre, tarefa,
  valor, varrer, type Empresa, type Trabalho,
} from "./trabalhadores-apoio";

/** MÓDULO `trabalhadores`: nada muda no CRM sem decisão registrada, e cada item é aplicado uma vez só. */
let e: Empresa;
let t: Trabalho;
beforeAll(async () => {
  await instalar();
});
beforeEach(async () => {
  await pool.query("delete from public.trabalhadores_equipe");
  e = await abrirEmpresa();
  await criar(e);
  t = await reivindicarSempre();
});
afterAll(() => pool.end());

const decidir = (
  proposta: string,
  decisao: string,
  { impressao = "impressao-1", autor = e.autor, excluidos = [] as string[], comentario = null as string | null, mandato = false } = {},
): Promise<string> =>
  valor("select public.fn_trabalhadores_decidir($1, $2, $3, $4, $5, $6, $7, $8)", [
    e.org, proposta, impressao, decisao, autor, excluidos, comentario, mandato,
  ]);
const pegar = (proposta: string): Promise<{ id: string; ordem: number; chave: string; situacao: string } | null> =>
  valor("select public.fn_trabalhadores_pegar_item($1, $2)", [e.org, proposta]);
const fechar = (item: string, situacao: string, motivo: string | null = null, recibo: object | null = null): Promise<string> =>
  valor("select public.fn_trabalhadores_fechar_item($1, $2, $3, $4, $5)", [e.org, item, situacao, motivo, recibo && JSON.stringify(recibo)]);
const proposta = (id: string): Promise<string> => valor("select situacao from public.trabalhadores_propostas where id = $1", [id]);
const itens = async (id: string): Promise<string[]> =>
  (await linhas<{ s: string }>("select concat_ws('/', situacao, motivo) as s from public.trabalhadores_itens where proposta_id = $1 order by ordem", [id])).map((l) => l.s);
const idsDosItens = async (id: string): Promise<string[]> =>
  (await linhas<{ id: string }>("select id from public.trabalhadores_itens where proposta_id = $1 order by ordem", [id])).map((l) => l.id);

describe("Trabalhadores: decidir", () => {
  it("vale só para o que a pessoa viu: impressão diferente é recusada e nada fica gravado", async () => {
    const p = await propor(t);
    expect(await erro(decidir(p, "aprovar", { impressao: "impressao-2" }))).toBe("trabalhadores_proposta_mudou");
    expect(await proposta(p)).toBe("em_revisao");
    expect(await valor("select count(*)::int from public.trabalhadores_decisoes where proposta_id = $1", [p])).toBe(0);
    expect(await decidir(p, "aprovar")).toBe("aprovada");
    expect(await erro(decidir(p, "aprovar"))).toBe("trabalhadores_proposta_ja_decidida");
    expect(await linhas("select decisao, impressao, papel, por_mandato, autor from public.trabalhadores_decisoes where proposta_id = $1", [p]))
      .toEqual([{ decisao: "aprovar", impressao: "impressao-1", papel: "manager", por_mandato: false, autor: e.autor }]);
  });

  it("recusa quem não pode, a vencida, a de outra empresa e a de tarefa cancelada", async () => {
    const p = await propor(t);
    expect(await erro(decidir(p, "aprovar", { autor: await membro(e.org, "agent") }))).toBe("trabalhadores_autor_sem_acesso");
    expect(await erro(decidir(randomUUID(), "aprovar"))).toBe("trabalhadores_proposta_inexistente");
    expect(await erro(decidir(p, "talvez"))).toBe("trabalhadores_decisao_invalida");
    expect(await erro(decidir(p, "aprovar", { excluidos: [randomUUID()] }))).toBe("trabalhadores_item_inexistente");
    expect(await erro(decidir(p, "aprovar", { excluidos: await idsDosItens(p) }))).toBe("trabalhadores_nada_a_aplicar");
    expect(await erro(decidir(p, "pedir_ajuste"))).toBe("trabalhadores_texto_vazio");
    await pool.query("update public.trabalhadores_propostas set valida_ate = now() - interval '1 second' where id = $1", [p]);
    expect(await erro(decidir(p, "aprovar"))).toBe("trabalhadores_proposta_vencida");
    const outra = await propor(t);
    const vizinha = await abrirEmpresa();
    const de = { ...e };
    e = vizinha;
    expect(await erro(decidir(outra, "aprovar"))).toBe("trabalhadores_proposta_inexistente");
    e = de;
    await mudar(e, t.tarefa_id, "cancelar");
    expect(await erro(decidir(outra, "aprovar"))).toBe("trabalhadores_proposta_ja_decidida");
  });

  it("efeito que o sistema não sabe explicar impede aprovar", async () => {
    const p = await propor(t, 2, { efeitos: '[{"classe": "desconhecido"}]' });
    expect(await erro(decidir(p, "aprovar"))).toBe("trabalhadores_efeito_desconhecido");
    const q = await propor(t, 2);
    const [primeiro] = await idsDosItens(q);
    await pool.query(`update public.trabalhadores_itens set efeitos = '["desconhecido"]' where id = $1`, [primeiro]);
    expect(await erro(decidir(q, "aprovar"))).toBe("trabalhadores_efeito_desconhecido");
    expect(await decidir(q, "aprovar", { excluidos: [primeiro!] })).toBe("aprovada");
  });

  it("pedir ajuste acorda o trabalhador com o texto; rejeitar conclui a tarefa", async () => {
    const p = await propor(t);
    await encerrar(t);
    expect(await tarefa(t.tarefa_id)).toBe("em_revisao");
    expect(await decidir(p, "pedir_ajuste", { comentario: "Mude o texto fictício" })).toBe("ajuste_pedido");
    expect(await tarefa(t.tarefa_id)).toBe("na_fila");
    const volta = await reivindicarSempre();
    const nova = await propor(volta, 1, { substitui_id: p });
    expect(await proposta(p)).toBe("substituida");
    await encerrar(volta);
    expect(await decidir(nova, "rejeitar")).toBe("rejeitada");
    expect(await tarefa(t.tarefa_id)).toBe("concluida");
  });

  it("a decisão não se altera nem se apaga, nem pelo servidor", async () => {
    const p = await propor(t);
    await decidir(p, "aprovar", { comentario: "Comentário fictício" });
    const mexer = (comando: string) => erro(pool.query(`${comando} where proposta_id = '${p}'`));
    expect(await mexer("update public.trabalhadores_decisoes set decisao = 'rejeitar'")).toBe("trabalhadores_decisao_nao_muda");
    expect(await mexer("update public.trabalhadores_decisoes set comentario = 'outro'")).toBe("trabalhadores_decisao_nao_muda");
    expect(await mexer("update public.trabalhadores_decisoes set comentario = '[redigido]'")).toBe("passou");
    const cliente = await pool.connect();
    try {
      await cliente.query("begin; set local role service_role");
      expect(await erro(cliente.query(`delete from public.trabalhadores_decisoes where proposta_id = '${p}'`))).toContain("permission denied");
    } finally {
      await cliente.query("rollback");
      cliente.release();
    }
    // O autor pode sair do cadastro sem levar a decisão junto.
    await pool.query("delete from auth.users where id = $1", [e.autor]);
    expect(await linhas("select autor from public.trabalhadores_decisoes where proposta_id = $1", [p])).toEqual([{ autor: null }]);
  });
});

describe("Trabalhadores: aplicar item por item", () => {
  it("cada item sai uma vez, na ordem, sem o excluído; a soma fecha a proposta e a tarefa", async () => {
    const p = await propor(t, 3);
    await encerrar(t);
    expect(await erro(pegar(p))).toBe("trabalhadores_proposta_nao_aprovada");
    await decidir(p, "aprovar", { excluidos: [(await idsDosItens(p))[1]!] });
    const um = (await pegar(p))!;
    const tres = (await pegar(p))!;
    expect([um.ordem, tres.ordem, await pegar(p)]).toEqual([1, 3, null]);
    expect(await proposta(p)).toBe("aplicando");
    expect(await fechar(um.id, "aplicado", null, { alvo_tipo: "outro" })).toBe("aplicado");
    expect(await erro(fechar(um.id, "recusado"))).toBe("trabalhadores_item_em_outra_situacao");
    expect(await tarefa(t.tarefa_id)).toBe("em_revisao");
    await fechar(tres.id, "aplicado");
    // Só conclui depois de o aplicativo dizer que as medições foram agendadas.
    expect([await proposta(p), await tarefa(t.tarefa_id)]).toEqual(["aplicada", "acompanhando"]);
    expect(await valor("select public.fn_trabalhadores_medicoes_agendadas($1, $2)", [t.organization_id, p])).toBe("concluida");
    expect(await itens(p)).toEqual(["aplicado", "excluido", "aplicado"]);
    // Reverter passa pela mesma porta.
    for (const item of [um, tres]) {
      await fechar(item.id, "revertendo");
      expect(await erro(fechar(item.id, "revertendo"))).toBe("trabalhadores_item_em_outra_situacao");
      await fechar(item.id, "revertido");
    }
    expect(await proposta(p)).toBe("revertida");
  });

  it("item preso vira incerto, não volta a pendente e só sai quando alguém confere", async () => {
    const p = await propor(t, 2);
    await decidir(p, "aprovar");
    const item = (await pegar(p))!;
    await varrer();
    expect(await itens(p)).toEqual(["aplicando", "pendente"]);
    await pool.query("update public.trabalhadores_itens set aplicando_desde = now() - interval '5 minutes 1 second' where id = $1", [item.id]);
    expect(await varrer()).toBe(1);
    expect(await itens(p)).toEqual(["incerto/sem_confirmacao", "pendente"]);
    const outro = (await pegar(p))!;
    expect(outro.ordem).toBe(2);
    await fechar(outro.id, "aplicado");
    expect([await pegar(p).catch((x: Error) => x.message), await proposta(p)]).toEqual(["trabalhadores_proposta_nao_aprovada", "aplicada_em_parte"]);
    expect(await erro(fechar(item.id, "pendente"))).toBe("trabalhadores_item_em_outra_situacao");
    // A chave é a mesma do começo ao fim: é ela que reconhece o efeito.
    expect(await valor("select chave from public.trabalhadores_itens where id = $1", [item.id])).toBe(item.chave);
    await fechar(item.id, "aplicado", null, { achado: true });
    expect(await proposta(p)).toBe("aplicada");
  });

  it("na montagem, um item espera o anterior", async () => {
    const p = await propor(t, 2, { operacao: "operacao.montar" });
    await decidir(p, "aprovar");
    const um = (await pegar(p))!;
    expect(await pegar(p)).toBeNull();
    await fechar(um.id, "aplicado");
    expect((await pegar(p))!.ordem).toBe(2);
  });

  it("proposta que passou do prazo vence, e o que faltava é pulado", async () => {
    const [aberta, aprovada, pelaMetade] = [await propor(t, 1), await propor(t, 2), await propor(t, 2)];
    await decidir(aprovada, "aprovar");
    await decidir(pelaMetade, "aprovar");
    await fechar((await pegar(pelaMetade))!.id, "aplicado");
    await encerrar(t);
    await pool.query("update public.trabalhadores_propostas set valida_ate = now() - interval '1 second' where tarefa_id = $1", [t.tarefa_id]);
    expect(await erro(pegar(aprovada))).toBe("trabalhadores_proposta_vencida");
    await varrer();
    expect([await proposta(aberta), await proposta(aprovada), await proposta(pelaMetade)]).toEqual(["vencida", "vencida", "aplicada_em_parte"]);
    expect(await itens(aprovada)).toEqual(["pulado/proposta_vencida", "pulado/proposta_vencida"]);
    await valor("select public.fn_trabalhadores_medicoes_agendadas($1, $2)", [t.organization_id, pelaMetade]);
    expect(await tarefa(t.tarefa_id)).toBe("concluida");
  });

  it("tarefa cancelada no meio: nenhum item novo sai", async () => {
    const p = await propor(t, 2);
    await decidir(p, "aprovar");
    const um = (await pegar(p))!;
    await mudar(e, t.tarefa_id, "cancelar");
    expect(await erro(pegar(p))).toBe("trabalhadores_tarefa_encerrada");
    await fechar(um.id, "aplicado");
    expect([await itens(p), await proposta(p)]).toEqual([["aplicado", "pulado/tarefa_cancelada"], "aplicada_em_parte"]);
  });

  it("com avaliação agendada a tarefa acompanha, e conclui quando o resultado chega", async () => {
    const p = await propor(t);
    await pool.query(
      `insert into public.trabalhadores_avaliacoes (organization_id, tarefa_id, proposta_id, indicador, janela_inicio, medir_em)
       values ($1, $2, $3, 'atendimentos', now(), now() + interval '7 days')`, [e.org, t.tarefa_id, p]);
    await encerrar(t);
    await decidir(p, "rejeitar");
    expect(await tarefa(t.tarefa_id)).toBe("acompanhando");
    await varrer();
    expect(await tarefa(t.tarefa_id)).toBe("acompanhando");
    await pool.query("update public.trabalhadores_avaliacoes set situacao = 'medida' where proposta_id = $1", [p]);
    await varrer();
    expect(await tarefa(t.tarefa_id)).toBe("concluida");
  });
});

describe("Trabalhadores: o mandato que a pessoa deu", () => {
  const mandato = { operacoes: ["negocios.tarefa"], max_itens: 3, valido_ate: "2099-01-01T00:00:00Z" };
  const FORA = "trabalhadores_fora_do_mandato";
  const comMandato = async (dados: object = {}) => {
    await encerrar(t, "sem_login");
    await criar(e, { mandato: { ...mandato, ...dados } });
    t = await reivindicarSempre();
  };
  const aprovar = (p: string, autor = e.autor) => decidir(p, "aprovar", { mandato: true, autor });

  it("aprova o que cabe inteiro nele, e só isso", async () => {
    await comMandato();
    expect(await erro(aprovar(await propor(t, 1, { operacao: "negocios.mover" })))).toBe(FORA);
    expect(await erro(aprovar(await propor(t, 4)))).toBe(FORA);
    expect(await erro(aprovar(await propor(t, 1), await membro(e.org, "admin")))).toBe(FORA);
    expect(await erro(decidir(await propor(t, 1), "rejeitar", { mandato: true }))).toBe(FORA);
    expect(await aprovar(await propor(t, 2))).toBe("aprovada");
    // O limite é da tarefa inteira, não de cada proposta.
    expect(await erro(aprovar(await propor(t, 2)))).toBe(FORA);
    expect(await aprovar(await propor(t, 1))).toBe("aprovada");
  });

  it("dividir em filhas não multiplica o limite", async () => {
    await comMandato();
    await aprovar(await propor(t, 2));
    await criar(e, { tarefa_mae_id: t.tarefa_id, execucao_mae_id: t.execucao_id });
    await encerrar(t);
    t = await reivindicarSempre();
    expect(await erro(aprovar(await propor(t, 2)))).toBe(FORA);
    expect(await aprovar(await propor(t, 1))).toBe("aprovada");
  });

  it("vencido, sem mandato, ou com autonomia menor, precisa da pessoa", async () => {
    expect(await erro(aprovar(await propor(t, 1)))).toBe(FORA);
    await comMandato({ valido_ate: "2020-01-01T00:00:00Z" });
    expect(await erro(aprovar(await propor(t, 1)))).toBe(FORA);
    await comMandato();
    await pool.query("update public.trabalhadores_equipe set autonomia = 3 where id = $1", [e.trabalhador]);
    expect(await erro(aprovar(await propor(t, 1)))).toBe(FORA);
  });

  it("limitado a um funil, recusa negócio de outro", async () => {
    const [dentro, fora] = [await pessoa(e.org), await pessoa(e.org)];
    const pipeline_id = await valor("select pipeline_id from public.crm_leads where id = $1", [dentro.negocio]);
    await comMandato({ pipeline_id });
    const com = (...negocios: string[]) => propor(t, negocios.length, {}, negocios.map((id) => ({ tipo: "negocio", id })));
    expect(await erro(aprovar(await com(dentro.negocio, fora.negocio)))).toBe(FORA);
    expect(await aprovar(await com(dentro.negocio))).toBe("aprovada");
  });

  it("comentário de ajuste em tarefa cancelada é recusado", async () => {
    await mudar(e, t.tarefa_id, "cancelar");
    expect(await erro(comentar(e, t.tarefa_id, "pedido_de_ajuste"))).toBe("trabalhadores_tarefa_encerrada");
  });
});
