// @vitest-environment node
/**
 * ENCONTRAR OU CRIAR O CONTATO — a régua compartilhada da captação (lead-ads)
 * e da hotelaria.
 *
 * Telefone primeiro (qualquer grafia do nono dígito, pela busca da casa),
 * e-mail normalizado depois, criação por último — e a corrida (23505) relê o
 * vencedor em vez de devolver um contato nulo.
 *
 * O dublê é um PostgREST em memória com o recorte que o helper e a busca de
 * telefone usam (`select/eq/in/is/limit/maybeSingle/insert`). A busca de
 * telefone NÃO é dublada: o caso do nono dígito mede a régua de verdade.
 *
 * Os telefones dos casos vêm com DDI: a régua da casa (`canonicalPhoneBR`) só
 * promove a forma brasileira quando o `55` está presente — número sem DDI é
 * gravado como veio, e isso é decisão dela, não deste helper.
 *
 * SABOTAGEM: trocar a ordem (e-mail antes do telefone) deixa o primeiro caso
 * vermelho; tirar o `criarSemCanal` deixa o último vermelho.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

import { encontrarOuCriarContato } from "./encontrar-ou-criar";

type Linha = Record<string, unknown>;
type Filtro = (l: Linha) => boolean;

const ORG = "11111111-1111-4111-8111-111111111111";
const ID_DO_TELEFONE = "22222222-2222-4222-8222-222222222222";
const ID_DO_EMAIL = "33333333-3333-4333-8333-333333333333";

interface Opcoes {
  /** O próximo INSERT em `contacts` falha com este código e grava `vencedor` antes. */
  insertFalha?: { code: string; vencedor?: Linha };
}

function bancoFalso(tabelas: Record<string, Linha[]>, opcoes: Opcoes = {}) {
  const insert = vi.fn();
  function consulta(tabela: string) {
    const filtros: Filtro[] = [];
    let inserindo: Linha | null = null;
    let limite: number | null = null;
    const linhas = () => (tabelas[tabela] ??= []);
    async function resolver(unica: boolean) {
      if (inserindo) {
        insert(inserindo);
        if (tabela === "contacts" && opcoes.insertFalha) {
          const falha = opcoes.insertFalha;
          opcoes.insertFalha = undefined;
          if (falha.vencedor) linhas().push(falha.vencedor);
          return { data: null, error: { code: falha.code, message: "duplicate key" } };
        }
        const linha = { id: "44444444-4444-4444-8444-444444444444", is_merged_into: null, ...inserindo };
        linhas().push(linha);
        return { data: unica ? linha : [linha], error: null };
      }
      let achadas = linhas().filter((l) => filtros.every((f) => f(l)));
      if (limite !== null) achadas = achadas.slice(0, limite);
      return { data: unica ? (achadas[0] ?? null) : achadas, error: null };
    }
    const q = {
      select: () => q,
      insert: (l: Linha) => {
        inserindo = l;
        return q;
      },
      eq: (c: string, v: unknown) => {
        filtros.push((l) => l[c] === v);
        return q;
      },
      in: (c: string, v: unknown[]) => {
        filtros.push((l) => v.includes(l[c]));
        return q;
      },
      is: (c: string, v: unknown) => {
        filtros.push((l) => (l[c] ?? null) === v);
        return q;
      },
      limit: (n: number) => {
        limite = n;
        return q;
      },
      maybeSingle: () => resolver(true),
      then: (ok: (r: unknown) => unknown, erro?: (e: unknown) => unknown) => resolver(false).then(ok, erro),
    };
    return q;
  }
  return { admin: { from: (t: string) => consulta(t) } as unknown as SupabaseClient, insert };
}

function contato(id: string, campos: Linha): Linha {
  return { id, organization_id: ORG, name: "Alguém", is_merged_into: null, ...campos };
}

