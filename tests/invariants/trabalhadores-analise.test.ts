import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { agirNoAchado } from "@/lib/trabalhadores/analise/acoes";
import { type CtxDaExecucao, RecusaDaAnalise } from "@/lib/trabalhadores/analise/banco";
import { lerAnalise, listarConversas } from "@/lib/trabalhadores/analise/consulta";
import { type AnaliseEnviada, entregarAnalise } from "@/lib/trabalhadores/analise/entrega";
import { calcularCobertura, conversasProximas, lerConversa } from "@/lib/trabalhadores/analise/leitura";
import { aindaSemLer, guardarSobra, type Sobra } from "@/lib/trabalhadores/analise/lidas";
import { veioDepoisDe } from "@/lib/trabalhadores/analise/mensagens";
import { ehNova } from "@/lib/trabalhadores/analise/retorno-da-equipe";
import { medir } from "@/lib/trabalhadores/metricas/medir";
import { analisar, CONJUNTOS, db, encher, executar, falar, gravar, naSelecao, publicarVersao, responder, semGatilhos } from "@/tests/support/analise-apoio";
import { supabaseSobrePg } from "@/tests/support/analise-pg";
import { bancoDasOperacoes } from "@/tests/support/operacoes-pg";

import {
  abrirEmpresa, contratar, type Empresa, encerrar, entregar, erro, instalar, ligarConta, linhas, membro, mudar, pessoa, pool, tarefa, type Trabalho, valor,
} from "./trabalhadores-apoio";

vi.mock("@/lib/audit", async (original) => ({ ...(await original<object>()), audit: vi.fn() }));
process.env.SUPABASE_DB_URL = `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT}/postgres`;

/** A análise de conversas do módulo Trabalhadores contra o banco de verdade. */
const AGORA = "2026-03-20T15:00:00.000Z";
const PERIODO = { periodo_inicio: "2026-03-10T03:00:00Z", periodo_fim: "2026-03-20T03:00:00Z" };
const DENTRO = "2026-03-12T12:00:00Z";
const completa = { ...PERIODO, modo_de_leitura: "completa" };

const recusa = (promessa: Promise<unknown>): Promise<string> =>
  promessa.then(() => "passou", (e: unknown) => (e instanceof RecusaDaAnalise ? `${e.codigo}: ${e.mensagem}` : Promise.reject(e)));
async function lerTudo(ctx: CtxDaExecucao, conversation_id: string): Promise<string[]> {
  const ids: string[] = [];
  for (;;) {
    const p = await lerConversa(ctx, { conversation_id });
    ids.push(...p.mensagens.map((m) => m.id));
    if (p.terminou) return ids;
  }
}
/** A fila grava quando a execução começou; aqui, no relógio do cenário. */
const comecar = async (ctx: CtxDaExecucao) => {
  await semGatilhos("update public.trabalhadores_execucoes set iniciada_em = $2 where id = $1", [ctx.execucaoId, ctx.agora!().toISOString()]);
  return ctx;
};
const analise = (achados: AnaliseEnviada["achados"] = [], mais: Partial<AnaliseEnviada> = {}): AnaliseEnviada => ({
  titulo: "Análise fictícia", resumo: "Resumo fictício.", metricas: [], achados, ...mais,
});
const achado = (provas: { conversation_id: string; message_id: string }[], mais: Partial<AnaliseEnviada["achados"][number]> = {}) => ({
  categoria: "oportunidade" as const, titulo: "Clientes querem entrega", explicacao: "Pediram entrega em casa.", provas, ...mais,
});

beforeAll(async () => {
  await instalar();
});
afterAll(async () => {
  await pool.end();
});

describe("leitura completa em lotes", () => {
  it("214 conversas, com queda no meio, saem todas e nenhuma mensagem é entregue duas vezes", async () => {
    const e = await abrirEmpresa();
    await encher(e, 214, DENTRO, 3);
    let ctx = await analisar(e, AGORA, completa);
    const entregues: string[] = [];
    let lotes = 0;
    for (;;) {
      const lote = await conversasProximas(ctx, { limite: 20 });
      if (lote.conversas.length === 0) break;
      lotes += 1;
      for (const [i, c] of lote.conversas.entries()) {
        // Cai no meio do quarto lote: outra execução continua da mesma tarefa.
        if (lotes === 4 && i === 7) {
          ctx = await executar(e, ctx.tarefaId, "2026-03-20T16:00:00.000Z");
          break;
        }
        entregues.push(...(await lerTudo(ctx, c.conversation_id)));
      }
    }
    expect(entregues).toHaveLength(214 * 3);
    expect(new Set(entregues).size).toBe(214 * 3);
    expect(await calcularCobertura(db, e.org, ctx.tarefaId)).toEqual({
      no_periodo: 214, selecionadas: 214, inteiras: 214, parciais: 0, nao_lidas: 0, so_texto: true, anexos_nao_lidos: 0,
    });
    // A prova da primeira execução vale na segunda; a cobertura gravada é a do servidor.
    const primeira = (await naSelecao(ctx))[0]!.conversation_id;
    const message_id = await valor<string>("select id from public.messages where conversation_id = $1 limit 1", [primeira]);
    const r = await entregarAnalise(ctx, analise([achado([{ conversation_id: primeira, message_id }])]));
    expect(r.cobertura.inteiras).toBe(214);
  });

  /** O banco `db` com uma pausa logo antes de gravar a seleção. */
  const antesDeGravar = (antes: () => Promise<void>) =>
    ({
      from: db.from.bind(db),
      rpc: (nome: string, args: Record<string, unknown>, o?: { count?: "exact" }) =>
        nome === "fn_trabalhadores_gravar_selecao" ? antes().then(() => db.rpc(nome, args)) : db.rpc(nome, args, o),
    }) as unknown as typeof db;

  it("queda antes de gravar a seleção não deixa seleção pela metade", async () => {
    const e = await abrirEmpresa();
    await encher(e, 30, DENTRO);
    const ctx = await analisar(e, AGORA, completa);
    const cai = antesDeGravar(() => Promise.reject(new Error("caiu")));
    await expect(conversasProximas({ ...ctx, admin: cai }, { limite: 5 })).rejects.toThrow("caiu");
    expect(await naSelecao(ctx)).toEqual([]);
    await encher(e, 2, DENTRO);
    await conversasProximas(ctx, { limite: 5 });
    expect(await naSelecao(ctx)).toHaveLength(32);
  });

  it("duas primeiras chamadas ao mesmo tempo: a seleção é gravada uma vez, e a leitura da outra não se perde", async () => {
    const e = await abrirEmpresa();
    const [a, b] = [await pessoa(e.org), await pessoa(e.org)];
    for (const p of [a, b]) await falar(e, p, DENTRO);
    const ctx = await analisar(e, AGORA, completa);
    let soltar = () => {};
    const presa = new Promise<void>((r) => (soltar = r));
    let chegou = false;
    const lento = antesDeGravar(() => ((chegou = true), presa));
    const atrasada = lerConversa({ ...ctx, admin: lento }, { conversation_id: b.conversa });
    await expect.poll(() => chegou).toBe(true);
    await lerTudo(ctx, a.conversa);
    soltar();
    await atrasada;
    expect((await naSelecao(ctx)).map((l) => l.situacao)).toEqual(["inteira", "inteira"]);
    expect(await calcularCobertura(db, e.org, ctx.tarefaId)).toMatchObject({ inteiras: 2, nao_lidas: 0 });
  });

  it("quem saiu do cadastro entre a escolha e a gravação fica de fora, e os outros entram", async () => {
    const e = await abrirEmpresa();
    const [a, b] = [await pessoa(e.org), await pessoa(e.org)];
    for (const p of [a, b]) await falar(e, p, DENTRO);
    const ctx = await analisar(e, AGORA, completa);
    const sai = antesDeGravar(async () => void (await pool.query("update public.contacts set is_personal = true where id = $1", [b.contato])));
    await conversasProximas({ ...ctx, admin: sai }, { limite: 5 });
    expect((await naSelecao(ctx)).map((l) => l.conversation_id)).toEqual([a.conversa]);
  });

  it("conversa longa sai em páginas, na ordem, e duas leituras ao mesmo tempo não somam em dobro", async () => {
    const e = await abrirEmpresa();
    await encher(e, 1, DENTRO, 120);
    const ctx = await analisar(e, AGORA, completa);
    const [c] = (await conversasProximas(ctx, { limite: 5 })).conversas;
    const iguais = await Promise.all([1, 2, 3].map(() => lerConversa(ctx, { conversation_id: c!.conversation_id })));
    expect(iguais.map((p) => p.mensagens.length)).toEqual([50, 50, 50]);
    const ordem = [...iguais[0]!.mensagens.map((m) => m.id), ...(await lerTudo(ctx, c!.conversation_id))];
    expect(ordem).toEqual((await linhas<{ id: string }>("select id from public.messages where organization_id = $1 order by created_at, id", [e.org])).map((l) => l.id));
    expect(await naSelecao(ctx)).toMatchObject([{ situacao: "inteira", mensagens_lidas: 120 }]);
    const doComeco = await lerConversa(ctx, { conversation_id: c!.conversation_id, do_inicio: true });
    expect(doComeco.mensagens[0]!.id).toBe(ordem[0]);
    expect(await linhas("select primeira_id, ultima_id, inteira from public.trabalhadores_leituras where execucao_id = $1", [ctx.execucaoId]))
      .toEqual([{ primeira_id: ordem[0], ultima_id: ordem.at(-1), inteira: true }]);
  });

  it("leitura que ficou presa não puxa o ponto de volta quando a outra já andou", async () => {
    const e = await abrirEmpresa();
    await encher(e, 1, DENTRO, 120);
    const ctx = await analisar(e, AGORA, completa);
    const conversation_id = (await conversasProximas(ctx, { limite: 5 })).conversas[0]!.conversation_id;
    let soltar = () => {};
    const presa = new Promise<void>((r) => (soltar = r));
    let vezes = 0;
    // Primeira consulta à seleção: onde parou. Segunda: gravar que andou.
    const lento = supabaseSobrePg(pool, CONJUNTOS, (tabela) => (tabela === "trabalhadores_selecao" && (vezes += 1) === 2 ? presa : undefined));
    const atrasada = lerConversa({ ...ctx, admin: lento }, { conversation_id });
    await expect.poll(() => vezes).toBe(2);
    await lerTudo(ctx, conversation_id);
    soltar();
    await atrasada;
    expect(await naSelecao(ctx)).toMatchObject([{ situacao: "inteira", mensagens_lidas: 120 }]);
  });

  it("a mensagem que chega depois do corte não entra, e a do fim da janela entra", async () => {
    const e = await abrirEmpresa();
    const p = await pessoa(e.org);
    const noFim = await falar(e, p, "2026-03-20T02:59:59.999999Z");
    await falar(e, p, "2026-03-20T03:00:00Z");
    const ctx = await analisar(e, AGORA, completa);
    await conversasProximas(ctx, { limite: 5 });
    // Enviada no período, entrou no banco depois do corte congelado.
    await falar(e, p, "2026-03-15T12:00:00Z", { created_at: "2026-03-20T14:59:00Z" });
    expect(await lerTudo(ctx, p.conversa)).toEqual([noFim]);
  });

  it("anexo sem transcrição aparece na cobertura; o transcrito vira texto", async () => {
    const e = await abrirEmpresa();
    const p = await pessoa(e.org);
    await falar(e, p, "2026-03-12T12:00:00Z", { type: "audio", body: null });
    await falar(e, p, "2026-03-12T12:01:00Z", { type: "image", body: null });
    await falar(e, p, "2026-03-12T12:02:00Z", { type: "audio", body: null, media_derived_text: "Quero marcar" });
    const ctx = await analisar(e, AGORA, completa);
    await conversasProximas(ctx, { limite: 5 });
    const { mensagens } = await lerConversa(ctx, { conversation_id: p.conversa });
    expect(mensagens.map((m) => [m.texto, m.anexo])).toEqual([[null, "audio"], [null, "image"], ["Quero marcar", undefined]]);
    expect(await calcularCobertura(db, e.org, ctx.tarefaId)).toMatchObject({ inteiras: 1, anexos_nao_lidos: 2 });
  });
});

describe("quem entra", () => {
  it("pessoal, grupo, importado, anonimizado e outra empresa ficam fora", async () => {
    const e = await abrirEmpresa();
    const outra = await abrirEmpresa();
    const [normal, pessoal, grupo, importado, anonimo, alheia] = [
      await pessoa(e.org), await pessoa(e.org), await pessoa(e.org), await pessoa(e.org), await pessoa(e.org), await pessoa(outra.org),
    ];
    for (const p of [normal, pessoal, grupo, anonimo]) await falar(e, p, DENTRO);
    await falar(e, importado, DENTRO, { metadata: '{"historico_importado": true}' });
    await falar(outra, alheia, DENTRO);
    await pool.query("update public.contacts set is_personal = true where id = $1", [pessoal.contato]);
    await pool.query("update public.contacts set is_anonymized = true, anonymized_at = now() where id = $1", [anonimo.contato]);
    await pool.query("update public.conversations set is_group = true where id = $1", [grupo.conversa]);
    const ctx = await analisar(e, AGORA, completa);
    await conversasProximas(ctx, { limite: 20 });
    expect((await naSelecao(ctx)).map((l) => l.conversation_id)).toEqual([normal.conversa]);
    for (const p of [pessoal, grupo, importado, anonimo, alheia]) {
      expect(await recusa(lerConversa(ctx, { conversation_id: p.conversa }))).toMatch(/^conversa_fora_do_alcance/);
    }
    // Virou pessoal depois de selecionada: para de ser lida na hora.
    await pool.query("update public.contacts set is_personal = true where id = $1", [normal.contato]);
    expect(await recusa(lerConversa(ctx, { conversation_id: normal.conversa }))).toMatch(/^conversa_fora_do_alcance/);
  });

  it("canal, funil e vínculos restringem", async () => {
    const e = await abrirEmpresa();
    const [a, b, c] = [await pessoa(e.org), await pessoa(e.org), await pessoa(e.org)];
    for (const p of [a, b, c]) await falar(e, p, DENTRO);
    const funil = await valor<string>("select pipeline_id from public.crm_leads where id = $1", [b.negocio]);
    const alcanca = async (dados: Record<string, unknown>) => {
      const ctx = await analisar(e, AGORA, dados);
      await conversasProximas(ctx, { limite: 20 });
      return (await naSelecao(ctx)).map((l) => l.conversation_id);
    };
    expect(await alcanca({ ...completa, canal_id: a.canal })).toEqual([a.conversa]);
    expect(await alcanca({ ...completa, pipeline_id: funil })).toEqual([b.conversa]);
    expect(await alcanca({ vinculos: [{ tipo: "negocio", alvo_id: c.negocio }] })).toEqual([c.conversa]);
  });

  it("a rápida lê 60 e conta o que ficou de fora; refeita, sorteia as mesmas", async () => {
    const e = await abrirEmpresa();
    await encher(e, 90, DENTRO);
    const ctx = await analisar(e, AGORA, { ...PERIODO, modo_de_leitura: "rapida" });
    const { cobertura } = await conversasProximas(ctx, { limite: 5 });
    expect(cobertura).toMatchObject({ no_periodo: 90, selecionadas: 60, nao_lidas: 60 });
    const primeira = await naSelecao(ctx);
    await pool.query("update public.trabalhadores_tarefas set corte_em = null where id = $1", [ctx.tarefaId]);
    await conversasProximas(ctx, { limite: 5 });
    expect((await naSelecao(ctx)).map((l) => [l.conversation_id, l.motivo_fora])).toEqual(primeira.map((l) => [l.conversation_id, l.motivo_fora]));
    expect(await recusa(lerConversa(ctx, { conversation_id: primeira.at(-1)!.conversation_id }))).toMatch(/^conversa_fora_do_alcance/);
  });
});

