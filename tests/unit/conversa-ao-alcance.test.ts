/**
 * O PONTO ÚNICO das rotas que recebem o id de uma conversa, de uma mensagem ou de um
 * caso — e o censo que garante que elas passam por ele.
 */
import { readdirSync, readFileSync } from "node:fs";
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import {
  casoForaDoAlcance,
  conversaForaDoAlcance,
  linhasAoAlcance,
  mensagemForaDoAlcance,
  podeAbrirConversa,
} from "@/lib/inbox/conversa-ao-alcance";

const ORG = "org-1";
const DONO = "dono";
const quem = (id: string) => ({ organizationId: ORG, actor: { type: "user", id } as const });
const TOKEN = { organizationId: ORG, actor: { type: "api_token", id: "tok" } as never };
const saida = { requestId: "req" };

type Linha = Record<string, unknown>;
const comum = { id: "comum", organization_id: ORG, contato_pessoal: false, contato_dono_pessoal: null };
const pessoal = { id: "pessoal", organization_id: ORG, contato_pessoal: true, contato_dono_pessoal: DONO };
const deOutra = { ...comum, id: "outra", organization_id: "org-2" };

/** Banco em memória que APLICA `eq` e `in`: mede-se o que sobra. */
function banco(tabelas: Record<string, Linha[]>, erro: { code?: string } | null = null) {
  return {
    from(tabela: string) {
      let linhas = tabelas[tabela] ?? [];
      const c = {
        select: () => c,
        eq: (k: string, v: unknown) => ((linhas = linhas.filter((l) => l[k] === v)), c),
        is: (k: string, v: unknown) => ((linhas = linhas.filter((l) => (l[k] ?? null) === v)), c),
        limit: () => c,
        in: (k: string, v: unknown[]) => ((linhas = linhas.filter((l) => v.includes(l[k]))), c),
        maybeSingle: async () => ({ data: erro ? null : (linhas[0] ?? null), error: erro }),
        then: (ok: (r: unknown) => unknown) => Promise.resolve({ data: erro ? null : linhas, error: erro }).then(ok),
      };
      return c;
    },
  } as unknown as SupabaseClient;
}

const db = banco({
  conversations: [comum, pessoal, deOutra],
  messages: [
    { id: "m-comum", organization_id: ORG, conversation_id: "comum" },
    { id: "m-pessoal", organization_id: ORG, conversation_id: "pessoal" },
  ],
  agent_cases: [
    { id: "k-comum", organization_id: ORG, conversation_id: "comum" },
    { id: "k-pessoal", organization_id: ORG, conversation_id: "pessoal" },
  ],
});
const status = async (r: Promise<Response | null>) => (await r)?.status ?? "segue";

describe("conversaForaDoAlcance", () => {
  it("a conversa comum segue para quem o banco a mostra; a pessoal, só para o dono da marca", async () => {
    expect(await status(conversaForaDoAlcance(db, quem("colega"), "comum", saida))).toBe("segue");
    expect(await status(conversaForaDoAlcance(db, TOKEN, "comum", saida))).toBe("segue");
    expect(await status(conversaForaDoAlcance(db, quem(DONO), "pessoal", saida))).toBe("segue");
    expect(await status(conversaForaDoAlcance(db, quem("admin"), "pessoal", saida))).toBe(404);
    expect(await status(conversaForaDoAlcance(db, TOKEN, "pessoal", saida))).toBe(404);
  });

  it("inexistente, de outra organização e pessoal de outro dono têm o mesmo corpo", async () => {
    const corpos = await Promise.all(
      ["nenhuma", "outra", "pessoal"].map(async (id) =>
        (await conversaForaDoAlcance(db, quem("colega"), id, saida))!.json(),
      ),
    );
    expect(new Set(corpos.map((c) => JSON.stringify(c))).size).toBe(1);
  });

  it("falha de leitura é 500, e id sem forma de uuid é 404: nenhum dos dois segue", async () => {
    expect(await status(conversaForaDoAlcance(banco({}, { code: "57014" }), quem(DONO), "comum", saida))).toBe(500);
    expect(await status(conversaForaDoAlcance(banco({}, { code: "22P02" }), quem(DONO), "x", saida))).toBe(404);
  });
});

