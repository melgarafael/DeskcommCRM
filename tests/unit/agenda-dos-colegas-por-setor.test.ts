/**
 * A TERCEIRA POSIÇÃO DA OPÇÃO "ATENDENTES PODEM MEXER NA AGENDA DOS COLEGAS"
 * (#5304): liberada só para os SETORES escolhidos.
 *
 * ─── O que este arquivo fixa, e o que ele NÃO fixa ─────────────────────────
 *
 * Fixa a RÉGUA PURA (`lib/agenda/colegas-na-agenda.ts`): a leitura do jsonb,
 * as três posições, e a decisão por setor. É a mesma leitura que a página de
 * Configurações usa para mostrar o modo e que a rota usa antes de gravar.
 *
 * Não fixa a RLS — quem a cobra é o banco (`fn_colegas_podem_mexer_na_agenda`,
 * `tests/invariants/hardening-definer-varredura.test.ts` e os testes de banco) —
 * nem o caminho da API, que tem casos próprios em
 * `app/api/v1/agenda/agendamentos/responsaveis-handler.test.ts`: lá, tirar a
 * comparação de setor do handler faz o caso "fora do setor" voltar a gravar e o
 * teste reprovar.
 *
 * ─── As três posições ─────────────────────────────────────────────────────
 *
 *   TODOS    ausente, `true`, ou qualquer coisa que não se entenda. É o padrão
 *            e o comportamento de sempre: as duas posições antigas NÃO mudam.
 *   NINGUÉM  o booleano `false` explícito, e só ele.
 *   SETORES  `{"modo":"setores","setores":[ids]}`: entra quem tem setor e está
 *            na lista. Sem setor, com setor de fora, ou com a lista vazia, não
 *            entra — o lado conservador da mesma frase.
 */
import { expect, it } from "vitest";

import {
  liberaAgendaDosColegas,
  regraDaOrganizacao,
  regraDosColegasNaAgenda,
  setorDoAtorNaRegra,
} from "@/lib/agenda/colegas-na-agenda";
import { recusaMudancaNaAgendaAlheia } from "@/app/api/v1/agenda/agendamentos/_handler";

const CENTRAL = "55555555-0000-4000-8000-000000000055";
const VENDAS = "66666666-0000-4000-8000-000000000066";
const TECNICO = "77777777-0000-4000-8000-000000000077";

it("as DUAS posições antigas continuam valendo, byte a byte", () => {
  // Ausente = todos: é o padrão de quem já instalou, e a régua do banco.
  expect(regraDosColegasNaAgenda(undefined).modo).toBe("todos");
  expect(regraDosColegasNaAgenda(true).modo).toBe("todos");
  // Só o `false` booleano explícito desliga — a mesma régua de
  // `colegasPodemMexerNaAgendaLigado`.
  expect(regraDosColegasNaAgenda(false).modo).toBe("ninguem");
  // Lixo não desliga nem libera por setor: vale o padrão.
  for (const lixo of ["false", 0, 1, null, [], {}, { modo: "outro" }, { setores: [CENTRAL] }]) {
    expect(regraDosColegasNaAgenda(lixo).modo, JSON.stringify(lixo)).toBe("todos");
  }
});

it("a posição por setor lê a lista, sem repetidos e sem lixo", () => {
  const regra = regraDosColegasNaAgenda({
    modo: "setores",
    setores: [VENDAS, CENTRAL, VENDAS, "", 42, null],
  });
  expect(regra).toEqual({ modo: "setores", setores: [CENTRAL, VENDAS] });
  // A lista vazia é uma posição legítima de leitura (e ninguém entra): quem
  // tenta um corpo sem setores não vira "todos".
  expect(regraDosColegasNaAgenda({ modo: "setores" })).toEqual({ modo: "setores", setores: [] });
});

it("a decisão por setor: DENTRO passa, FORA não — e é o único modo em que o setor importa", () => {
  const porSetor = regraDosColegasNaAgenda({ modo: "setores", setores: [CENTRAL, TECNICO] });
  expect(liberaAgendaDosColegas(porSetor, CENTRAL)).toBe(true);
  expect(liberaAgendaDosColegas(porSetor, TECNICO)).toBe(true);
  expect(liberaAgendaDosColegas(porSetor, VENDAS)).toBe(false);
  // Sem setor nenhum não se entra: quem não está em Equipe → Atendimento fica
  // como com a opção desligada.
  expect(liberaAgendaDosColegas(porSetor, null)).toBe(false);
  // Lista vazia e setor desconhecido também não.
  expect(liberaAgendaDosColegas(regraDosColegasNaAgenda({ modo: "setores", setores: [] }), CENTRAL)).toBe(false);
  expect(liberaAgendaDosColegas(porSetor, "88888888-0000-4000-8000-000000000088")).toBe(false);

  // Nas duas posições antigas o setor é irrelevante de propósito: `todos` libera
  // quem não tem setor (o comportamento de sempre) e `ninguem` recusa até quem
  // está num setor.
  expect(liberaAgendaDosColegas(regraDosColegasNaAgenda(undefined), null)).toBe(true);
  expect(liberaAgendaDosColegas(regraDosColegasNaAgenda(false), CENTRAL)).toBe(false);
});

it("o `settings` da organização é lido pela mesma régua que a resposta do banco", () => {
  // A página lê o jsonb cru; a rota lê `fn_regra_dos_colegas_na_agenda`, que
  // devolve `{modo,setores,setor}`. As duas formas passam pela MESMA leitura.
  const settings = { colegas_podem_mexer_na_agenda: { modo: "setores", setores: [CENTRAL] } };
  expect(regraDaOrganizacao(settings)).toEqual({ modo: "setores", setores: [CENTRAL] });
  expect(regraDaOrganizacao({})).toEqual({ modo: "todos", setores: [] });
  expect(regraDaOrganizacao(null)).toEqual({ modo: "todos", setores: [] });

  // `setor` só existe na resposta do banco — e é o de quem pede.
  expect(setorDoAtorNaRegra({ modo: "setores", setores: [CENTRAL], setor: CENTRAL })).toBe(CENTRAL);
  expect(setorDoAtorNaRegra({ modo: "setores", setores: [CENTRAL], setor: null })).toBeNull();
  expect(setorDoAtorNaRegra(null)).toBeNull();
});

it("a recusa da rota segue a mesma resposta: fora do setor é recusado como na opção desligada", () => {
  const atendente = { type: "user", id: VENDAS, role: "agent" } as const;
  const porSetor = regraDosColegasNaAgenda({ modo: "setores", setores: [CENTRAL] });

  // Fora do setor, mexer no compromisso de outra pessoa é recusado.
  expect(recusaMudancaNaAgendaAlheia(atendente, liberaAgendaDosColegas(porSetor, VENDAS), false)).toBe(true);
  // Dentro do setor, passa.
  expect(recusaMudancaNaAgendaAlheia(atendente, liberaAgendaDosColegas(porSetor, CENTRAL), false)).toBe(false);
  // Na própria agenda, passa em qualquer posição.
  expect(recusaMudancaNaAgendaAlheia(atendente, liberaAgendaDosColegas(porSetor, VENDAS), true)).toBe(false);
});