describe("encontrarOuCriarContato", () => {
  it("acha pelo telefone em qualquer grafia do nono dígito antes do e-mail", async () => {
    const { admin, insert } = bancoFalso({
      contacts: [
        contato(ID_DO_TELEFONE, { phone_number: "+5511987654321", email: null }),
        contato(ID_DO_EMAIL, { phone_number: null, email: "ana@hotel.com", email_normalized: "ana@hotel.com" }),
      ],
    });
    const r = await encontrarOuCriarContato(admin, ORG, {
      nome: "Ana",
      telefone: "+55 11 8765-4321",
      email: "ana@hotel.com",
      source: "hotelaria",
    });
    expect(r).toEqual({ id: ID_DO_TELEFONE, criado: false });
    expect(insert).not.toHaveBeenCalled();
  });

  it("cai para o e-mail normalizado quando o telefone não acha", async () => {
    const { admin, insert } = bancoFalso({
      contacts: [contato(ID_DO_EMAIL, { phone_number: null, email: "ana@hotel.com", email_normalized: "ana@hotel.com" })],
    });
    const r = await encontrarOuCriarContato(admin, ORG, {
      nome: "Ana",
      telefone: "+5521999990000",
      email: " Ana@Hotel.COM ",
      source: "hotelaria",
    });
    expect(r).toEqual({ id: ID_DO_EMAIL, criado: false });
    expect(insert).not.toHaveBeenCalled();
  });

  it("não acha contato de OUTRA organização", async () => {
    const { admin, insert } = bancoFalso({
      contacts: [
        {
          ...contato(ID_DO_TELEFONE, { phone_number: "+5511987654321" }),
          organization_id: "99999999-9999-4999-8999-999999999999",
        },
      ],
    });
    const r = await encontrarOuCriarContato(admin, ORG, {
      nome: "Ana",
      telefone: "+55 (11) 98765-4321",
      email: null,
      source: "hotelaria",
    });
    expect(r.criado).toBe(true);
    expect(insert).toHaveBeenCalledTimes(1);
  });

  it("cria com telefone E.164 e a origem informada", async () => {
    const { admin, insert } = bancoFalso({ contacts: [] });
    const r = await encontrarOuCriarContato(admin, ORG, {
      nome: "Ana Souza",
      telefone: "+55 (11) 98765-4321",
      email: "ana@hotel.com",
      source: "hotelaria",
      sourceMetadata: { propriedade_id: "p1" },
    });
    expect(r.criado).toBe(true);
    expect(r.id).toBeTruthy();
    expect(insert.mock.calls[0]![0]).toMatchObject({
      organization_id: ORG,
      name: "Ana Souza",
      phone_number: "+5511987654321",
      email: "ana@hotel.com",
      source: "hotelaria",
      source_metadata: { propriedade_id: "p1" },
    });
  });

  it("23505 na criação relê o vencedor em vez de devolver nulo", async () => {
    const { admin, insert } = bancoFalso(
      { contacts: [] },
      { insertFalha: { code: "23505", vencedor: contato(ID_DO_TELEFONE, { phone_number: "+5511987654321" }) } },
    );
    const r = await encontrarOuCriarContato(admin, ORG, {
      nome: "Ana",
      telefone: "+55 (11) 98765-4321",
      email: null,
      source: "hotelaria",
    });
    expect(insert).toHaveBeenCalledTimes(1);
    expect(r).toEqual({ id: ID_DO_TELEFONE, criado: false });
  });

  it("erro que não é corrida devolve nulo sem lançar", async () => {
    const { admin } = bancoFalso({ contacts: [] }, { insertFalha: { code: "23514" } });
    const r = await encontrarOuCriarContato(admin, ORG, {
      nome: "Ana",
      telefone: "+55 (11) 98765-4321",
      email: null,
      source: "hotelaria",
    });
    expect(r).toEqual({ id: null, criado: false });
  });

  it("sem telefone e sem e-mail NÃO cria contato", async () => {
    const { admin, insert } = bancoFalso({ contacts: [] });
    const r = await encontrarOuCriarContato(admin, ORG, {
      nome: "Ana",
      telefone: null,
      email: null,
      source: "hotelaria",
    });
    expect(r).toEqual({ id: null, criado: false });
    expect(insert).not.toHaveBeenCalled();
  });

  it("com criarSemCanal (o caso do lead-ads) cria só com o nome", async () => {
    const { admin, insert } = bancoFalso({ contacts: [] });
    const r = await encontrarOuCriarContato(admin, ORG, {
      nome: "Ana",
      telefone: null,
      email: null,
      source: "meta_ads",
      criarSemCanal: true,
    });
    expect(r.criado).toBe(true);
    expect(insert.mock.calls[0]![0]).toMatchObject({ name: "Ana", phone_number: null, email: null, source: "meta_ads" });
  });
});