describe("leitura contínua", () => {
  const continua = { periodo_inicio: "2026-03-19T03:00:00Z", periodo_fim: "2026-03-20T03:00:00Z", modo_de_leitura: "continua" };
  const rodada = async (e: Empresa, agora: string, entrega = true, tarefa: Record<string, unknown> = {}) => {
    const ctx = await analisar(e, agora, { ...continua, ...tarefa });
    const lidas: string[] = [];
    for (;;) {
      const lote = await conversasProximas(ctx, { limite: 20 });
      if (lote.conversas.length === 0) break;
      for (const c of lote.conversas) lidas.push(...(await lerTudo(ctx, c.conversation_id)));
    }
    if (entrega) await entregarAnalise(ctx, analise());
    return lidas;
  };

  it("continua do marco, pega a nova, a atrasada e a editada, e não relê conversa parada", async () => {
    const e = await abrirEmpresa();
    const [a, parada, tardia] = [await pessoa(e.org), await pessoa(e.org), await pessoa(e.org)];
    const a1 = await falar(e, a, "2026-03-19T12:00:00Z");
    const p1 = await falar(e, parada, "2026-03-19T12:00:00Z");
    // Dentro da folga: pode haver transação aberta antes dela.
    const recente = await falar(e, a, "2026-03-19T12:58:30Z");
    expect(new Set(await rodada(e, "2026-03-19T13:00:00Z"))).toEqual(new Set([a1, p1]));

    const atrasada = await falar(e, tardia, "2026-03-19T08:00:00Z", { created_at: "2026-03-19T13:10:00Z" });
    // `a1` volta porque a releitura começa dez minutos antes do marco.
    expect(new Set(await rodada(e, "2026-03-19T14:00:00Z"))).toEqual(new Set([a1, recente, atrasada]));

    expect(await rodada(e, "2026-03-19T15:00:00Z")).toEqual([]);
    await pool.query("update public.messages set edited_at = '2026-03-19T15:30:00Z', body = 'Editada' where id = $1", [p1]);
    expect(await rodada(e, "2026-03-19T16:00:00Z")).toEqual([p1]);
    expect(await rodada(e, "2026-03-19T17:00:00Z")).toEqual([]);
  });

  it("mensagem que só apareceu depois, com hora anterior ao marco, é lida na rodada seguinte", async () => {
    const e = await abrirEmpresa();
    const p = await pessoa(e.org);
    const lida = await falar(e, p, "2026-03-19T12:00:00Z");
    expect(await rodada(e, "2026-03-19T13:00:00Z")).toEqual([lida]);
    const presa = await falar(e, p, "2026-03-19T11:55:00Z");
    expect(await rodada(e, "2026-03-19T14:00:00Z")).toEqual([presa, lida]);
    expect(await rodada(e, "2026-03-19T15:00:00Z")).toEqual([]);
  });

  it("amostra, completa e contínua do mesmo trabalhador: a contínua só lê a conversa nova", async () => {
    const e = await abrirEmpresa();
    await encher(e, 64, "2026-03-19T08:00:00Z");
    expect(await rodada(e, "2026-03-19T13:00:00Z", true, { modo_de_leitura: "rapida" })).toHaveLength(60);
    expect(await valor("select count(*)::int from public.trabalhadores_marcos where organization_id = $1", [e.org])).toBe(60);
    expect(await rodada(e, "2026-03-19T14:00:00Z", true, { modo_de_leitura: "completa" })).toHaveLength(64);
    const nova = await falar(e, await pessoa(e.org), "2026-03-19T14:30:00Z");
    expect(await rodada(e, "2026-03-19T15:00:00Z")).toEqual([nova]);
    // Outro trabalhador não leu nada ainda.
    expect(await rodada({ ...e, trabalhador: await contratar(e.org, { nome: "Rita" }) }, "2026-03-19T15:00:00Z")).toHaveLength(65);
  }, 60_000);

  it("duas rotinas do mesmo trabalhador: cada uma vê tudo o que é novo para ela", async () => {
    const e = await abrirEmpresa();
    const rotina = async () => {
      const id = await gravar("trabalhadores_rotinas", {
        organization_id: e.org, trabalhador_id: e.trabalhador, titulo: "Rotina fictícia", pedido: "Leia", criada_por: e.autor, gatilho: "evento", evento: "negocio_parado",
      });
      return { rotina_id: id, origem: "rotina", origem_id: id };
    };
    const [uma, outra] = [await rotina(), await rotina()];
    const p = await pessoa(e.org);
    const primeira = await falar(e, p, "2026-03-19T10:00:00Z");
    expect(await rodada(e, "2026-03-19T11:00:00Z", true, uma)).toEqual([primeira]);
    expect(await rodada(e, "2026-03-19T11:00:00Z", true, outra)).toEqual([primeira]);
    const segunda = await falar(e, p, "2026-03-19T12:00:00Z");
    for (const r of [uma, outra]) expect(await rodada(e, "2026-03-19T13:00:00Z", true, r)).toContain(segunda);
    for (const r of [uma, outra]) expect(await rodada(e, "2026-03-19T14:00:00Z", true, r)).toEqual([]);
    // A tarefa avulsa do trabalhador é outra série.
    expect(await rodada(e, "2026-03-19T14:00:00Z")).toEqual([primeira, segunda]);
  });

  const dia = (d: number, h = "03") => `2026-03-${String(d).padStart(2, "0")}T${h}:00:00Z`;
  const diaria = (hoje: number) => ({ periodo_inicio: dia(hoje - 1), periodo_fim: dia(hoje) });

  it("a rodada que não aconteceu não deixa mensagem para trás", async () => {
    const e = await abrirEmpresa();
    const [a, b] = [await pessoa(e.org), await pessoa(e.org)];
    const antiga = await falar(e, a, dia(9, "15"));
    expect(await rodada(e, dia(10, "11"), true, diaria(10))).toEqual([antiga]);
    // Chegam depois da leitura do dia 10; a rodada do dia 11 não acontece.
    const perdidas = [await falar(e, a, dia(10, "15")), await falar(e, b, dia(10, "16"))];
    const nova = await falar(e, b, dia(11, "15"));
    // `antiga` volta pela releitura de dez minutos antes do marco.
    expect(new Set(await rodada(e, dia(12, "11"), true, diaria(12)))).toEqual(new Set([antiga, ...perdidas, nova]));
    const [ultima] = await linhas<{ cobertura: { procurou_desde?: string }; inicio: Date }>(
      "select cobertura, periodo_inicio as inicio from public.trabalhadores_relatorios where organization_id = $1 order by created_at desc limit 1", [e.org]);
    expect(ultima!.cobertura).toMatchObject({ no_periodo: 2, inteiras: 2 });
    expect(ultima!.cobertura).not.toHaveProperty("trecho_pulado");
    expect(new Date(ultima!.cobertura.procurou_desde!).toISOString()).toBe("2026-03-10T10:57:00.000Z");
    // O período do relatório é o pedido, que é o dos números.
    expect(ultima!.inicio.toISOString()).toBe("2026-03-11T03:00:00.000Z");
  });

  it("o que a rodada anterior escolheu e não leu até o fim volta na seguinte, mesmo sem mensagem nova", async () => {
    const e = await abrirEmpresa();
    const [lida, longa, esquecida] = [await pessoa(e.org), await pessoa(e.org), await pessoa(e.org)];
    await falar(e, lida, dia(9, "12"));
    for (let i = 0; i < 60; i += 1) await falar(e, longa, `2026-03-09T13:${String(i).padStart(2, "0")}:00Z`);
    const naoLida = await falar(e, esquecida, dia(9, "15"));
    const ctx = await analisar(e, dia(10, "11"), { modo_de_leitura: "continua", ...diaria(10) });
    await conversasProximas(ctx, { limite: 5 });
    await lerTudo(ctx, lida.conversa);
    await lerConversa(ctx, { conversation_id: longa.conversa });
    expect((await entregarAnalise(ctx, analise())).cobertura).toMatchObject({ inteiras: 1, parciais: 1, nao_lidas: 1 });
    const seguinte = await rodada(e, dia(12, "11"), true, diaria(12));
    expect(seguinte).toContain(naoLida);
    // As dez que faltavam, mais a sobreposição de dez minutos.
    expect(seguinte).toHaveLength(1 + 10 + 11);
    expect(await rodada(e, dia(13, "11"), true, diaria(13))).toEqual([]);
  });

  it("parada por mais tempo que o teto: lê até onde alcança, e a cobertura diz o que ficou sem ler", async () => {
    const e = await abrirEmpresa();
    const p = await pessoa(e.org);
    await falar(e, p, "2026-01-09T15:00:00Z");
    await rodada(e, "2026-01-10T11:00:00Z", true, { periodo_inicio: "2026-01-09T03:00:00Z", periodo_fim: "2026-01-10T03:00:00Z" });
    const [tarde, alcancada] = [await falar(e, await pessoa(e.org), "2026-01-20T12:00:00Z"), await falar(e, await pessoa(e.org), dia(1, "12"))];
    const lidas = await rodada(e, dia(12, "11"), true, diaria(12));
    expect(lidas).toEqual([alcancada]);
    expect(lidas).not.toContain(tarde);
    const cobertura = () =>
      valor<{ trecho_pulado?: { de: string; ate: string } }>(
        "select cobertura from public.trabalhadores_relatorios where organization_id = $1 order by created_at desc limit 1", [e.org]);
    const { trecho_pulado } = await cobertura();
    expect([trecho_pulado!.de, trecho_pulado!.ate].map((x) => new Date(x).toISOString())).toEqual(["2026-01-10T10:57:00.000Z", "2026-02-10T10:57:00.000Z"]);
    await rodada(e, dia(13, "11"), true, diaria(13));
    expect(await cobertura()).not.toHaveProperty("trecho_pulado");
  });

  describe("canal e funil diferentes entre as leituras", () => {
    const rotinaDe = async (e: Empresa) => {
      const id = await gravar("trabalhadores_rotinas", {
        organization_id: e.org, trabalhador_id: e.trabalhador, titulo: "Rotina fictícia", pedido: "Leia", criada_por: e.autor, gatilho: "evento", evento: "negocio_parado",
      });
      return { rotina_id: id, origem: "rotina", origem_id: id };
    };
    const funilDe = (negocio: string) => valor<string>("select pipeline_id from public.crm_leads where id = $1", [negocio]);

    it.each(["canal", "funil"] as const)("a leitura de outro %s no meio não esconde o que chegou neste", async (qual) => {
      const e = await abrirEmpresa();
      const [a, b] = [await pessoa(e.org), await pessoa(e.org)];
      const so = async (p: typeof a) => (qual === "canal" ? { canal_id: p.canal } : { pipeline_id: await funilDe(p.negocio) });
      const primeira = await falar(e, a, "2026-02-28T15:00:00Z");
      expect(await rodada(e, dia(1, "11"), true, { ...diaria(1), periodo_inicio: "2026-02-28T03:00:00Z", ...(await so(a)) })).toEqual([primeira]);
      // A última já lida volta junto, pela releitura de dez minutos antes do marco. Vale para os casos abaixo também.
      const doMeio = await falar(e, a, dia(5, "15"));
      const doOutro = await falar(e, b, dia(9, "15"));
      expect(await rodada(e, dia(10, "11"), true, { ...diaria(10), ...(await so(b)) })).toEqual([doOutro]);
      expect(await rodada(e, dia(19, "11"), true, { ...diaria(19), ...(await so(a)) })).toEqual([primeira, doMeio]);
      expect(await rodada(e, dia(20, "11"), true, { ...diaria(20), ...(await so(a)) })).toEqual([]);
    });

    it("a conversa que ficou sem ler num canal volta na leitura seguinte dele, com outro canal lido no meio", async () => {
      const e = await abrirEmpresa();
      const [a, b] = [await pessoa(e.org), await pessoa(e.org)];
      const semLer = await falar(e, a, dia(9, "15"));
      const ctx = await analisar(e, dia(10, "11"), { modo_de_leitura: "continua", ...diaria(10), canal_id: a.canal });
      expect((await entregarAnalise(ctx, analise())).cobertura).toMatchObject({ nao_lidas: 1 });
      const doOutro = await falar(e, b, dia(11, "15"));
      expect(await rodada(e, dia(12, "11"), true, { ...diaria(12), canal_id: b.canal })).toEqual([doOutro]);
      expect(await rodada(e, dia(19, "11"), true, { ...diaria(19), canal_id: a.canal })).toEqual([semLer]);
    });

    it("rotina que troca de canal, ou deixa de ter um, não perde o que chegou nem o que ficou sem ler em cada um", async () => {
      const e = await abrirEmpresa();
      const r = await rotinaDe(e);
      const [a, b] = [await pessoa(e.org), await pessoa(e.org)];
      const inicial = await falar(e, a, dia(1, "15"));
      expect(await rodada(e, dia(2, "11"), true, { ...diaria(2), ...r, canal_id: a.canal })).toEqual([inicial]);
      const emA = await falar(e, a, dia(4, "15"));
      // Rodadas que não aconteceram logo depois da troca: o canal novo é procurado desde a última rodada.
      const emB = await falar(e, b, dia(4, "16"));
      expect(await rodada(e, dia(8, "11"), true, { ...diaria(8), ...r, canal_id: b.canal })).toEqual([emB]);
      const outraEmB = await falar(e, b, dia(10, "15"));
      expect(new Set(await rodada(e, dia(15, "11"), true, { ...diaria(15), ...r }))).toEqual(new Set([inicial, emA, emB, outraEmB]));
      expect(await rodada(e, dia(16, "11"), true, { ...diaria(16), ...r })).toEqual([]);
      // Agora há uma leitura de tudo: o canal só recomeça dela.
      const ultima = await falar(e, a, dia(16, "15"));
      expect(await rodada(e, dia(19, "11"), true, { ...diaria(19), ...r, canal_id: a.canal })).toEqual([emA, ultima]);
    });

    it("canal apagado e tarefa cancelada no meio não contam como leitura feita", async () => {
      const e = await abrirEmpresa();
      const [a, b] = [await pessoa(e.org), await pessoa(e.org)];
      const primeira = await falar(e, a, dia(1, "15"));
      expect(await rodada(e, dia(2, "11"), true, { ...diaria(2), canal_id: a.canal })).toEqual([primeira]);
      const espera = await falar(e, a, dia(4, "15"));
      const doOutro = await falar(e, b, dia(5, "15"));
      expect(await rodada(e, dia(6, "11"), true, { ...diaria(6), canal_id: b.canal })).toEqual([doOutro]);
      // Como fica a tarefa depois de o canal dela ser apagado: sem o alvo, com a marca de que havia limite.
      await pool.query("update public.trabalhadores_tarefas set canal_id = null where organization_id = $1 and canal_id = $2", [e.org, b.canal]);
      const ctx = await analisar(e, dia(8, "11"), { modo_de_leitura: "continua", ...diaria(8), canal_id: a.canal });
      await conversasProximas(ctx, { limite: 5 });
      expect(await lerTudo(ctx, a.conversa)).toEqual([primeira, espera]);
      await mudar(e, ctx.tarefaId, "cancelar");
      expect(await rodada(e, dia(12, "11"), true, { ...diaria(12), canal_id: a.canal })).toEqual([primeira, espera]);
    });
  });

  it.each([
    ["com período", { periodo_inicio: dia(16), periodo_fim: dia(17) }],
    ["sem período", { periodo_inicio: undefined, periodo_fim: undefined }],
  ])("começar a ler não muda o período dos números: %s", async (_nome, pedido) => {
    const e = await abrirEmpresa();
    await falar(e, await pessoa(e.org), dia(1, "15"));
    await rodada(e, dia(2, "11"), true, diaria(2));
    await falar(e, await pessoa(e.org), dia(4, "15"));
    const ctx = await analisar(e, dia(17, "11"), { ...continua, ...pedido });
    const medido = async () => {
      const { de, ate, valor: quanto } = await medir(ctx, { metrica: "atendimentos" });
      return [new Date(de).toISOString(), new Date(ate).toISOString(), quanto];
    };
    const antes = await medido();
    const { cobertura } = await conversasProximas(ctx, { limite: 5 });
    expect(cobertura).toMatchObject({ no_periodo: 1 });
    expect(new Date(cobertura.procurou_desde!).toISOString()).toBe("2026-03-02T10:57:00.000Z");
    expect(await medido()).toEqual(antes);
    const { analise_id } = await entregarAnalise(ctx, analise());
    const vista = await lerAnalise(db, e.org, e.autor, analise_id);
    expect([new Date(vista!.de!).toISOString(), new Date(vista!.ate!).toISOString()]).toEqual(antes.slice(0, 2));
    expect(vista!.cobertura.procurou_desde).toBe(cobertura.procurou_desde);
  });

  it.each([
    ["completa, sem período", { modo_de_leitura: "completa" }, "2026-03-11T03:00:00.000Z", 1],
    ["rápida, sem período", { modo_de_leitura: "rapida" }, "2026-03-11T03:00:00.000Z", 1],
    ["sem modo nem período", { modo_de_leitura: undefined }, "2026-03-11T03:00:00.000Z", 1],
    ["ligada a um cliente, sem período", { modo_de_leitura: "completa", ligada: true }, "2025-12-18T03:00:00.000Z", 1],
    ["completa, com período", { modo_de_leitura: "completa", periodo_inicio: dia(10), periodo_fim: dia(18) }, "2026-03-10T03:00:00.000Z", 2],
  ])("a escolha e os números usam os mesmos dias inteiros, antes e depois de começar a ler: %s", async (_nome, { ligada, ...pedido }: Record<string, unknown>, de, conversas) => {
    const e = await abrirEmpresa();
    // Uma antes da meia-noite que abre o período de sete dias, outra logo depois.
    const [antes, dentro] = [await pessoa(e.org), await pessoa(e.org)];
    await falar(e, antes, "2026-03-11T02:59:00Z");
    await falar(e, dentro, "2026-03-11T03:01:00Z");
    const ctx = await analisar(e, dia(17, "11"), { ...pedido, ...(ligada ? { vinculos: [{ tipo: "contato", alvo_id: dentro.contato }] } : {}) });
    const medido = async () => {
      const r = await medir(ctx, { metrica: "atendimentos" });
      return [new Date(r.de).toISOString(), new Date(r.ate).toISOString(), r.valor];
    };
    const primeiro = await medido();
    expect(primeiro.slice(0, 2)).toEqual([de, "2026-03-18T03:00:00.000Z"]);
    const { cobertura } = await conversasProximas(ctx, { limite: 5 });
    expect(cobertura.no_periodo).toBe(conversas);
    expect(await medido()).toEqual(primeiro);
    const vista = await lerAnalise(db, e.org, e.autor, (await entregarAnalise(ctx, analise())).analise_id);
    expect([new Date(vista!.de!).toISOString(), new Date(vista!.ate!).toISOString()]).toEqual(primeiro.slice(0, 2));
  });

  it.each([
    ["completa", {}, "2026-03-11T03:00:00.000Z"],
    ["contínua", { modo_de_leitura: "continua" }, "2026-03-11T03:00:00.000Z"],
    ["ligada a um cliente", { ligada: true }, "2025-12-18T03:00:00.000Z"],
  ])("sem período, a meia-noite entre medir, ler e cair não muda os dias: %s", async (_nome, { ligada, ...pedido }: Record<string, unknown>, de) => {
    const e = await abrirEmpresa();
    const p = await pessoa(e.org);
    await falar(e, p, dia(17, "15"));
    const vinculos = ligada ? { vinculos: [{ tipo: "contato", alvo_id: p.contato }] } : {};
    const medido = async (ctx: CtxDaExecucao) => {
      const r = await medir(ctx, { metrica: "atendimentos" });
      return [new Date(r.de).toISOString(), new Date(r.ate).toISOString(), r.valor];
    };
    // 23h50 na empresa. A segunda execução começa depois da meia-noite.
    const ctx = await comecar(await analisar(e, "2026-03-18T02:50:00Z", { modo_de_leitura: "completa", ...pedido, ...vinculos }));
    const primeiro = await medido(ctx);
    expect(primeiro).toEqual([de, "2026-03-18T03:00:00.000Z", 1]);
    const outra = await comecar(await executar(e, ctx.tarefaId, "2026-03-18T03:10:00Z"));
    expect(await medido(outra)).toEqual(primeiro);
    await conversasProximas(outra, { limite: 5 });
    expect(await medido(outra)).toEqual(primeiro);
    const vista = await lerAnalise(db, e.org, e.autor, (await entregarAnalise(outra, analise())).analise_id);
    expect([new Date(vista!.de!).toISOString(), new Date(vista!.ate!).toISOString()]).toEqual(primeiro.slice(0, 2));
  });

  describe("sem período, a tarefa para num dia e volta quatro dias depois, com mensagem nova no meio", () => {
    const FIM_DO_DIA_10 = "2026-03-11T03:00:00.000Z";
    const VOLTA = dia(14, "11");
    /** Dia 9: fala antiga. Dia 10: a tarefa começa. Dia 13: fala nova. Dia 14: volta. */
    async function cenario(pedido: Record<string, unknown>, noDia10: (ctx: CtxDaExecucao) => Promise<unknown>) {
      const { ligada, ...dados } = pedido;
      const e = await abrirEmpresa();
      const p = await pessoa(e.org);
      const antiga = await falar(e, p, dia(9, "15"));
      const primeira = await comecar(await analisar(e, dia(10, "11"), { ...dados, ...(ligada ? { vinculos: [{ tipo: "contato", alvo_id: p.contato }] } : {}) }));
      await noDia10(primeira);
      const nova = await falar(e, p, dia(13, "15"));
      const ctx = await comecar(await executar(e, primeira.tarefaId, VOLTA));
      const { cobertura } = await conversasProximas(ctx, { limite: 5 });
      const lidas = await lerTudo(ctx, p.conversa);
      const { de, ate, valor: quanto } = await medir(ctx, { metrica: "atendimentos" });
      const entregue = await entregarAnalise(ctx, analise());
      const vista = await lerAnalise(db, e.org, e.autor, entregue.analise_id);
      const iso = (x: string) => new Date(x).toISOString();
      expect([iso(vista!.de!), iso(vista!.ate!)]).toEqual([iso(de), iso(ate)]);
      const qual = dados.modo_de_leitura === "continua" ? "fica_para_a_proxima" : "trecho_pulado";
      const t = entregue.cobertura[qual];
      expect(cobertura[qual]).toEqual(t);
      expect(entregue.cobertura).not.toHaveProperty(qual === "trecho_pulado" ? "fica_para_a_proxima" : "trecho_pulado");
      return { antiga, nova, lidas, ate: iso(ate), quanto, trecho: t && [iso(t.de), iso(t.ate)] };
    }
    const modos = [
      ["completa", { modo_de_leitura: "completa" }],
      ["rápida", { modo_de_leitura: "rapida" }],
      ["contínua", { modo_de_leitura: "continua" }],
      ["ligada a um cliente", { modo_de_leitura: "completa", ligada: true }],
    ] as const;

    it.each(modos)("sem medir nem ler antes, o período conta da volta: %s", async (_nome, pedido) => {
      const r = await cenario(pedido, async () => {});
      expect(r.lidas).toEqual([r.antiga, r.nova]);
      expect(r).toMatchObject({ ate: "2026-03-15T03:00:00.000Z", trecho: undefined });
    });

    it("número pedido com data própria não fixa o período", async () => {
      const r = await cenario({ modo_de_leitura: "completa" }, (ctx) => medir(ctx, { metrica: "atendimentos", de: "2026-03-01", ate: "2026-03-02" }));
      expect(r.lidas).toEqual([r.antiga, r.nova]);
      expect(r).toMatchObject({ ate: "2026-03-15T03:00:00.000Z", trecho: undefined });
    });

    it.each(modos)("já tendo medido, os dias não mudam e a mensagem nova é lida ou aparece como fora: %s", async (nome, pedido) => {
      const r = await cenario(pedido, (ctx) => medir(ctx, { metrica: "atendimentos" }));
      expect(r.ate).toBe(FIM_DO_DIA_10);
      if (nome === "contínua") expect(r.lidas).toEqual([r.antiga, r.nova]);
      else {
        expect(r.lidas).toEqual([r.antiga]);
        expect(r.trecho).toEqual([FIM_DO_DIA_10, "2026-03-14T10:57:00.000Z"]);
      }
    });

    it.each(modos)("já tendo escolhido as conversas, a cobertura diz o que chegou depois da escolha: %s", async (_nome, pedido) => {
      const r = await cenario(pedido, (ctx) => conversasProximas(ctx, { limite: 5 }));
      expect(r.lidas).toEqual([r.antiga]);
      expect(r.trecho).toEqual(["2026-03-10T10:57:00.000Z", new Date(VOLTA).toISOString()]);
    });

    it("período pedido que já tinha acabado não acusa trecho sem ler", async () => {
      const r = await cenario({ modo_de_leitura: "completa", periodo_inicio: dia(8), periodo_fim: dia(10) }, (ctx) => medir(ctx, { metrica: "atendimentos" }));
      expect(r.lidas).toEqual([r.antiga]);
      expect(r.trecho).toBeUndefined();
    });

    /** Escolhe as conversas no dia 10 às 11h, faz `noMeio` e volta em `volta`. Devolve a cobertura da entrega. */
    async function escolheEVolta(
      pedido: Record<string, unknown>, volta: string, noMeio: (e: Empresa, p: Awaited<ReturnType<typeof pessoa>>) => Promise<unknown>,
      preparar: (e: Empresa, p: Awaited<ReturnType<typeof pessoa>>) => Promise<Record<string, unknown> | void> = async () => {},
    ) {
      const e = await abrirEmpresa();
      const p = await pessoa(e.org);
      const mais = await preparar(e, p);
      await falar(e, p, dia(9, "15"));
      const a = await comecar(await analisar(e, dia(10, "11"), { ...pedido, ...mais }));
      await conversasProximas(a, { limite: 5 });
      await noMeio(e, p);
      const b = await comecar(await executar(e, a.tarefaId, volta));
      const lidas = await lerTudo(b, p.conversa);
      const { cobertura } = await entregarAnalise(b, analise());
      const iso = (t?: { de: string; ate: string }) => t && [new Date(t.de).toISOString(), new Date(t.ate).toISOString()];
      return { e, p, lidas, pulado: iso(cobertura.trecho_pulado), proxima: iso(cobertura.fica_para_a_proxima) };
    }
    const ESCOLHA = "2026-03-10T10:57:00.000Z";
    const PEDIDO = { modo_de_leitura: "completa", periodo_inicio: dia(4), periodo_fim: dia(11) };

    it.each([
      ["completa", PEDIDO, { pulado: [ESCOLHA, FIM_DO_DIA_10], proxima: undefined }],
      ["contínua", { ...PEDIDO, modo_de_leitura: "continua" }, { pulado: undefined, proxima: [ESCOLHA, FIM_DO_DIA_10] }],
    ])("período pedido: o trecho para no fim dele, e a mensagem de depois não conta: %s", async (_nome, pedido, esperado) => {
      expect(await escolheEVolta(pedido, VOLTA, async (e, p) => {
        await falar(e, p, dia(10, "15"));
        await falar(e, p, dia(13, "15"));
      })).toMatchObject(esperado);
      expect(await escolheEVolta(pedido, VOLTA, (e, p) => falar(e, p, dia(13, "15")))).toMatchObject({ pulado: undefined, proxima: undefined });
    });

    it.each([
      ["ninguém escreveu", async () => {}],
      ["só a empresa escreveu", (e: Empresa, p: Awaited<ReturnType<typeof pessoa>>) => responder(e, p, dia(10, "12"))],
      ["só reação", (e: Empresa, p: Awaited<ReturnType<typeof pessoa>>) => falar(e, p, dia(10, "12"), { type: "reaction" })],
      ["só contato pessoal", async (e: Empresa) => {
        const outra = await pessoa(e.org);
        await falar(e, outra, dia(10, "12"));
        await pool.query("update public.contacts set is_personal = true where id = $1", [outra.contato]);
      }],
    ])("sem mensagem de cliente no meio não há trecho: %s", async (_nome, noMeio) => {
      for (const modo_de_leitura of ["completa", "continua"]) {
        expect(await escolheEVolta({ modo_de_leitura }, VOLTA, noMeio)).toMatchObject({ pulado: undefined, proxima: undefined });
      }
    });

    it("só conta mensagem do canal, do funil e dos vínculos da tarefa", async () => {
      const limites = [
        async (_e: Empresa, p: Awaited<ReturnType<typeof pessoa>>) => ({ canal_id: p.canal }),
        async (_e: Empresa, p: Awaited<ReturnType<typeof pessoa>>) => ({
          pipeline_id: await valor<string>("select pipeline_id from public.crm_leads where id = $1", [p.negocio]),
        }),
        async (_e: Empresa, p: Awaited<ReturnType<typeof pessoa>>) => ({ vinculos: [{ tipo: "contato", alvo_id: p.contato }] }),
      ];
      for (const limite of limites) {
        const deFora = await escolheEVolta({ modo_de_leitura: "completa" }, VOLTA, async (e) => falar(e, await pessoa(e.org), dia(13, "15")), limite);
        expect(deFora.pulado).toBeUndefined();
        const dela = await escolheEVolta({ modo_de_leitura: "completa" }, VOLTA, (e, p) => falar(e, p, dia(13, "15")), limite);
        expect(dela.pulado).toEqual([ESCOLHA, new Date(VOLTA).toISOString()]);
      }
    });

    it.each([
      ["horas antes", dia(10)],
      ["um minuto antes", "2026-03-10T10:59:00Z"],
    ])("contínua de rotina: o período acaba %s da leitura, e a mensagem que chegou depois aparece", async (_nome, periodo_fim) => {
      const pedido = { modo_de_leitura: "continua", periodo_inicio: dia(9), periodo_fim };
      expect(await escolheEVolta(pedido, VOLTA, (e, p) => falar(e, p, dia(10, "15"))))
        .toMatchObject({ pulado: undefined, proxima: [ESCOLHA, new Date(VOLTA).toISOString()] });
    });

    it("a conversa já escolhida conta, mesmo que o negócio mude de funil", async () => {
      const r = await escolheEVolta({ modo_de_leitura: "completa" }, VOLTA, async (e, p) => {
        await falar(e, p, dia(13, "15"));
        const outra = await pessoa(e.org);
        await semGatilhos(
          "update public.crm_leads set (pipeline_id, stage_id) = (select pipeline_id, stage_id from public.crm_leads where id = $2) where id = $1",
          [p.negocio, outra.negocio]);
      }, async (_e, p) => ({ pipeline_id: await valor<string>("select pipeline_id from public.crm_leads where id = $1", [p.negocio]) }));
      expect(r.pulado).toEqual([ESCOLHA, new Date(VOLTA).toISOString()]);
    });

    it("a contínua mostra o trecho antigo e o recente, e a próxima lê o recente", async () => {
      const antes = async (e: Empresa, p: Awaited<ReturnType<typeof pessoa>>) => {
        await falar(e, p, "2026-01-09T15:00:00Z");
        const z = await comecar(await analisar(e, "2026-01-10T11:00:00Z", { modo_de_leitura: "continua" }));
        await conversasProximas(z, { limite: 5 });
        await lerTudo(z, p.conversa);
        await entregarAnalise(z, analise());
      };
      let nova = "";
      const noMeio = async (e: Empresa, p: Awaited<ReturnType<typeof pessoa>>) => void (nova = await falar(e, p, dia(13, "15")));
      const recente = [ESCOLHA, new Date(VOLTA).toISOString()];
      const r = await escolheEVolta({ modo_de_leitura: "continua" }, VOLTA, noMeio, async (e, p) => {
        await antes(e, p);
        await falar(e, await pessoa(e.org), "2026-01-20T12:00:00Z");
      });
      expect(r).toMatchObject({ pulado: ["2026-01-10T10:57:00.000Z", "2026-02-08T10:57:00.000Z"], proxima: recente });
      expect(r.lidas).not.toContain(nova);
      expect(await rodada(r.e, dia(15, "11"), true, { periodo_inicio: undefined, periodo_fim: undefined })).toContain(nova);
      // No trecho antigo ninguém escreveu: sobra só o recente.
      expect(await escolheEVolta({ modo_de_leitura: "continua" }, VOLTA, noMeio, antes)).toMatchObject({ pulado: undefined, proxima: recente });
    });
  });

  it("a conversa que ficou sem ler e foi lida depois numa completa só volta com mensagem nova", async () => {
    const e = await abrirEmpresa();
    const p = await pessoa(e.org);
    const semLer = await falar(e, p, dia(9, "15"));
    await entregarAnalise(await analisar(e, dia(10, "11"), { modo_de_leitura: "continua", ...diaria(10) }), analise());
    expect(await rodada(e, dia(11, "11"), true, { modo_de_leitura: "completa", periodo_inicio: dia(9), periodo_fim: dia(11) })).toEqual([semLer]);
    expect(await rodada(e, dia(12, "11"), true, diaria(12))).toEqual([]);
    const nova = await falar(e, p, dia(12, "15"));
    expect(await rodada(e, dia(13, "11"), true, diaria(13))).toContain(nova);
  });

  it("a completa de um período mais novo não faz a contínua pular o que ela não leu", async () => {
    const e = await abrirEmpresa();
    const [p, q] = [await pessoa(e.org), await pessoa(e.org)];
    const semLer = await falar(e, p, dia(9, "15"));
    await entregarAnalise(await analisar(e, dia(10, "11"), { modo_de_leitura: "continua", ...diaria(10) }), analise());
    const depois = await falar(e, q, dia(10, "15"));
    const recentes = [await falar(e, p, dia(12, "15")), await falar(e, q, dia(12, "16"))];
    const recente = { modo_de_leitura: "completa", periodo_inicio: dia(12), periodo_fim: dia(13) };
    expect(await rodada(e, dia(13, "11"), true, recente)).toEqual(recentes);
    expect(new Set(await rodada(e, dia(14, "11"), true, diaria(14)))).toEqual(new Set([semLer, depois, ...recentes]));
    expect(await rodada(e, dia(15, "11"), true, diaria(15))).toEqual([]);
  });

  /**
   * O que foi escolhido e não foi lido volta até que uma leitura escolhida depois o leia. Dia 10: a base é lida. À tarde vem a
   * causa. Dia 11, às 11h: a conversa é escolhida e fica sem ler, ou pela metade. Depois vem a linha da tabela.
   */
  describe("o que ficou sem ler, por causa e pelo que foi lido depois", () => {
    type Cena = { e: Empresa; p: Awaited<ReturnType<typeof pessoa>>; outra: Awaited<ReturnType<typeof pessoa>>; base: string };
    const periodoDe = (de: number, ate: number) => ({ periodo_inicio: dia(de), periodo_fim: dia(ate) });
    const semLer = async (e: Empresa, agora: string, tarefa: Record<string, unknown>) => {
      const ctx = await analisar(e, agora, { ...continua, ...tarefa });
      await conversasProximas(ctx, { limite: 20 });
      await entregarAnalise(ctx, analise());
      return ctx;
    };

    const CAUSAS: Record<string, (c: Cena) => Promise<string>> = {
      "mensagem nova": ({ e, p }) => falar(e, p, dia(10, "15")),
      "edição": async ({ base }) => {
        await pool.query("update public.messages set edited_at = $2, body = 'Editada' where id = $1", [base, dia(10, "15")]);
        return base;
      },
      "mensagem apagada por quem mandou": async ({ base }) => {
        await pool.query("update public.messages set revoked_at = $2 where id = $1", [base, dia(10, "15")]);
        return base;
      },
      "mensagem que entrou atrasada": ({ e, p }) => falar(e, p, "2026-03-10T09:55:00Z"),
      "leitura pela metade": async ({ e, p }) => {
        let ultima = "";
        for (let i = 0; i < 60; i += 1) ultima = await falar(e, p, `2026-03-10T15:${String(i).padStart(2, "0")}:00Z`);
        return ultima;
      },
    };
    const DEPOIS: [string, "volta" | "já lida", (c: Cena) => Promise<unknown>, { dia?: number; tarefa?: (c: Cena) => Record<string, unknown> }?][] = [
      ["nada", "volta", async () => {}],
      ["nada, por uma semana", "volta", async () => {}, { dia: 19 }],
      ["completa que passa por ela", "já lida", ({ e }) => rodada(e, dia(11, "14"), true, { modo_de_leitura: "completa", ...periodoDe(10, 12) })],
      ["completa do mesmo período, sem entregar", "volta", ({ e }) => rodada(e, dia(11, "14"), false, { modo_de_leitura: "completa", ...periodoDe(10, 12) })],
      ["completa só do dia seguinte, com mensagem nova nela", "volta", async ({ e, p }) => {
        const nova = await falar(e, p, dia(11, "13"));
        expect(await rodada(e, dia(11, "14"), true, { modo_de_leitura: "completa", ...periodoDe(11, 12) })).toEqual([nova]);
      }],
      ["contínua de outro canal", "volta", async ({ e, outra }) => {
        const nova = await falar(e, outra, dia(11, "13"));
        expect(await rodada(e, dia(11, "14"), true, { ...periodoDe(10, 11), canal_id: outra.canal })).toContain(nova);
      }],
      ["contínua de outro canal, e a seguinte só do canal dela", "volta", async ({ e, outra }) => {
        await rodada(e, dia(11, "14"), true, { ...periodoDe(10, 11), canal_id: outra.canal });
      }, { tarefa: ({ p }) => ({ canal_id: p.canal }) }],
      ["contínua do mesmo canal, que a lê", "já lida", ({ e, p }) => rodada(e, dia(11, "14"), true, { ...periodoDe(10, 11), canal_id: p.canal })],
      ["outra contínua que também não a lê", "volta", ({ e }) => semLer(e, dia(11, "14"), periodoDe(10, 11))],
      ["contínua do funil enquanto o cliente está em outro", "volta", async ({ e, p, outra }) => {
        const funil = (n: string) => valor<string>("select pipeline_id from public.crm_leads where id = $1", [n]);
        const dela = await funil(p.negocio);
        const fora = await funil(outra.negocio);
        expect(dela).not.toBe(fora);
        await rodada(e, dia(11, "14"), true, { ...periodoDe(10, 11), pipeline_id: fora });
      }],
    ];
    const casos = Object.keys(CAUSAS).flatMap((causa) => DEPOIS.map(([depois, fim, agir, volta]) => [causa, depois, fim, agir, volta] as const));

    it.each(casos)("%s; depois, %s: %s", async (causa, _depois, fim, agir, volta) => {
      const e = await abrirEmpresa();
      const [p, outra] = [await pessoa(e.org), await pessoa(e.org)];
      const primeira = await falar(e, p, "2026-03-10T09:50:00Z");
      const base = await falar(e, p, dia(10, "10"));
      expect(await rodada(e, dia(10, "11"), true, diaria(10))).toEqual([primeira, base]);
      const cena = { e, p, outra, base };
      const falta = await CAUSAS[causa]!(cena);
      const ctx = await analisar(e, dia(11, "11"), { ...continua, ...diaria(11) });
      const { conversas } = await conversasProximas(ctx, { limite: 5 });
      expect(conversas.map((c) => c.conversation_id)).toEqual([p.conversa]);
      if (causa === "leitura pela metade") await lerConversa(ctx, { conversation_id: p.conversa });
      expect((await entregarAnalise(ctx, analise())).cobertura.inteiras).toBe(0);
      await agir(cena);

      const quando = volta?.dia ?? 12;
      const lidas = await rodada(e, dia(quando, "11"), true, { ...diaria(quando), ...volta?.tarefa?.(cena) });
      if (fim === "volta") expect(lidas).toContain(falta);
      else expect(lidas).not.toContain(falta);
      // Lida uma vez, não volta mais.
      expect(await rodada(e, dia(quando + 1, "11"), true, diaria(quando + 1))).toEqual([]);
    }, 30_000);

    it("a completa escolhida antes da edição não conta, mesmo entregue e lida até o fim depois da escolha", async () => {
      const e = await abrirEmpresa();
      await encher(e, 1, dia(10, "10"), 60);
      const [primeira] = await linhas<{ id: string; conversa: string }>(
        "select id, conversation_id as conversa from public.messages where organization_id = $1 order by created_at limit 1", [e.org]);
      await rodada(e, dia(10, "11"), true, diaria(10));
      const antiga = await analisar(e, dia(10, "14"), { modo_de_leitura: "completa", ...periodoDe(10, 11) });
      await conversasProximas(antiga, { limite: 5 });
      await lerConversa(antiga, { conversation_id: primeira!.conversa });
      await pool.query("update public.messages set edited_at = $2 where id = $1", [primeira!.id, dia(10, "15")]);
      await semLer(e, dia(11, "11"), diaria(11));
      await lerTudo({ ...antiga, agora: () => new Date(dia(11, "12")) }, primeira!.conversa);
      await entregarAnalise(antiga, analise());
      expect(await rodada(e, dia(12, "11"), true, diaria(12))).toContain(primeira!.id);
    });

    it("o cliente que muda de funil sem ter sido lido volta na leitura de todos os funis", async () => {
      const e = await abrirEmpresa();
      const [p, outra] = [await pessoa(e.org), await pessoa(e.org)];
      const funil = await valor<string>("select pipeline_id from public.crm_leads where id = $1", [p.negocio]);
      const naoLida = await falar(e, p, dia(9, "15"));
      await semLer(e, dia(10, "11"), { ...diaria(10), pipeline_id: funil });
      await semGatilhos(
        "update public.crm_leads set (pipeline_id, stage_id) = (select pipeline_id, stage_id from public.crm_leads where id = $2) where id = $1",
        [p.negocio, outra.negocio]);
      expect(await rodada(e, dia(11, "11"), true, { ...diaria(11), pipeline_id: funil })).toEqual([]);
      expect(await rodada(e, dia(12, "11"), true, diaria(12))).toEqual([naoLida]);
    });

    it("escolhida antes e lida depois da meia-noite da empresa: volta até ser lida, e só até aí", async () => {
      const e = await abrirEmpresa();
      const naoLida = await falar(e, await pessoa(e.org), "2026-03-10T02:40:00Z");
      const semPeriodo = { periodo_inicio: undefined, periodo_fim: undefined };
      await semLer(e, "2026-03-10T02:55:00Z", semPeriodo);
      expect(await rodada(e, "2026-03-10T03:05:00Z", true, semPeriodo)).toEqual([naoLida]);
      expect(await rodada(e, "2026-03-10T03:30:00Z", true, semPeriodo)).toEqual([]);
    });

    it("conversa enorme anda um pedaço por rodada, até o fim", async () => {
      const e = await abrirEmpresa();
      await encher(e, 1, dia(9, "10"), 1500);
      const conversa = await valor<string>("select id from public.conversations where organization_id = $1", [e.org]);
      // Espalhadas pelo dia 9: a releitura de dez minutos traz só uma dúzia.
      await semGatilhos(
        `update public.messages m set created_at = x.em, sent_at = x.em from (
           select id, $2::timestamptz + row_number() over (order by created_at, id) * interval '50 seconds' as em from public.messages where organization_id = $1) x
          where x.id = m.id`, [e.org, dia(9, "03")]);
      const lidas = new Set<string>();
      for (const d of [10, 11, 12]) {
        const ctx = await analisar(e, dia(d, "11"), { ...continua, ...diaria(d) });
        await conversasProximas(ctx, { limite: 5 });
        for (const id of await lerTudo(ctx, conversa)) lidas.add(id);
        await entregarAnalise(ctx, analise());
      }
      expect(lidas.size).toBe(1500);
      expect(await rodada(e, dia(13, "11"), true, diaria(13))).toEqual([]);
    }, 60_000);

    it("200 leituras entregues sem ler as mesmas 650 conversas: a rodada seguinte escolhe todas, lê o que cabe e o resto volta", async () => {
      const e = await abrirEmpresa();
      await encher(e, 650, dia(9, "10"));
      const base = await semLer(e, dia(10, "11"), diaria(10));
      const copia = (tabela: string, muda: string) => semGatilhos(
        `insert into public.${tabela} select (jsonb_populate_record(t, ${muda})).* from public.${tabela} t, generate_series(1, 199) n
          where t.organization_id = $1 and ${tabela === "trabalhadores_tarefas" ? "t.id" : "t.tarefa_id"} = $2::uuid`, [e.org, base.tarefaId]);
      const outra = "md5(n || $2::text)::uuid";
      await copia("trabalhadores_tarefas", `jsonb_build_object('id', ${outra}, 'raiz_id', ${outra}, 'corte_em', t.corte_em + n * interval '1 minute')`);
      await copia("trabalhadores_entregas", `jsonb_build_object('id', gen_random_uuid(), 'tarefa_id', ${outra})`);
      await copia("trabalhadores_selecao", `jsonb_build_object('id', gen_random_uuid(), 'tarefa_id', ${outra})`);
      expect(await valor<number>("select count(*)::int from public.trabalhadores_selecao where organization_id = $1", [e.org])).toBe(200 * 650);

      const inicio = performance.now();
      const ctx = await analisar(e, dia(11, "11"), { ...continua, ...diaria(11) });
      const { conversas, cobertura } = await conversasProximas(ctx, { limite: 20 });
      expect(performance.now() - inicio).toBeLessThan(20_000);
      expect(cobertura.no_periodo).toBe(650);
      const resto = performance.now();
      for (const c of conversas) await lerTudo(ctx, c.conversation_id);
      await entregarAnalise(ctx, analise());
      const seguinte = await analisar(e, dia(12, "11"), { ...continua, ...diaria(12) });
      expect((await conversasProximas(seguinte, { limite: 20 })).cobertura.no_periodo).toBe(630);
      expect(performance.now() - resto).toBeLessThan(20_000);
      // Quase todo o tempo é gravar as 130 mil linhas do cenário (na bancada, 7 a 8 s de 9); o do produto tem os dois tetos acima.
      // No Postgres 17, a entrega já travou aqui: a conferência do texto refazia uma função a cada linha examinada (9857).
    }, 120_000);

    it("a sobra mais antiga só é guardada quando começa antes das mais novas", () => {
      const guardadas = new Map<string, Sobra[]>();
      const sobra = (conversation_id: string, desde: number, corte: number): Sobra => ({ conversation_id, desde: dia(desde), corte: dia(corte) });
      const daMaisNova = [sobra("a", 8, 15), sobra("a", 8, 14), sobra("b", 9, 14), sobra("a", 10, 13), sobra("a", 6, 12), sobra("a", 7, 11)];
      for (const s of daMaisNova) guardarSobra(guardadas, s);
      expect([...guardadas.values()].flat()).toEqual([daMaisNova[0], daMaisNova[4], daMaisNova[2]]);
    });

    it("mensagem demais para conferir: volta o que vem depois da última conferida", async () => {
      const e = await abrirEmpresa();
      await encher(e, 2, dia(9, "10"), 800);
      const conversas = (await linhas<{ id: string }>("select id from public.conversations where organization_id = $1 order by id", [e.org])).map((l) => l.id);
      const leitor = { coluna: "trabalhador_id", id: e.trabalhador } as const;
      await rodada(e, dia(11, "14"), true, { modo_de_leitura: "completa", ...periodoDe(9, 10) });
      const sobras = conversas.map((conversation_id) => ({ conversation_id, desde: dia(9), corte: dia(11) }));
      // Uma página só: as mil primeiras, das duas misturadas. A completa leu seiscentas de cada, e essas passam delas.
      const falta = await aindaSemLer(db, e.org, leitor, sobras, 1);
      const conferidas = await Promise.all(conversas.map((c) =>
        valor<number>("select count(*)::int from public.messages where conversation_id = $1 and created_at <= $2", [c, falta.get(c)!])));
      expect(conferidas.reduce((a, b) => a + b)).toBe(1000);
    }, 60_000);
  });

  it("rodada que não entregou não avança o marco", async () => {
    const e = await abrirEmpresa();
    const m = await falar(e, await pessoa(e.org), "2026-03-19T12:00:00Z");
    expect(await rodada(e, "2026-03-19T13:00:00Z", false)).toEqual([m]);
    expect(await rodada(e, "2026-03-19T14:00:00Z")).toEqual([m]);
    expect(await rodada(e, "2026-03-19T15:00:00Z")).toEqual([]);
  });
});

