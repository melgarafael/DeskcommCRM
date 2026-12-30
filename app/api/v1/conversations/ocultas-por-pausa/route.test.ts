// @vitest-environment node
/**
 * #6216: quais canais pausados escondem conversa de quem pergunta.
 *
 * O dublê aplica os filtros de verdade sobre as linhas, então tirar um filtro da
 * rota muda a resposta. A RLS não existe aqui: `visivel` a representa, e só o
 * client da sessão é oferecido à rota.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "org-1";
type Linha = Record<string, unknown>;

const banco = vi.hoisted(() => ({
  tabelas: {} as Record<string, Linha[]>,
  lidas: [] as string[],
  semArquivado: false,
  erroEm: null as string | null,
  org: { orgId: "org-1" } as { orgId: string } | null,
  user: { id: "u-1", idioma: "pt-BR" } as object | null,
}));

function consulta(tabela: string) {
  let linhas = (banco.tabelas[tabela] ?? []).filter((l) => l.visivel !== false);
  let erro: { code: string; message: string } | null =
    banco.erroEm === tabela ? { code: "XX000", message: "banco fora" } : null;
  const q: Record<string, unknown> = {
    select: () => q,
    eq: (c: string, v: unknown) => ((linhas = linhas.filter((l) => l[c] === v)), q),
    in: (c: string, v: unknown[]) => ((linhas = linhas.filter((l) => v.includes(l[c]))), q),
    is: (c: string, v: unknown) => {
      if (banco.semArquivado) erro = { code: "42703", message: `column ${c} does not exist` };
      linhas = linhas.filter((l) => (l[c] ?? null) === v);
      return q;
    },
    filter: (c: string, _op: string, v: string) => {
      const chave = c.split("->>")[1]!;
      linhas = linhas.filter((l) => String((l.metadata as Linha | null)?.[chave]) === v);
      return q;
    },
    limit: (n: number) => ((linhas = linhas.slice(0, n)), q),
    then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: erro ? null : linhas, error: erro }).then(ok),
  };
  return q;
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ from: (t: string) => (banco.lidas.push(t), consulta(t)) }),
}));
vi.mock("@/lib/auth/server", () => ({ loadAuthUser: async () => banco.user }));
vi.mock("@/lib/auth/require-role", () => ({ orgAtivaDaApi: async () => ({ ok: true, org: banco.org }) }));

import { PROVIDERS_DE_MENSAGEM } from "@/lib/channels/capabilities";

import { GET } from "./route";

const canal = (id: string, extra: Linha = {}): Linha => ({
  id, organization_id: ORG, provider: PROVIDERS_DE_MENSAGEM[0], archived_at: null, metadata: { disabled: true }, ...extra,
});
const conversa = (canalId: string, extra: Linha = {}): Linha => ({
  id: `conv-${canalId}`, organization_id: ORG, channel_session_id: canalId, contato_pessoal: false, ...extra,
});
async function canais() {
  const r = await GET();
  expect(r.status).toBe(200);
  return ((await r.json()) as { data: { canais: string[] } }).data.canais;
}

describe("GET /api/v1/conversations/ocultas-por-pausa", () => {
  beforeEach(() => {
    Object.assign(banco, {
      tabelas: { channel_sessions: [canal("c-1")], conversations: [conversa("c-1")] },
      lidas: [], semArquivado: false, erroEm: null, org: { orgId: ORG }, user: { id: "u-1", idioma: "pt-BR" },
    });
  });

  it("canal pausado com conversa visível sai na resposta", async () => {
    expect(await canais()).toEqual(["c-1"]);
  });

  it("canal ligado não sai, e as conversas nem são lidas", async () => {
    banco.tabelas.channel_sessions = [canal("c-1", { metadata: { disabled: false } }), canal("c-2", { metadata: null })];
    expect(await canais()).toEqual([]);
    expect(banco.lidas).toEqual(["channel_sessions"]);
  });

  it("canal arquivado não conta como pausado", async () => {
    banco.tabelas.channel_sessions = [canal("c-1", { archived_at: "2026-12-01T00:00:00Z" })];
    expect(await canais()).toEqual([]);
  });

  it("banco sem a coluna de arquivado continua respondendo", async () => {
    banco.semArquivado = true;
    expect(await canais()).toEqual(["c-1"]);
  });

  it("pausado sem conversa, com conversa que a pessoa não vê ou só com contato pessoal: não sai", async () => {
    banco.tabelas.channel_sessions = [canal("vazio"), canal("alheio"), canal("pessoal")];
    banco.tabelas.conversations = [conversa("alheio", { visivel: false }), conversa("pessoal", { contato_pessoal: true })];
    expect(await canais()).toEqual([]);
  });

  it("canal e conversa de outra organização não entram", async () => {
    banco.tabelas.channel_sessions = [canal("c-1"), canal("fora", { organization_id: "org-2" })];
    banco.tabelas.conversations = [conversa("c-1", { organization_id: "org-2" }), conversa("fora", { organization_id: "org-2" })];
    expect(await canais()).toEqual([]);
  });

  it("falha de leitura vira erro, e não lista vazia", async () => {
    banco.erroEm = "conversations";
    expect((await GET()).status).toBe(500);
  });

  it("sem sessão é 401 e sem organização é 403", async () => {
    banco.user = null;
    expect((await GET()).status).toBe(401);
    banco.user = { id: "u-1", idioma: "pt-BR" };
    banco.org = null;
    expect((await GET()).status).toBe(403);
  });
});
