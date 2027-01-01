import { afterAll, beforeAll, describe, expect, it } from "vitest";

import * as c from "@/lib/trabalhadores/contratos";

import { instalar, linhas, pool } from "./trabalhadores-apoio";

/** O banco repete as listas de `contratos.ts`: uma palavra a mais ou a menos, de qualquer lado, reprova. */
const LISTAS: Record<string, readonly (string | number)[]> = {
  equipe_funcoes: c.FUNCOES,
  equipe_programa: c.PROGRAMAS,
  equipe_modalidade: c.MODALIDADES,
  contas_programa: c.PROGRAMAS,
  contas_modalidade: c.MODALIDADES,
  contas_situacao: c.SITUACOES_DA_CONTA,
  executores_programa: c.PROGRAMAS,
  executores_modalidade: c.MODALIDADES,
  executores_conta: c.SITUACOES_DA_CONTA,
  execucoes_programa: c.PROGRAMAS,
  execucoes_modalidade: c.MODALIDADES,
  execucoes_situacao: c.SITUACOES_DA_EXECUCAO,
  execucoes_motivo_falha: c.MOTIVOS_DE_ENCERRAMENTO,
  rotinas_periodicidade: c.PERIODICIDADES,
  rotinas_tipo: c.TIPOS_DE_TAREFA,
  rotinas_evento: c.EVENTOS_DE_ROTINA,
  rotinas_modo: c.MODOS_DE_LEITURA,
  tarefas_situacao: c.SITUACOES_DA_TAREFA,
  tarefas_tipo: c.TIPOS_DE_TAREFA,
  tarefas_prioridade: c.PRIORIDADES,
  tarefas_modo: c.MODOS_DE_LEITURA,
  tarefas_origem: c.ORIGENS_DA_TAREFA,
  tarefas_motivo: c.MOTIVOS_DE_ENCERRAMENTO,
  vinculos_tipo: c.TIPOS_DE_VINCULO,
  comentarios_tipo: c.TIPOS_DE_COMENTARIO,
  eventos_tipo: c.TIPOS_DE_EVENTO,
  selecao_situacao: c.SITUACOES_DA_LEITURA,
  achados_categoria: c.CATEGORIAS_DE_ACHADO,
  achados_situacao: c.SITUACOES_DO_ACHADO,
  entregas_tipo: c.TIPOS_DE_ENTREGA,
  propostas_operacao: c.OPERACOES,
  propostas_situacao: c.SITUACOES_DA_PROPOSTA,
  itens_situacao: c.SITUACOES_DO_ITEM,
  itens_alvo_tipo: c.TIPOS_DE_ALVO,
  decisoes_decisao: c.DECISOES,
  ensaios_situacao: c.SITUACOES_DO_ENSAIO,
  avaliacoes_indicador: c.METRICAS,
  avaliacoes_situacao: c.SITUACOES_DA_AVALIACAO,
  avaliacoes_grau: c.GRAUS_DE_EVIDENCIA,
  avaliacoes_recomendacao: c.RECOMENDACOES,
  metricas_metrica: c.METRICAS,
  disparos_situacao: c.SITUACOES_DO_DISPARO,
};
/** Listas do banco que não têm par em `contratos.ts`. */
const SEM_PAR = ["equipe_situacao", "rotinas_situacao", "rotinas_gatilho", "eventos_ator", "metricas_unidade"];

const FAIXAS: Record<string, { min: number; max: number }> = {
  equipe_limite_por_dia: c.LIMITES.execucoesPorDia,
  equipe_minutos: c.LIMITES.minutosPorExecucao,
  equipe_chamadas: c.LIMITES.chamadasPorExecucao,
  equipe_custo_execucao: c.LIMITES.custoPorExecucao,
  equipe_custo_mes: c.LIMITES.custoPorMes,
  equipe_autonomia: { min: 1, max: 4 },
  tarefas_autonomia: { min: 1, max: 4 },
  rotinas_autonomia: { min: 1, max: 4 },
  tarefas_profundidade: { min: 0, max: c.LIMITES.profundidade },
  rotinas_max_alvos: { min: 1, max: c.LIMITES.itensPorLote },
};