describe("receber a análise", () => {
  async function lida() {
    const e = await abrirEmpresa();
    const p = await pessoa(e.org);
    const pergunta = await falar(e, p, "2026-03-12T12:00:00Z", { body: "Custa 300 reais?" });
    const resposta = await responder(e, p, "2026-03-12T12:05:00Z", { body: "Vou ver." });
    const ctx = await analisar(e, AGORA, completa);
    await conversasProximas(ctx, { limite: 5 });
    await lerTudo(ctx, p.conversa);
    const prova = (message_id: string) => ({ conversation_id: p.conversa, message_id });
    return { e, p, ctx, pergunta, resposta, prova };
  }

  it("recusa prova de mensagem que não foi lida, de outra conversa ou de outra empresa", async () => {
    const { e, p, ctx, pergunta, prova } = await lida();
    const outra = await abrirEmpresa();
    const alheia = await pessoa(outra.org);
    const naoLida = await pessoa(e.org);
    const foraDoTrecho = await falar(e, p, "2026-03-12T13:00:00Z");
    const casos = [
      prova(foraDoTrecho),
      { conversation_id: naoLida.conversa, message_id: await falar(e, naoLida, DENTRO) },
      { conversation_id: naoLida.conversa, message_id: pergunta },
      { conversation_id: alheia.conversa, message_id: await falar(outra, alheia, DENTRO) },
    ];
    for (const caso of casos) {
      expect(await recusa(entregarAnalise(ctx, analise([achado([prova(pergunta), caso])])))).toMatch(/analise_recusada: achado 1: a mensagem citada não foi lida/);
    }
    expect(await recusa(entregarAnalise(ctx, analise([achado([])])))).toMatch(/cite ao menos uma mensagem/);
    expect(await linhas("select 1 from public.trabalhadores_relatorios where organization_id = $1", [e.org])).toEqual([]);
  });

  it("número só entra por retrato do servidor ou pela fala citada", async () => {
    const { e, ctx, pergunta, prova } = await lida();
    const com = (resumo: string, explicacao = "Sem número.") =>
      entregarAnalise(ctx, analise([achado([prova(pergunta)], { explicacao })], { resumo }));
    for (const texto of ["Foram 12 clientes.", "A maioria reclamou.", "Caiu 30%.", "Subiu {{metrica:00000000-0000-4000-8000-000000000001}}."]) {
      expect(await recusa(com(texto))).toMatch(/^analise_recusada/);
    }
    expect(await recusa(com("Certo.", "Custa 400 reais."))).toMatch(/número só pode vir/);
    expect(await recusa(com("Ligue para (32) 99999-0000."))).toMatch(/tire telefone/);
    const retrato = await medir(ctx, { metrica: "atendimentos" });
    const vazio = await medir(ctx, { metrica: "taxa_de_fechamento" });
    const r = await com(`Houve {{metrica:${retrato.id}}} conversa; fechamento {{metrica:${vazio.id}}}.`, "Perguntou se custa 300 reais.");
    const vista = await lerAnalise(db, e.org, e.autor, r.analise_id);
    expect(vista!.resumo).toBe("Houve 1 conversa; fechamento não medido.");
    expect(vista!.metricas.map((m) => [m.metrica, m.valor])).toEqual([["atendimentos", 1], ["taxa_de_fechamento", null]]);
  });

  it("a segunda conferência desmente o achado que o banco contradiz", async () => {
    const { e, p, ctx, pergunta, resposta, prova } = await lida();
    const tenta = (categoria: AnaliseEnviada["achados"][number]["categoria"], ...ids: string[]) =>
      recusa(entregarAnalise(ctx, analise([achado(ids.map(prova), { categoria })])));
    expect(await tenta("pergunta_sem_resposta", pergunta)).toContain(resposta);
    expect(await tenta("cliente_esperando", resposta)).toMatch(/cite a mensagem do cliente/);
    expect(await tenta("resposta_fora_do_ensinado", pergunta)).toMatch(/cite a resposta da IA/);
    expect(await tenta("transferencia_evitavel", pergunta)).toMatch(/não foi passada/);
    const tarefa = await gravar("crm_tasks", { organization_id: e.org, title: "Ligar", contact_id: p.contato });
    expect(await tenta("sem_proximo_passo", pergunta)).toMatch(/já existe tarefa/);
    await pool.query("update public.crm_tasks set status = 'done' where id = $1", [tarefa]);
    expect(await tenta("sem_proximo_passo", pergunta)).toBe("passou");
  });

  it("resposta dada depois do fim do período desmente o achado, sem ser oferecida como prova", async () => {
    const e = await abrirEmpresa();
    const [p, q] = [await pessoa(e.org), await pessoa(e.org)];
    const pergunta = await falar(e, p, "2026-03-20T02:55:00Z");
    const resposta = await responder(e, p, "2026-03-20T03:05:00Z");
    const outra = await falar(e, q, "2026-03-20T02:55:00Z");
    // Ainda não saiu: não conta como resposta.
    await responder(e, q, "2026-03-20T03:05:00Z", { status: "failed" });
    const ctx = await analisar(e, AGORA, completa);
    await conversasProximas(ctx, { limite: 5 });
    for (const x of [p, q]) await lerTudo(ctx, x.conversa);
    const tenta = (categoria: AnaliseEnviada["achados"][number]["categoria"], conversation_id: string, message_id: string) =>
      recusa(entregarAnalise(ctx, analise([achado([{ conversation_id, message_id }], { categoria })])));
    for (const categoria of ["pergunta_sem_resposta", "cliente_esperando"] as const) {
      const dito = await tenta(categoria, p.conversa, pergunta);
      expect(dito).toMatch(/houve resposta depois do período desta análise; retire o achado/);
      expect(dito).not.toContain(resposta);
    }
    // Respondida depois de a análise começar, também conta.
    const tardia = await responder(e, q, "2026-03-20T16:00:00Z");
    expect(await tenta("cliente_esperando", q.conversa, outra)).toMatch(/depois do período/);
    await semGatilhos("update public.contacts set is_personal = true where id = $1", [q.contato]);
    expect(await tenta("cliente_esperando", q.conversa, outra)).toMatch(/^cliente_saiu/);
    await semGatilhos("update public.contacts set is_personal = false where id = $1", [q.contato]);
    await pool.query("delete from public.messages where id = $1", [tardia]);
    expect(await tenta("cliente_esperando", q.conversa, outra)).toBe("passou");
  });

  it("sem próximo passo usa a régua do número oficial, mais a tarefa ligada só ao cliente", async () => {
    const { e, p, ctx, pergunta, prova } = await lida();
    const tenta = () => recusa(entregarAnalise(ctx, analise([achado([prova(pergunta)], { categoria: "sem_proximo_passo" })])));
    const numero = async () => (await medir(ctx, { metrica: "negocios_sem_proximo_passo" })).valor;
    const desfazer = (tabela: string, id: string) => pool.query(`delete from public.${tabela} where id = $1`, [id]);

    await gravar("crm_tasks", { organization_id: e.org, title: "Ligar", lead_id: p.negocio });
    expect([await numero(), await tenta()]).toEqual([0, expect.stringMatching(/retire o achado/)]);
    // Um segundo negócio aberto do mesmo cliente, este sem nada marcado.
    await pool.query(
      `insert into public.crm_leads (organization_id, pipeline_id, stage_id, contact_id, title)
       select organization_id, pipeline_id, stage_id, contact_id, 'Segundo negócio' from public.crm_leads where id = $1`, [p.negocio]);
    const horario = await gravar("calendar_appointments", {
      organization_id: e.org, contact_id: p.contato, owner_user_id: e.autor, title: "Visita", starts_at: "2026-03-21T12:00:00Z", ends_at: "2026-03-21T13:00:00Z",
    });
    expect([await numero(), await tenta()]).toEqual([0, expect.stringMatching(/retire o achado/)]);
    await desfazer("calendar_appointments", horario);

    const [fluxo, versao] = [await gravar("followup_flow_pointers", { organization_id: e.org, name: "Retorno" }), await gravar("followup_flow_versions", { organization_id: e.org, graph: "{}" })];
    const inscricao = await gravar("followup_enrollments", {
      organization_id: e.org, pointer_id: fluxo, version_id: versao, contact_id: p.contato, current_node_id: "n", status: "active",
    });
    expect([await numero(), await tenta()]).toEqual([0, expect.stringMatching(/retire o achado/)]);
    await desfazer("followup_enrollments", inscricao);

    const doCliente = await gravar("crm_tasks", { organization_id: e.org, title: "Ligar", contact_id: p.contato });
    expect(await tenta()).toMatch(/retire o achado/);
    await desfazer("crm_tasks", doCliente);
    // O número conta o segundo negócio, e o achado sobre ele passa.
    expect([await numero(), await tenta()]).toEqual([1, "passou"]);
  });

  it("cliente lido que saiu do cadastro derruba a entrega, mesmo sem ser citado", async () => {
    const { e, p, pergunta, prova } = await lida();
    const outro = await pessoa(e.org);
    await falar(e, outro, DENTRO);
    const nova = await analisar(e, AGORA, completa);
    await conversasProximas(nova, { limite: 5 });
    for (const c of [p, outro]) await lerTudo(nova, c.conversa);
    await semGatilhos("update public.contacts set is_personal = true where id = $1", [outro.contato]);
    expect(await recusa(entregarAnalise(nova, analise([achado([prova(pergunta)])])))).toMatch(/^cliente_saiu/);
    expect(await valor("select count(*)::int from public.trabalhadores_relatorios where execucao_id = $1", [nova.execucaoId])).toBe(0);
  });

  it("citar também a resposta que não resolve vale; repetir a entrega não duplica", async () => {
    const { e, ctx, pergunta, resposta, prova } = await lida();
    const enviada = analise([achado([prova(pergunta), prova(resposta)], { categoria: "pergunta_sem_resposta" })]);
    const [um, dois] = [await entregarAnalise(ctx, enviada), await entregarAnalise(ctx, enviada)];
    expect(dois).toEqual(um);
    expect(await valor("select count(*)::int from public.trabalhadores_entregas where organization_id = $1", [e.org])).toBe(1);
  });

  describe("queda no meio da gravação", () => {
    /** O processo cai ao gravar a linha `n` de `tabela`: dali em diante nada mais chega ao banco, nem o desfazer. */
    const queCai = (tabela: string, n: number): typeof db => {
      let [vistas, caiu] = [0, false];
      const cair = () => {
        caiu = true;
        throw new Error("queda fictícia");
      };
      return new Proxy(db, {
        get: (alvo, nome) =>
          nome !== "from"
            ? Reflect.get(alvo, nome)
            : (t: string) => {
                if (caiu) cair();
                const q = alvo.from(t);
                if (t !== tabela) return q;
                const inserir = q.insert.bind(q) as (...a: unknown[]) => unknown;
                return Object.assign(q, { insert: (...a: unknown[]) => ((vistas += 1) === n ? cair() : inserir(...a)) });
              },
      });
    };
    const rodando = async (ctx: CtxDaExecucao) => {
      await semGatilhos(
        "update public.trabalhadores_execucoes set situacao = 'rodando', posse_id = gen_random_uuid(), iniciada_em = now(), prazo_em = now() + interval '20 minutes' where id = $1",
        [ctx.execucaoId]);
      await semGatilhos("update public.trabalhadores_tarefas set situacao = 'em_execucao' where id = $1", [ctx.tarefaId]);
      return (await linhas<Trabalho>("select id as execucao_id, posse_id from public.trabalhadores_execucoes where id = $1", [ctx.execucaoId]))[0]!;
    };

    it.each([
      ["depois do relatório", "trabalhadores_achados", 1, 0],
      ["depois do primeiro achado", "trabalhadores_achados", 2, 1],
      ["antes da entrega", "trabalhadores_entregas", 1, 2],
    ])("%s: fica sem entrega, não aparece como pronta, e a nova tentativa entrega", async (_nome, tabela, n, gravados) => {
      const { e, ctx, pergunta, prova } = await lida();
      const enviada = analise([achado([prova(pergunta)]), achado([prova(pergunta)], { titulo: "Outro título" })]);
      const t = await rodando(ctx);
      await expect(entregarAnalise({ ...ctx, admin: queCai(tabela, n) }, enviada)).rejects.toThrow("queda fictícia");
      // Controle: a sobra está mesmo lá.
      const sobra = await valor<string>("select id from public.trabalhadores_relatorios where execucao_id = $1", [ctx.execucaoId]);
      expect(await valor("select count(*)::int from public.trabalhadores_achados where relatorio_id = $1", [sobra])).toBe(gravados);
      expect(await encerrar(t)).toBe("falhou");
      expect(await tarefa(ctx.tarefaId)).toBe("falhou/sem_entrega");
      expect(await lerAnalise(db, e.org, e.autor, sobra)).toBeNull();

      await mudar(e, ctx.tarefaId, "retomar");
      const nova = await executar(e, ctx.tarefaId, AGORA);
      const outra = await rodando(nova);
      const { analise_id, achados } = await entregarAnalise(nova, enviada);
      expect([achados, await encerrar(outra), await tarefa(ctx.tarefaId)]).toEqual([2, "concluida", "concluida"]);
      expect((await lerAnalise(db, e.org, e.autor, analise_id))!.achados).toHaveLength(2);
    });

    /** A execução encerra com a análise no caminho: tudo já foi conferido e falta só a entrega. */
    const encerraAntesDaEntrega = (acabar: () => Promise<unknown>): typeof db =>
      new Proxy(db, {
        get: (alvo, nome) =>
          nome !== "from"
            ? Reflect.get(alvo, nome)
            : (t: string) => {
                const q = alvo.from(t);
                if (t !== "trabalhadores_entregas") return q;
                const inserir = q.insert.bind(q) as (...a: unknown[]) => PromiseLike<unknown>;
                return Object.assign(q, { insert: (...a: unknown[]) => acabar().then(() => inserir(...a)) });
              },
      });

    it.each([
      ["falhou", "falhou/erro_do_programa", async (_e: Empresa, t: Trabalho) => void (await encerrar(t, "erro_do_programa"))],
      ["cancelada", "cancelada/cancelada_pela_pessoa", async (e: Empresa, t: Trabalho, id: string) => {
        await mudar(e, id, "cancelar");
        await encerrar(t);
      }],
      ["cancelada, com a execução ainda parando", "cancelada/cancelada_pela_pessoa", (e: Empresa, _t: Trabalho, id: string) => mudar(e, id, "cancelar")],
    ])("a entrega que chega depois de a tarefa ficar %s é recusada, e nada aparece como pronto", async (_nome, fim, acabar) => {
      const { e, ctx, pergunta, prova } = await lida();
      const t = await rodando(ctx);
      const admin = encerraAntesDaEntrega(() => acabar(e, t, ctx.tarefaId));
      const resposta = await recusa(entregarAnalise({ ...ctx, admin }, analise([achado([prova(pergunta)])])));
      const ficou = (tabela: string) => valor(`select count(*)::int from public.${tabela} where execucao_id = $1`, [ctx.execucaoId]);
      const marcos = await valor("select count(*)::int from public.trabalhadores_marcos where organization_id = $1", [e.org]);
      const relatorio = await valor<string | undefined>("select id from public.trabalhadores_relatorios where execucao_id = $1", [ctx.execucaoId]);
      const pronta = relatorio !== undefined && (await lerAnalise(db, e.org, e.autor, relatorio)) !== null;
      expect({ tarefa: await tarefa(ctx.tarefaId), entregas: await ficou("trabalhadores_entregas"), pronta, marcos }).toEqual({ tarefa: fim, entregas: 0, pronta: false, marcos: 0 });
      expect(await ficou("trabalhadores_relatorios")).toBe(0);
      expect(resposta).toBe("execucao_encerrada: Esta execução já terminou. Encerre.");
      // A entrega em texto passa pela mesma porta.
      expect(await erro(entregar({ ...t, organization_id: e.org, tarefa_id: ctx.tarefaId }))).toBe("trabalhadores_execucao_encerrada");
      // A que ainda estava parando solta a vaga, e a tarefa fica como a pessoa deixou.
      await encerrar(t);
      expect(await tarefa(ctx.tarefaId)).toBe(fim);
    });

    it("pausada com a execução ainda parando, a entrega entra e o marco anda", async () => {
      const { e, ctx, pergunta, prova } = await lida();
      const t = await rodando(ctx);
      const admin = encerraAntesDaEntrega(() => mudar(e, ctx.tarefaId, "pausar"));
      await entregarAnalise({ ...ctx, admin }, analise([achado([prova(pergunta)])]));
      expect(await valor("select situacao from public.trabalhadores_execucoes where id = $1", [ctx.execucaoId])).toBe("parando");
      const quantos = (tabela: string) => valor<number>(`select count(*)::int from public.${tabela} where organization_id = $1`, [e.org]);
      expect([await quantos("trabalhadores_entregas"), await quantos("trabalhadores_marcos")]).toEqual([1, 1]);
      await encerrar(t);
      expect(await tarefa(ctx.tarefaId)).toBe("pausada");
    });
  });

  it("versão do agente vem do registro de envio; sem registro ou com duas, fica desconhecida", async () => {
    const { e, p, ctx, resposta, prova } = await lida();
    const outraFala = await responder(e, p, "2026-03-12T12:06:00Z", { body: "Outra fala." });
    await lerConversa(ctx, { conversation_id: p.conversa, do_inicio: true });
    const { versao } = await publicarVersao(e, "2026-03-01T12:00:00Z");
    const ligar = async (mensagem: string, versaoId: string) => {
      const job = await valor<string>("select gen_random_uuid()");
      await pool.query(
        "insert into public.agent_turn_traces (organization_id, job_id, conversation_id, agent_version_id, status) values ($1, $2, $3, $4, 'completed')",
        [e.org, job, p.conversa, versaoId],
      );
      await enviar(e.org, job, mensagem);
    };
    await ligar(resposta, versao);
    const versoes = async (mensagens: string[]) => {
      const nova = await executar(e, ctx.tarefaId, AGORA);
      await lerConversa(nova, { conversation_id: p.conversa, do_inicio: true });
      const r = await entregarAnalise(nova, analise([achado(mensagens.map(prova), { categoria: "resposta_fora_do_ensinado" })]));
      return valor("select versao_do_agente from public.trabalhadores_achados where relatorio_id = $1", [r.analise_id]);
    };
    expect(await versoes([resposta])).toBe(versao);
    const naTela = async () => {
      const id = await valor<string>("select id from public.trabalhadores_relatorios where organization_id = $1 order by created_at desc limit 1", [e.org]);
      return (await lerAnalise(db, e.org, e.autor, id))!.achados[0]!.versao_do_agente;
    };
    expect(await naTela()).toMatchObject({ situacao: "conhecida", id: versao, numero: 1 });
    expect(await versoes([outraFala])).toBeNull();
    expect(await naTela()).toEqual({ situacao: "desconhecida" });
    // Ligada a uma versão que não existe mais: desconhecida, e a análise entra mesmo assim.
    await ligar(outraFala, "10000000-0000-4000-8000-000000000001");
    expect(await versoes([outraFala])).toBeNull();
    expect(await versoes([resposta, outraFala])).toBeNull();
  });
});