describe("podeAbrirConversa", () => {
  const linha = (id: string, dono: string | null) => ({ ...comum, id, assigned_to_user_id: dono });
  const doBanco = banco({
    conversations: [linha("do-colega", "colega"), linha("nova", null), linha("da-fila", null)],
    messages: [
      { id: "m1", organization_id: ORG, conversation_id: "nova", direction: "outbound" },
      { id: "m2", organization_id: ORG, conversation_id: "da-fila", direction: "inbound" },
    ],
  });
  /** O que a sessão enxerga; o resto só o cliente de serviço lê. */
  const abre = (id: string, aVista: Linha[] = [], admin = doBanco) =>
    podeAbrirConversa(banco({ conversations: aVista }), admin, quem("ana"), id, "req");

  it("a que a pessoa enxerga, e a nova: sem dono e sem mensagem do cliente", async () => {
    expect(await abre("do-colega", [linha("do-colega", "colega")])).toBe(true);
    expect(await abre("nova")).toBe(true);
  });

  it("a do colega e a da fila, fora da vista, não", async () => {
    expect(await abre("do-colega")).toBe(false);
    expect(await abre("da-fila")).toBe(false);
  });

  it("falha de leitura não é resposta: lança", async () => {
    await expect(abre("nova", [], banco({}, { code: "57014" }))).rejects.toBeTruthy();
    await expect(podeAbrirConversa(banco({}, { code: "57014" }), doBanco, quem("ana"), "nova", "req")).rejects.toThrow();
  });
});

describe("o que está ligado a uma conversa", () => {
  it.each([
    ["mensagem", mensagemForaDoAlcance, "m"],
    ["caso", casoForaDoAlcance, "k"],
  ] as const)("%s: a mesma régua, com uma frase só para fora do alcance e inexistente", async (_n, fora, p) => {
    expect(await status(fora(db, quem("colega"), `${p}-comum`, saida))).toBe("segue");
    expect(await status(fora(db, quem(DONO), `${p}-pessoal`, saida))).toBe("segue");
    const alheia = await fora(db, quem("admin"), `${p}-pessoal`, saida);
    const nenhuma = await fora(db, quem("admin"), "nenhuma", saida);
    expect([alheia!.status, nenhuma!.status]).toEqual([404, 404]);
    expect(await alheia!.json()).toEqual(await nenhuma!.json());
  });

  it("lista: ficam só as linhas ao alcance, e falha de leitura não devolve a lista", async () => {
    const linhas = [{ conversation_id: "comum" }, { conversation_id: "pessoal" }, { conversation_id: null }];
    expect(await linhasAoAlcance(db, quem("colega"), linhas)).toEqual([linhas[0]]);
    expect(await linhasAoAlcance(db, quem(DONO), linhas)).toEqual([linhas[0], linhas[1]]);
    expect(await linhasAoAlcance(banco({}, {}), quem(DONO), linhas)).toBeNull();
  });
});

describe("censo das rotas", () => {
  /** Toda função de método da rota chama a guarda, ou o corpo comum que a chama. */
  const rotas = (base: string) =>
    readdirSync(base, { recursive: true, encoding: "utf8" })
      .filter((r) => /(^|\/)route\.ts$/.test(r))
      .map((r) => `${base}${r}`)
      .sort();
  /** Rotas cuja régua mora em outro lugar. Rota nova entra aqui só com o motivo escrito. */
  const EM_OUTRO_LUGAR: Record<string, string> = {
    "messages/route.ts": "listMessagesHandler aplica podeVerPessoal",
    "reply-address/route.ts": "a rota aplica podeVerPessoal",
    "participants/route.ts": "contato pessoal não tem participante, em nenhum papel",
    "claim/route.ts": "fn_conversation_assign: a conversa nova ainda não está à vista de quem a assume",
    "close/route.ts": "lerConversa (_handler)",
    "reopen/route.ts": "lerConversa (_handler)",
    "pause-ai/route.ts": "lerConversa (_handler)",
    "reactivate-bot/route.ts": "lerConversa (_handler)",
  };

  it("conversations/[id]: toda sub-rota passa pelo ponto único ou tem a régua declarada", () => {
    const base = "app/api/v1/conversations/[id]/";
    const todas = rotas(base);
    expect(todas.length).toBeGreaterThan(30);
    const sem = todas
      .filter((r) => !readFileSync(r, "utf8").includes("await conversaForaDoAlcance("))
      .map((r) => r.slice(base.length));
    expect(sem.sort()).toEqual(Object.keys(EM_OUTRO_LUGAR).sort());
  });

  it("messages/[id]: toda rota passa pelo ponto único", () => {
    const todas = rotas("app/api/v1/messages/[id]/");
    expect(todas.length).toBeGreaterThan(5);
    expect(todas.filter((r) => !readFileSync(r, "utf8").includes("await mensagemForaDoAlcance("))).toEqual([]);
  });

  it("proposals/[id]: a proposta é lida com o cliente de quem pede, nunca com o de serviço", () => {
    const todas = rotas("app/api/v1/proposals/[id]/");
    expect(todas.length).toBeGreaterThan(8);
    const comServico = todas.filter((r) =>
      /await admin\s*\.from\("crm_proposals"\)\s*\.select\([^)]*\)\s*\.eq\("organization_id", [\w.]+\)\s*\.eq\("id", id\)/.test(readFileSync(r, "utf8")),
    );
    expect(comServico).toEqual([]);
  });
});