const regras = new Map<string, string>();
beforeAll(async () => {
  await instalar();
  const achadas = await linhas<{ nome: string; texto: string }>(
    `select conname as nome, pg_get_constraintdef(oid) as texto from pg_constraint
      where contype = 'c' and conrelid::regclass::text like 'trabalhadores\\_%'`,
  );
  for (const { nome, texto } of achadas) regras.set(nome.replace(/^trabalhadores_/, "").replace(/_check$/, ""), texto);
});
afterAll(() => pool.end());

const palavras = (texto: string) => [...texto.matchAll(/'([a-z][a-z0-9_.]*)'::text/g)].map((m) => m[1]).sort();

describe("Trabalhadores: o vocabulário do banco é o de contratos.ts", () => {
  it.each(Object.entries(LISTAS))("%s", (regra, lista) => {
    expect(palavras(regras.get(regra) ?? "")).toEqual([...lista].map(String).sort());
  });

  it("nenhuma lista do banco ficou de fora deste teste", () => {
    const comLista = [...regras].filter(([, texto]) => palavras(texto).length > 0 && /ARRAY\[/.test(texto)).map(([nome]) => nome);
    expect(comLista.length).toBeGreaterThan(40);
    const semLista = ["execucoes_posse"];
    expect(comLista.filter((n) => !(n in LISTAS) && !SEM_PAR.includes(n) && !semLista.includes(n))).toEqual([]);
  });

  it.each(Object.entries(FAIXAS))("a faixa de %s", (regra, { min, max }) => {
    const numeros = [...(regras.get(regra) ?? "").matchAll(/[<>]= (\d+)/g)].map((m) => Number(m[1]));
    expect(numeros).toEqual([min, max]);
  });

  it("os valores iniciais são os padrões de contratos.ts", async () => {
    const padrao = async (coluna: string) =>
      Number(
        (await linhas<{ d: string }>(
          `select column_default as d from information_schema.columns where table_name = 'trabalhadores_equipe' and column_name = $1`,
          [coluna],
        ))[0]?.d,
      );
    expect(await padrao("limite_por_dia")).toBe(c.LIMITES.execucoesPorDia.padrao);
    expect(await padrao("minutos_por_execucao")).toBe(c.LIMITES.minutosPorExecucao.padrao);
    expect(await padrao("chamadas_por_execucao")).toBe(c.LIMITES.chamadasPorExecucao.padrao);
    expect(await padrao("custo_por_execucao_centavos")).toBe(c.LIMITES.custoPorExecucao.padrao);
    expect(await padrao("custo_por_mes_centavos")).toBe(c.LIMITES.custoPorMes.padrao);
  });

  it("as funções conhecem os mesmos motivos do executor e os mesmos que repetem", async () => {
    const corpo = async (nome: string) =>
      (await linhas<{ s: string }>("select prosrc as s from pg_proc where proname = $1", [nome]))[0]?.s ?? "";
    const lista = (texto: string, antes: RegExp) =>
      [...(antes.exec(texto)?.[1] ?? "").matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
    // `teto_de_acessos` só o servidor informa: o programa executor não tem como mandá-lo.
    expect([...lista(await corpo("fn_trabalhadores_encerrar"), /p_motivo in \(([^)]*)\)/), "erro_do_programa"].sort()).toEqual(
      [...c.MOTIVOS_DO_EXECUTOR, "teto_de_acessos"].sort(),
    );
    expect(lista(await corpo("fn_trabalhadores_fechar"), /p_motivo in \(([^)]*)\)/)).toEqual([...c.MOTIVOS_QUE_REPETEM].sort());
  });
});