/** `send_ledger` tem ligações com a fila de envio que não importam aqui: uma conexão só, sem elas. */
async function enviar(org: string, job: string, mensagem: string) {
  const c = await pool.connect();
  try {
    await c.query("set session_replication_role = replica");
    const obrigatorias = await c.query<{ column_name: string; data_type: string }>(
      `select column_name, data_type from information_schema.columns where table_schema = 'public' and table_name = 'send_ledger'
        and is_nullable = 'NO' and column_default is null and column_name not in ('organization_id', 'job_id', 'crm_message_id')`,
    );
    const valorDe = (tipo: string) => (tipo === "uuid" ? "gen_random_uuid()" : /int/.test(tipo) ? "1" : "'accepted'");
    const extras = obrigatorias.rows.map((r) => [r.column_name, valorDe(r.data_type)] as const);
    await c.query(
      `insert into public.send_ledger (organization_id, job_id, crm_message_id${extras.map(([n]) => `, ${n}`).join("")})
       values ($1, $2, $3${extras.map(([, v]) => `, ${v}`).join("")})`,
      [org, job, mensagem],
    );
  } finally {
    await c.query("set session_replication_role = origin");
    c.release();
  }
}

describe("ver e agir", () => {
  async function entregue() {
    const e = await abrirEmpresa();
    const p = await pessoa(e.org);
    const m = await falar(e, p, DENTRO, { body: "Vocês entregam?" });
    const ctx = await analisar(e, AGORA, completa);
    await conversasProximas(ctx, { limite: 5 });
    await lerTudo(ctx, p.conversa);
    const { analise_id } = await entregarAnalise(ctx, analise([achado([{ conversation_id: p.conversa, message_id: m }])]));
    const ver = async (userId = e.autor) => (await lerAnalise(db, e.org, userId, analise_id))!;
    return { e, p, m, ctx, analise_id, ver, id: (await ver()).achados[0]!.id };
  }

  it("mostra a prova à empresa certa e a esconde quando o contato vira pessoal", async () => {
    const { e, p, m, analise_id, ver } = await entregue();
    const outra = await abrirEmpresa();
    expect((await ver()).achados[0]!.provas).toMatchObject([
      { conversation_id: p.conversa, contato: "Contato fictício", mensagens: [{ message_id: m, de: "cliente", texto: "Vocês entregam?", sustenta: true }] },
    ]);
    expect(await lerAnalise(db, outra.org, outra.autor, analise_id)).toBeNull();
    expect(await listarConversas(db, outra.org, analise_id, {})).toBeNull();
    expect((await listarConversas(db, e.org, analise_id, {}))!.data)
      .toMatchObject([{ conversation_id: p.conversa, situacao: "inteira", mensagens_lidas: 1 }]);
    await pool.query("update public.contacts set is_personal = true where id = $1", [p.contato]);
    const depois = (await ver()).achados[0]!;
    expect([depois.provas, depois.titulo, depois.texto]).toEqual([[], null, null]);
  });

  it("análise da primeira versão do módulo: os anexos ficam como não contados", async () => {
    const { analise_id, ver } = await entregue();
    expect((await ver()).cobertura.anexos_nao_lidos).toBe(0);
    await semGatilhos("update public.trabalhadores_relatorios set cobertura = null where id = $1", [analise_id]);
    expect((await ver()).cobertura).toMatchObject({ no_periodo: 1, inteiras: 1, anexos_nao_lidos: null });
  });

  it("a da primeira versão, concluída sem entrega gravada, continua aberta a quem a tinha", async () => {
    const { ctx, analise_id, ver } = await entregue();
    await pool.query("delete from public.trabalhadores_entregas where ref_id = $1", [analise_id]);
    await semGatilhos("update public.trabalhadores_execucoes set situacao = 'concluida' where id = $1", [ctx.execucaoId]);
    expect(await ver()).toMatchObject({ id: analise_id, titulo: null, achados: [{}] });
  });

  it("cada pessoa responde por si; a tarefa nasce uma vez, mesmo com dois cliques", async () => {
    const { e, p, ver, id } = await entregue();
    const colega = await membro(e.org);
    const quem = { admin: db, orgId: e.org, autor: e.autor, requestId: "r" };
    await contratar(e.org, { nome: "Bia", funcoes: ["treinador"] });
    await agirNoAchado(quem, id, { acao: "confere", confere: false, texto: "Não é isso." });
    expect((await ver()).achados[0]).toMatchObject({ confere: false, correcao: "Não é isso." });
    expect((await ver(colega)).achados[0]).toMatchObject({ confere: null, correcao: null });
    await agirNoAchado(quem, id, { acao: "ignorar", texto: "Já sei." });
    expect((await ver()).achados[0]).toMatchObject({ situacao: "ignorado", motivo_ignorado: "Já sei." });
    expect(await agirNoAchado(quem, id, { acao: "resolver" })).toEqual({ id, situacao: "resolvido", tarefa_id: null });
    expect((await ver()).achados[0]).toMatchObject({ situacao: "resolvido", motivo_ignorado: null });

    const [um, dois] = await Promise.all([1, 2].map(() => agirNoAchado(quem, id, { acao: "preparar_correcao" })));
    expect(um!.tarefa_id).toBe(dois!.tarefa_id);
    expect(await linhas("select tipo, origem from public.trabalhadores_tarefas where origem_id = $1 and situacao <> 'cancelada'", [id]))
      .toEqual([{ tipo: "preparar", origem: "achado" }]);
    expect(await linhas("select tipo, alvo_id from public.trabalhadores_vinculos where tarefa_id = $1", [um!.tarefa_id]))
      .toEqual([{ tipo: "conversa", alvo_id: p.conversa }]);
    const outra = await abrirEmpresa();
    expect(await agirNoAchado({ admin: db, orgId: outra.org, autor: outra.autor, requestId: "r" }, id, { acao: "monitorar" })).toBeNull();
  });

  it("a tarefa do achado vai para o trabalhador escolhido, e o de outra empresa não serve", async () => {
    const { e, id } = await entregue();
    const bia = await contratar(e.org, { nome: "Bia" });
    const quem = { admin: db, orgId: e.org, autor: e.autor, requestId: "r" };
    const outra = await abrirEmpresa();
    expect(await recusa(agirNoAchado(quem, id, { acao: "criar_tarefa", trabalhador_id: outra.trabalhador }))).toMatch(/^trabalhador_indisponivel/);
    const { tarefa_id } = (await agirNoAchado(quem, id, { acao: "criar_tarefa", trabalhador_id: bia }))!;
    expect(await valor("select trabalhador_id from public.trabalhadores_tarefas where id = $1", [tarefa_id])).toBe(bia);
  });

  it("para uma pessoa da equipe vira uma tarefa comum, uma só, sem o texto do achado", async () => {
    const { e, p, id, analise_id, ver } = await entregue();
    const quem = { admin: bancoDasOperacoes(pool), orgId: e.org, autor: e.autor, requestId: "r" };
    const [colega, outra] = [await membro(e.org, "agent"), await abrirEmpresa()];
    for (const de_fora of [outra.autor, await membro(e.org, "viewer")]) {
      expect(await recusa(agirNoAchado(quem, id, { acao: "criar_tarefa", responsavel_id: de_fora }))).toMatch(/^responsavel_fora/);
    }
    expect((await ver()).achados[0]!.tarefa_da_equipe_id).toBeNull();
    const cliques = await Promise.all([1, 2].map(() => agirNoAchado(quem, id, { acao: "criar_tarefa", responsavel_id: colega })));
    const tarefas = await linhas<Record<string, unknown>>("select id, title, description, assigned_to, created_by, contact_id from public.crm_tasks where organization_id = $1", [e.org]);
    expect(tarefas).toEqual([
      { id: cliques[0]!.tarefa_da_equipe_id, title: "Resolver: oportunidade", description: expect.stringContaining(analise_id), assigned_to: colega, created_by: e.autor, contact_id: p.contato },
    ]);
    expect(cliques[1]!.tarefa_da_equipe_id).toBe(tarefas[0]!.id);
    // Para outra pessoa nada nasce, e a resposta diz isso em vez de "criada".
    expect(await recusa(agirNoAchado(quem, id, { acao: "criar_tarefa", responsavel_id: e.autor }))).toMatch(/^achado_ja_entregue/);
    expect(await linhas("select assigned_to from public.crm_tasks where organization_id = $1", [e.org])).toEqual([{ assigned_to: colega }]);
    expect(JSON.stringify(tarefas)).not.toMatch(/entrega em casa|Vocês entregam/);
    expect((await ver()).achados[0]).toMatchObject({ tarefa_da_equipe_id: tarefas[0]!.id, tarefa_id: null });
  });

  it("contato que virou pessoal não vai na tarefa da equipe, e achado apagado não dá tarefa a ninguém", async () => {
    const { e, p, id } = await entregue();
    const quem = { admin: bancoDasOperacoes(pool), orgId: e.org, autor: e.autor, requestId: "r" };
    await pool.query("update public.trabalhadores_achados set titulo = '[redigido]', explicacao = '[redigido]', redigido_em = now() where id = $1", [id]);
    expect(await recusa(agirNoAchado(quem, id, { acao: "criar_tarefa", responsavel_id: e.autor }))).toMatch(/^achado_redigido/);
    const outro = await entregue();
    await semGatilhos("update public.contacts set is_personal = true where id = $1", [outro.p.contato]);
    await agirNoAchado({ ...quem, orgId: outro.e.org, autor: outro.e.autor }, outro.id, { acao: "criar_tarefa", responsavel_id: outro.e.autor });
    expect(await linhas("select organization_id, contact_id from public.crm_tasks where organization_id = any($1)", [[e.org, outro.e.org]]))
      .toEqual([{ organization_id: outro.e.org, contact_id: null }]);
    expect(p.contato).not.toBe(outro.p.contato);
  });

  it("achado apagado não vira tarefa; apagado enquanto ela nascia, a tarefa é cancelada sem texto", async () => {
    const { e, id } = await entregue();
    await contratar(e.org, { nome: "Bia", funcoes: ["treinador"] });
    const apagar = () =>
      pool.query("update public.trabalhadores_achados set titulo = '[redigido]', explicacao = '[redigido]', redigido_em = now() where id = $1", [id]);
    // Apaga depois de a tarefa ser criada e antes de ela ser ligada ao achado.
    const noMeio = {
      from: db.from.bind(db),
      rpc: async (nome: string, args: Record<string, unknown>) => {
        const r = await db.rpc(nome, args);
        if (nome === "fn_trabalhadores_criar_tarefa") await apagar();
        return r;
      },
    } as unknown as typeof db;
    const corrigir = (admin: typeof db) =>
      recusa(agirNoAchado({ admin, orgId: e.org, autor: e.autor, requestId: "r" }, id, { acao: "preparar_correcao", texto: "Fale com a Ana." }));
    const tarefas = () => linhas("select situacao, titulo, pedido from public.trabalhadores_tarefas where origem_id = $1", [id]);
    expect(await corrigir(noMeio)).toMatch(/^achado_redigido/);
    expect(await tarefas()).toEqual([{ situacao: "cancelada", titulo: "[redigido]", pedido: "[redigido]" }]);
    expect(await corrigir(db)).toMatch(/^achado_redigido/);
    expect(await tarefas()).toHaveLength(1);
    expect(await valor("select tarefa_id from public.trabalhadores_achados where id = $1", [id])).toBeNull();
  });

  describe("o que a equipe respondeu volta às próximas análises", () => {
    type Entregue = Awaited<ReturnType<typeof entregue>>;
    const quem = ({ e }: Entregue, autor = e.autor) => ({ admin: db, orgId: e.org, autor, requestId: "r" });
    const naoConfere = (c: Entregue, texto = "Entregamos sim, está no site.") => agirNoAchado(quem(c), c.id, { acao: "confere", confere: false, texto });
    const monitorar = (c: Entregue, id = c.id) => agirNoAchado(quem(c), id, { acao: "monitorar" });
    const situacao = (id: string) => valor<string>("select situacao from public.trabalhadores_achados where id = $1", [id]);
    /** Outra tarefa da mesma empresa, com a seleção feita e, se `ler`, tudo lido. */
    async function seguinte({ e }: Pick<Entregue, "e">, dados: Record<string, unknown> = {}, ler = true, agora = AGORA) {
      const ctx = await analisar(e, agora, { ...completa, ...dados });
      const lote = await conversasProximas(ctx, { limite: 20 });
      if (ler) for (const c of lote.conversas) await lerTudo(ctx, c.conversation_id);
      return { ctx, lote };
    }
    const recebidos = async (c: Pick<Entregue, "e">, dados: Record<string, unknown> = {}) => (await seguinte(c, dados, false)).lote.recusados.map((r) => r.id);

    it("a correção chega com o motivo e as provas antigas, sem mexer na cobertura nem virar leitura", async () => {
      const c = await entregue();
      const antes = (await seguinte(c, {}, false)).lote;
      expect([antes.recusados, antes.monitorados]).toEqual([[], []]);
      await naoConfere(c);
      const { ctx, lote } = await seguinte(c, {}, false);
      expect(lote.recusados).toEqual([{
        id: c.id, categoria: "oportunidade", titulo: "Clientes querem entrega", explicacao: "Pediram entrega em casa.",
        motivo: "Entregamos sim, está no site.", mensagens: [c.m],
      }]);
      expect(lote.cobertura).toEqual(antes.cobertura);
      expect(await linhas("select conversation_id, inteira, mensagens, primeira_id, ultima_id from public.trabalhadores_leituras where execucao_id = $1", [ctx.execucaoId]))
        .toEqual([{ conversation_id: c.p.conversa, inteira: false, mensagens: 0, primeira_id: null, ultima_id: null }]);
      const citar = () => recusa(entregarAnalise(ctx, analise([achado([{ conversation_id: c.p.conversa, message_id: c.m }])])));
      expect(await citar()).toMatch(/não foi lida nesta tarefa/);
      // Antes de ler, repetir a chamada traz de novo, sem duplicar o registro. Depois, só na execução seguinte.
      const vem = async (x: CtxDaExecucao) => (await conversasProximas(x, { limite: 5 })).recusados.length;
      expect(await vem(ctx)).toBe(1);
      await lerTudo(ctx, c.p.conversa);
      expect(await vem(ctx)).toBe(0);
      expect(await calcularCobertura(db, c.e.org, ctx.tarefaId)).toMatchObject({ inteiras: 1, parciais: 0, nao_lidas: 0 });
      expect(await citar()).toBe("passou");
      expect(await vem(await executar(c.e, ctx.tarefaId, AGORA))).toBe(1);
    });

    it("explicação e motivo longos chegam cortados, e só as dez correções mais novas", async () => {
      const c = await entregue();
      await naoConfere(c, "x".repeat(900));
      expect((await seguinte(c, {}, false)).lote.recusados[0]!.motivo).toBe(`${"x".repeat(400)}…`);
      // As provas mais novas, e só cinco.
      const falas: string[] = [];
      for (let d = 13; d <= 18; d += 1) {
        falas.unshift(await falar(c.e, c.p, `2026-03-${d}T12:00:00Z`));
        await semGatilhos("insert into public.trabalhadores_provas (organization_id, achado_id, conversation_id, message_id) values ($1, $2, $3, $4)", [c.e.org, c.id, c.p.conversa, falas[0]]);
      }
      expect((await seguinte(c, {}, false)).lote.recusados[0]!.mensagens).toEqual(falas.slice(0, 5));
      const outros: string[] = [];
      for (let i = 2; i <= 12; i += 1) {
        const id = await gravar("trabalhadores_achados", { organization_id: c.e.org, relatorio_id: c.analise_id, ordem: i, categoria: "oportunidade", titulo: `Achado ${i}`, explicacao: "Fictício" });
        await semGatilhos("insert into public.trabalhadores_provas (organization_id, achado_id, conversation_id, message_id) values ($1, $2, $3, $4)", [c.e.org, id, c.p.conversa, c.m]);
        await naoConfere({ ...c, id });
        outros.unshift(id);
      }
      expect(await recebidos(c)).toEqual(outros.slice(0, 10));
    });

    it("não chega: de outra empresa, apagada, antiga demais, contestada ou de quem já a trata como problema", async () => {
      const c = await entregue();
      await naoConfere(c);
      const outra = await entregue();
      expect(await recebidos(outra)).toEqual([]);
      const com = async (sql: string, volta: string, valores: unknown[] = []) => {
        await semGatilhos(sql, [c.id, ...valores]);
        const ids = await recebidos(c);
        await semGatilhos(volta, [c.id]);
        return ids;
      };
      const correcao = (campos: string) => `update public.trabalhadores_correcoes set ${campos} where achado_id = $1`;
      const doAchado = (campos: string) => `update public.trabalhadores_achados set ${campos} where id = $1`;
      const dias = (n: number) => new Date(Date.parse(AGORA) - n * 86_400_000).toISOString();
      expect(await com(correcao("redigida_em = now()"), correcao("redigida_em = null"))).toEqual([]);
      expect(await com(doAchado("redigido_em = now()"), doAchado("redigido_em = null"))).toEqual([]);
      expect(await com(correcao("created_at = $2"), correcao("created_at = now()"), [dias(91)])).toEqual([]);
      expect(await com(correcao("created_at = $2"), correcao("created_at = now()"), [dias(89)])).toEqual([c.id]);
      for (const s of ["monitorando", "em_correcao"]) expect(await com(doAchado(`situacao = '${s}'`), doAchado("situacao = 'novo'"))).toEqual([]);
      expect(await recebidos(c)).toEqual([c.id]);
      // Quem muda de ideia hoje não herda a data da primeira resposta.
      await semGatilhos(correcao("created_at = $2"), [c.id, dias(91)]);
      await naoConfere(c);
      expect(await recebidos(c)).toEqual([c.id]);
      await agirNoAchado(quem(c, await membro(c.e.org)), c.id, { acao: "confere", confere: true });
      expect(await recebidos(c)).toEqual([]);
    });

    it("explicação com telefone ou e-mail é recusada, e a antiga que os tenha não chega", async () => {
      const c = await entregue();
      for (const texto of ["Fale com ana@exemplo.test", "O certo é (11) 90000-0000"]) {
        expect(await recusa(naoConfere(c, texto))).toMatch(/^dado_de_contato: Tire telefone, e-mail/);
        expect(await linhas("select 1 from public.trabalhadores_correcoes where achado_id = $1", [c.id])).toEqual([]);
      }
      await naoConfere(c, "Está em www.exemplo.test, e custa 300.");
      expect(await recebidos(c)).toEqual([c.id]);
      for (const texto of ["Fale com ana@exemplo.test", "O certo é (11) 90000-0000"]) {
        await semGatilhos("update public.trabalhadores_correcoes set texto = $2 where achado_id = $1", [c.id, texto]);
        expect(await recebidos(c)).toEqual([]);
      }
    });

    it("não chega de conversa que a tarefa não poderia ler", async () => {
      const c = await entregue();
      await naoConfere(c);
      const monitorado = await gravar("trabalhadores_achados", { organization_id: c.e.org, relatorio_id: c.analise_id, ordem: 2, categoria: "oportunidade", titulo: "Vigiar", explicacao: "Fictício", situacao: "monitorando" });
      await semGatilhos("insert into public.trabalhadores_provas (organization_id, achado_id, conversation_id, message_id) values ($1, $2, $3, $4)", [c.e.org, monitorado, c.p.conversa, c.m]);
      const outro = await pessoa(c.e.org);
      const vem = async (dados: Record<string, unknown>) => {
        const { lote } = await seguinte(c, dados, false);
        return [lote.recusados, lote.monitorados].map((l) => l.map((x) => x.id));
      };
      const [tudo, nada] = [[[c.id], [monitorado]], [[], []]];
      expect(await vem({ canal_id: c.p.canal })).toEqual(tudo);
      expect(await vem({ canal_id: outro.canal })).toEqual(nada);
      expect(await vem({ vinculos: [{ tipo: "contato", alvo_id: c.p.contato }] })).toEqual(tudo);
      expect(await vem({ vinculos: [{ tipo: "contato", alvo_id: outro.contato }] })).toEqual(nada);
      // Uma só das conversas citadas fora do alcance já segura o achado.
      for (const id of [c.id, monitorado]) {
        await semGatilhos("insert into public.trabalhadores_provas (organization_id, achado_id, conversation_id) values ($1, $2, $3)", [c.e.org, id, outro.conversa]);
      }
      expect(await vem({ canal_id: c.p.canal })).toEqual(nada);
      expect(await vem({})).toEqual(tudo);
      await semGatilhos("update public.contacts set is_personal = true where id = $1", [outro.contato]);
      expect(await vem({})).toEqual(nada);
    });

    it("quem recebeu o texto de um achado também o perde quando o cliente sai do cadastro", async () => {
      const c = await entregue();
      const [outro, fala] = [await pessoa(c.e.org), "2026-03-18T12:00:00Z"];
      await falar(c.e, outro, fala);
      const so18 = { periodo_inicio: "2026-03-18T03:00:00Z", periodo_fim: "2026-03-19T03:00:00Z" };
      const sem = await seguinte(c, so18);
      await naoConfere(c);
      const com = await seguinte(c, so18);
      expect((await naSelecao(com.ctx)).map((l) => l.conversation_id)).toEqual([outro.conversa]);
      for (const { ctx } of [sem, com]) await entregarAnalise(ctx, analise());
      await pool.query("update public.contacts set is_personal = true where id = $1", [c.p.contato]);
      const resumo = ({ ctx }: typeof sem) => valor("select redigido_em is not null from public.trabalhadores_relatorios where execucao_id = $1", [ctx.execucaoId]);
      expect([await resumo(sem), await resumo(com)]).toEqual([false, true]);
    });

    // A rotina do dia seguinte. A primeira análise foi até a meia-noite e escolheu as conversas às 11h57: o que chegou às 9h ela não leu.
    const DIA_SEGUINTE = "2026-03-21T15:00:00.000Z";
    const ate21 = { periodo_fim: "2026-03-21T03:00:00Z" };
    const MANHA = "2026-03-20T12:00:00Z";
    const noDiaSeguinte = (c: Pick<Entregue, "e">, dados: Record<string, unknown> = {}) => seguinte(c, { ...ate21, ...dados }, true, DIA_SEGUINTE);
    const voltou = (c: Entregue, mensagens: string[], mais: Partial<AnaliseEnviada> = {}, doAchado: Partial<AnaliseEnviada["achados"][number]> = {}) =>
      analise([achado(mensagens.map((message_id) => ({ conversation_id: c.p.conversa, message_id })), { monitorados_que_apareceram: [c.id], ...doAchado })], mais);
    const naoVoltou = (c: Entregue) => analise([], { monitorados_que_nao_apareceram: [c.id] });
    const ultima = async (c: Entregue) => (await c.ver()).achados[0]!.monitoramento!.ultima;
    /** Nenhuma mensagem nova foi lida: não cobra resposta, não aceita "de novo" e não grava "não apareceu". */
    async function naoAfirma(c: Entregue, { ctx }: Awaited<ReturnType<typeof seguinte>>, mensagens: string[]) {
      const antes = await ultima(c);
      if (mensagens.length > 0) expect(await recusa(entregarAnalise(ctx, voltou(c, mensagens)))).toMatch(/cite mensagem que chegou depois/);
      await entregarAnalise(ctx, naoVoltou(c));
      const outra = await executar(c.e, ctx.tarefaId, ctx.agora!().toISOString());
      expect(await recusa(entregarAnalise(outra, analise()))).toBe("passou");
      expect([await ultima(c), await situacao(c.id)]).toEqual([antes, "monitorando"]);
    }

    it("o monitorado que não apareceu: a entrega exige a resposta, e a tela diz em quantas conversas com novidade se procurou", async () => {
      const c = await entregue();
      await monitorar(c);
      expect((await c.ver()).achados[0]).toMatchObject({ situacao: "monitorando", monitoramento: { ultima: null, tem_rotina: false } });
      await falar(c.e, c.p, MANHA);
      // Lida também, mas sem nada novo: não entra na conta.
      await falar(c.e, await pessoa(c.e.org), DENTRO);
      const { ctx, lote } = await noDiaSeguinte(c);
      expect(lote.monitorados).toMatchObject([{ id: c.id, titulo: "Clientes querem entrega", mensagens: [c.m], reaparicoes: [] }]);
      const tenta = (ids: string[] | undefined) => recusa(entregarAnalise(ctx, analise([], { monitorados_que_nao_apareceram: ids })));
      expect(await tenta(undefined)).toMatch(/falta dizer.*listas: true/);
      // O que não é desta empresa, o que não está em monitoramento e o inventado recebem a mesma frase.
      const outra = await entregue();
      await monitorar(outra);
      const parado = await gravar("trabalhadores_achados", { organization_id: c.e.org, relatorio_id: c.analise_id, ordem: 2, categoria: "oportunidade", titulo: "Novo", explicacao: "Fictício" });
      for (const id of [outra.id, parado, "10000000-0000-4000-8000-000000000001"]) {
        expect(await tenta([c.id, id])).toContain(`este id não é de um achado em monitoramento que esta tarefa alcança`);
      }
      expect(await tenta([c.id, c.id.toUpperCase()])).toMatch(/responda uma vez só/);
      const { analise_id, cobertura } = await entregarAnalise(ctx, naoVoltou(c));
      expect(cobertura).toEqual(await calcularCobertura(db, c.e.org, ctx.tarefaId));
      expect(cobertura.inteiras).toBe(2);
      expect((await c.ver()).achados[0]).toMatchObject({
        situacao: "monitorando", monitoramento: { ultima: { analise_id, apareceu: false, conversas: 1 }, tem_rotina: false },
      });
    });

    it("reler o mesmo período, ou ler um anterior, não diz que voltou nem que não voltou", async () => {
      const c = await entregue();
      await monitorar(c);
      await naoAfirma(c, await seguinte(c), [c.m]);
      const antiga = await falar(c.e, c.p, "2026-03-05T12:00:00Z");
      const anterior = await seguinte(c, { periodo_inicio: "2026-03-01T03:00:00Z", periodo_fim: "2026-03-08T03:00:00Z" }, true, DIA_SEGUINTE);
      expect(await naSelecao(anterior.ctx)).toMatchObject([{ mensagens_lidas: 1 }]);
      await naoAfirma(c, anterior, [antiga]);
    });

    it("cliente ligado à tarefa e calado no período conta como lido, mas ninguém procurou nele", async () => {
      const c = await entregue();
      await monitorar(c);
      const calado = await noDiaSeguinte(c, { periodo_inicio: "2026-03-20T03:00:00Z", vinculos: [{ tipo: "contato", alvo_id: c.p.contato }] });
      expect(await naSelecao(calado.ctx)).toMatchObject([{ situacao: "inteira", mensagens_lidas: 0 }]);
      await naoAfirma(c, calado, []);
    });

    it("a mensagem nova que a tarefa não chegou a ler não conta", async () => {
      const c = await entregue();
      await monitorar(c);
      // Uma página tem cinquenta: a nova fica na segunda.
      for (let i = 0; i < 50; i += 1) await falar(c.e, c.p, "2026-03-13T12:00:00Z");
      await falar(c.e, c.p, MANHA);
      const aberta = await seguinte(c, ate21, false, DIA_SEGUINTE);
      expect((await lerConversa(aberta.ctx, { conversation_id: c.p.conversa })).terminou).toBe(false);
      await naoAfirma(c, aberta, []);
    });

    it("a mensagem que a primeira análise já podia ler e não citou não é de novo, nem com a prova apagada", async () => {
      const c = await entregue();
      // Chegou ao banco antes do corte daquela análise, dentro do período dela.
      const dia15 = await falar(c.e, c.p, "2026-03-15T12:00:00Z", { body: "E aí, entregam?" });
      await monitorar(c);
      await naoAfirma(c, await noDiaSeguinte(c), [dia15]);
      await semGatilhos("update public.trabalhadores_provas set message_id = null where achado_id = $1", [c.id]);
      await naoAfirma(c, await noDiaSeguinte(c), [c.m, dia15]);
    });

    it("sem saber o que a primeira análise podia ler, não se afirma nada", async () => {
      for (const campos of ["corte_em = null", "periodo_inicio = null, periodo_fim = null", "modo_de_leitura = null"]) {
        const c = await entregue();
        await monitorar(c);
        const nova = await falar(c.e, c.p, MANHA);
        await semGatilhos(`update public.trabalhadores_tarefas set ${campos} where id = $1`, [c.ctx.tarefaId]);
        await naoAfirma(c, await noDiaSeguinte(c), [nova]);
      }
    });

    it("o fim do período é de quem vem depois, e a hora de envio vale mesmo fora da ordem de chegada", async () => {
      const c = await entregue();
      await monitorar(c);
      const noFim = await falar(c.e, c.p, completa.periodo_fim);
      const antes = await falar(c.e, c.p, "2026-03-20T02:59:59Z");
      const { ctx } = await noDiaSeguinte(c);
      expect(await recusa(entregarAnalise(ctx, voltou(c, [antes])))).toMatch(/cite mensagem que chegou depois/);
      expect(await recusa(entregarAnalise(ctx, voltou(c, [noFim])))).toBe("passou");

      // A última a chegar foi enviada no período da primeira; a nova chegou antes dela.
      const d = await entregue();
      await monitorar(d);
      await falar(d.e, d.p, MANHA, { created_at: "2026-03-20T12:00:00Z" });
      await falar(d.e, d.p, "2026-03-19T12:00:00Z", { created_at: "2026-03-20T13:00:00Z" });
      const depois = await noDiaSeguinte(d);
      expect(await recusa(entregarAnalise(depois.ctx, analise()))).toMatch(/falta dizer/);
      await entregarAnalise(depois.ctx, naoVoltou(d));
      expect(await ultima(d)).toMatchObject({ apareceu: false, conversas: 1 });
    });

    it("na leitura contínua, tudo que chegou antes do corte podia ser lido", () => {
      const origem = { corte_em: "2026-03-20T14:57:00+00:00", periodo_fim: "2026-03-20T03:00:00+00:00" };
      const em = (t: string) => ({ created_at: t, sent_at: t });
      const veio = (modo_de_leitura: "continua" | "completa", t: string) => veioDepoisDe({ ...origem, modo_de_leitura }, em(t));
      expect([veio("continua", "2026-03-20T12:00:00+00:00"), veio("completa", "2026-03-20T12:00:00+00:00")]).toEqual([false, true]);
      expect([veio("continua", origem.corte_em), veio("completa", origem.corte_em)]).toEqual([true, true]);
      // Enviada depois do período, mas no banco antes da última prova: não é novidade.
      const m = { id: "b", created_at: "2026-03-19T12:00:00+00:00", sent_at: "2026-03-20T04:00:00+00:00" };
      const com = (ultima: string) => ehNova(m, { ultima: { id: "a", created_at: ultima }, origens: [{ ...origem, modo_de_leitura: "completa" }] });
      expect([com("2026-03-19T11:00:00+00:00"), com("2026-03-19T13:00:00+00:00")]).toEqual([true, false]);
    });

    it("o monitorado que apareceu de novo: só com mensagem nova e da mesma categoria, volta a pedir atenção, e repetir não duplica", async () => {
      const c = await entregue();
      await monitorar(c);
      const nova = await falar(c.e, c.p, MANHA, { body: "E aí, entregam?" });
      const seguida = await falar(c.e, c.p, "2026-03-20T13:00:00Z", { body: "Oi?" });
      const { ctx } = await noDiaSeguinte(c);
      expect(await recusa(entregarAnalise(ctx, voltou(c, [c.m])))).toMatch(/achado 1: para dizer que apareceu de novo, cite mensagem que chegou depois/);
      expect(await recusa(entregarAnalise(ctx, voltou(c, [nova], { monitorados_que_nao_apareceram: [c.id] })))).toMatch(/responda uma vez só/);
      expect(await recusa(entregarAnalise(ctx, voltou(c, [nova], {}, { categoria: "motivo_de_perda" })))).toMatch(/a mesma categoria dele/);
      expect(await situacao(c.id)).toBe("monitorando");
      const um = await entregarAnalise(ctx, voltou(c, [c.m, nova]));
      expect(await situacao(c.id)).toBe("novo");
      expect(await entregarAnalise(ctx, voltou(c, [c.m, nova]))).toEqual(um);
      const naNova = (await lerAnalise(db, c.e.org, c.e.autor, um.analise_id))!;
      expect(naNova.achados).toMatchObject([{ situacao: "novo", analises_anteriores: [c.analise_id], monitoramento: null }]);
      expect((await c.ver()).achados[0]).toMatchObject({
        situacao: "novo", analises_anteriores: [], monitoramento: { ultima: { analise_id: um.analise_id, apareceu: true, conversas: 1 } },
      });
      expect(await valor("select conteudo -> 'monitorados' from public.trabalhadores_entregas where ref_id = $1", [um.analise_id]))
        .toEqual([{ achado_id: c.id, apareceu_em: naNova.achados[0]!.id, conversas: 1 }]);

      // Quem voltou a monitorar foi a pessoa: repetir a entrega não desfaz.
      await monitorar(c);
      await entregarAnalise(ctx, voltou(c, [c.m, nova]));
      expect(await situacao(c.id)).toBe("monitorando");
      // A execução caiu entre gravar a entrega e reabrir o achado: repetir termina. O que a pessoa já resolveu fica como está.
      await semGatilhos("delete from public.trabalhadores_eventos where execucao_id = $1 and tipo = 'entrega_criada'", [ctx.execucaoId]);
      for (const [de, para] of [["resolvido", "resolvido"], ["monitorando", "novo"]] as const) {
        await pool.query("update public.trabalhadores_achados set situacao = $2 where id = $1", [c.id, de]);
        await entregarAnalise(ctx, voltou(c, [c.m, nova]));
        expect(await situacao(c.id)).toBe(para);
      }

      // Monitorado outra vez: a primeira não podia ler a seguida, mas a que o trouxe de volta podia.
      await monitorar(c);
      const outraVez = await noDiaSeguinte(c);
      // A mais nova primeiro, e a da volta entra.
      expect(outraVez.lote.monitorados[0]!.mensagens).toEqual([nova, c.m]);
      await naoAfirma(c, outraVez, [nova, seguida]);
    });

    it("um achado que traz de volta dois monitorados leva às duas análises", async () => {
      const c = await entregue();
      const outra = await entregarAnalise((await seguinte(c)).ctx, analise([achado([{ conversation_id: c.p.conversa, message_id: c.m }])]));
      const id2 = (await lerAnalise(db, c.e.org, c.e.autor, outra.analise_id))!.achados[0]!.id;
      await monitorar(c);
      await monitorar(c, id2);
      const nova = await falar(c.e, c.p, MANHA);
      const um = await entregarAnalise((await noDiaSeguinte(c)).ctx, voltou(c, [nova], {}, { monitorados_que_apareceram: [c.id, id2] }));
      const anteriores = (await lerAnalise(db, c.e.org, c.e.autor, um.analise_id))!.achados[0]!.analises_anteriores!;
      expect([...anteriores].sort()).toEqual([c.analise_id, outra.analise_id].sort());
    });

    it("análise que não leu nada não responde por ninguém", async () => {
      const c = await entregue();
      await monitorar(c);
      const vazio = { periodo_inicio: "2026-03-18T03:00:00Z", periodo_fim: "2026-03-19T03:00:00Z" };
      await naoAfirma(c, await seguinte(c, vazio), []);
    });

    it("monitorado com a análise já lendo: a recusa manda pedir a lista, e não entrega o id", async () => {
      const c = await entregue();
      await falar(c.e, c.p, MANHA);
      const { ctx, lote } = await noDiaSeguinte(c);
      expect(lote.monitorados).toEqual([]);
      await monitorar(c);
      const texto = await recusa(entregarAnalise(ctx, analise()));
      expect(texto).toMatch(/peça a lista de agora em trabalho_conversas_proximas com listas: true/);
      expect(texto).not.toContain(c.id);
      expect((await conversasProximas(ctx, { limite: 5 })).monitorados).toEqual([]);
      expect((await conversasProximas(ctx, { limite: 5, listas: true })).monitorados.map((m) => m.id)).toEqual([c.id]);
      await entregarAnalise(ctx, naoVoltou(c));
      expect(await ultima(c)).toMatchObject({ apareceu: false, conversas: 1 });
    });

    it("pedir a lista com a leitura feita também registra de quem é o texto", async () => {
      const c = await entregue();
      const outro = await pessoa(c.e.org);
      await falar(c.e, outro, "2026-03-18T12:00:00Z");
      const { ctx } = await seguinte(c, { periodo_inicio: "2026-03-18T03:00:00Z", periodo_fim: "2026-03-19T03:00:00Z" });
      await monitorar(c);
      const registradas = () => linhas("select 1 from public.trabalhadores_leituras where execucao_id = $1 and conversation_id = $2", [ctx.execucaoId, c.p.conversa]);
      expect(await registradas()).toHaveLength(0);
      await conversasProximas(ctx, { limite: 5, listas: true });
      expect(await registradas()).toHaveLength(1);
    });

    it("vinte sem mensagem nova passam a vez ao seguinte, e a tela não diz que procurou", async () => {
      const c = await entregue();
      await monitorar(c);
      for (let i = 2; i <= 21; i += 1) {
        const id = await gravar("trabalhadores_achados", { organization_id: c.e.org, relatorio_id: c.analise_id, ordem: i, categoria: "oportunidade", titulo: `Achado ${i}`, explicacao: "Fictício", situacao: "monitorando" });
        await semGatilhos("insert into public.trabalhadores_provas (organization_id, achado_id, conversation_id, message_id) values ($1, $2, $3, $4)", [c.e.org, id, c.p.conversa, c.m]);
      }
      const um = await seguinte(c);
      const primeiros = um.lote.monitorados.map((m) => m.id);
      expect(primeiros).toHaveLength(20);
      await entregarAnalise(um.ctx, analise());
      const { achados } = await c.ver();
      expect(achados.map((a) => a.monitoramento!.ultima)).toEqual(Array(21).fill(null));
      const segundos = (await seguinte(c, {}, false)).lote.monitorados.map((m) => m.id);
      expect(segundos[0]).toBe(achados.find((a) => !primeiros.includes(a.id))!.id);
    });

    it("com mais de vinte em monitoramento, quem ficou de fora vem primeiro na seguinte", async () => {
      const c = await entregue();
      await monitorar(c);
      for (let i = 2; i <= 22; i += 1) {
        const id = await gravar("trabalhadores_achados", { organization_id: c.e.org, relatorio_id: c.analise_id, ordem: i, categoria: "oportunidade", titulo: `Achado ${i}`, explicacao: "Fictício", situacao: "monitorando" });
        await semGatilhos("insert into public.trabalhadores_provas (organization_id, achado_id, conversation_id, message_id) values ($1, $2, $3, $4)", [c.e.org, id, c.p.conversa, c.m]);
      }
      await falar(c.e, c.p, MANHA);
      const um = await noDiaSeguinte(c);
      const primeiros = um.lote.monitorados.map((m) => m.id);
      expect(primeiros).toHaveLength(20);
      await entregarAnalise(um.ctx, analise([], { monitorados_que_nao_apareceram: primeiros }));
      const segundos = (await seguinte(c, {}, false)).lote.monitorados.map((m) => m.id);
      expect(segundos).toHaveLength(20);
      expect(segundos.slice(0, 2).filter((id) => primeiros.includes(id))).toEqual([]);
    });

    it("a tela só promete vigia com rotina ligada que consegue ler aquelas conversas", async () => {
      const c = await entregue();
      await pool.query(
        `insert into public.trabalhadores_executores (programa, modalidade, saudavel, visto_em) values ('simulado', 'simulada', true, now())
         on conflict (programa, modalidade) do update set saudavel = true, visto_em = now()`,
      );
      await monitorar(c);
      const vigia = async () => (await c.ver()).achados[0]!.monitoramento!.tem_rotina;
      const canal = (id: string) => JSON.stringify({ canal_id: id });
      // A que parte de um evento olha só o cliente daquele evento.
      await gravar("trabalhadores_rotinas", {
        organization_id: c.e.org, trabalhador_id: c.e.trabalhador, titulo: "Parados", pedido: "Leia", tipo: "investigar", gatilho: "evento",
        evento: "negocio_parado", criada_por: c.e.autor, parametros: canal(c.p.canal),
      });
      expect(await vigia()).toBe(false);
      const rotina = await gravar("trabalhadores_rotinas", {
        organization_id: c.e.org, trabalhador_id: c.e.trabalhador, titulo: "Toda segunda", pedido: "Leia", tipo: "investigar", periodicidade: "diaria",
        hora: "08:00", fuso: "America/Sao_Paulo", criada_por: c.e.autor, parametros: canal(c.p.canal),
      });
      expect(await vigia()).toBe(true);
      const com = async (tabela: string, id: string, campo: string, novo: unknown, antes: unknown) => {
        const por = (v: unknown) => semGatilhos(`update public.${tabela} set ${campo} = $2 where id = $1`, [id, v]);
        await por(novo);
        const r = await vigia();
        await por(antes);
        return r;
      };
      expect(await com("trabalhadores_rotinas", rotina, "situacao", "pausada", "ativa")).toBe(false);
      expect(await com("trabalhadores_rotinas", rotina, "tipo", "executar", "investigar")).toBe(false);
      // Ligada, mas esperando alguém entrar na conta de novo.
      expect(await com("trabalhadores_rotinas", rotina, "motivo_pausa", "login_vencido", null)).toBe(false);
      expect(await com("trabalhadores_rotinas", rotina, "parametros", canal((await pessoa(c.e.org)).canal), canal(c.p.canal))).toBe(false);
      expect(await com("trabalhadores_equipe", c.e.trabalhador, "situacao", "pausado", "ativo")).toBe(false);
      expect(await com("trabalhadores_equipe", c.e.trabalhador, "ferramentas", "{trabalho_ler_conversa}", null)).toBe(false);
      // O coordenador só vigia se houver a quem passar a leitura.
      expect(await com("trabalhadores_equipe", c.e.trabalhador, "funcoes", "{coordenador}", "{analista}")).toBe(false);
      const bia = await contratar(c.e.org, { nome: "Bia" });
      expect(await com("trabalhadores_equipe", c.e.trabalhador, "funcoes", "{coordenador}", "{analista}")).toBe(true);
      await pool.query("delete from public.trabalhadores_equipe where id = $1", [bia]);
      expect(await vigia()).toBe(true);
      // Quem criou a rotina perdeu o acesso.
      const acesso = (v: string | null) => semGatilhos("update public.user_organizations set revoked_at = $3 where organization_id = $1 and user_id = $2", [c.e.org, c.e.autor, v]);
      await acesso(DENTRO);
      expect(await vigia()).toBe(false);
      await acesso(null);
      // A conta venceu. No limite, ela volta sozinha.
      const conta = await ligarConta(c.e);
      await semGatilhos("update public.trabalhadores_equipe set programa = 'claude_code', modalidade = 'conta' where id = $1", [c.e.trabalhador]);
      expect(await vigia()).toBe(true);
      expect(await com("trabalhadores_contas", conta, "valida_ate", DENTRO, null)).toBe(false);
      expect(await com("trabalhadores_contas", conta, "situacao", "limite_atingido", "conectada")).toBe(true);
      // A conta ligada é de outra pessoa: a rotina de quem a criou não roda nela.
      expect(await com("trabalhadores_contas", conta, "titular", await membro(c.e.org), c.e.autor)).toBe(false);
      expect(await vigia()).toBe(true);
    });
  });
});
