// lib/grupos/sincronizar-filtro.test.ts — I1: a (re)conexão do número ressincroniza o filtro de grupos.
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { sincronizarRecebimentoDeGrupos } from "./sincronizar-filtro";

const ORG = "11111111-1111-4111-8111-111111111111";
const SESS = "22222222-2222-4222-8222-222222222222";

/**
 * O dublê do cliente de banco conhece DUAS consultas: a contagem de grupos
 * ligados em `channel_session_groups` e — só quando a contagem é ZERO — o
 * `metadata` da conexão em `channel_sessions`, onde mora a liberação da
 * leitura de grupos (#5365).
 */
function adminDoTeste(
  opts:
    | number
    | Error
    | { ligados?: number | Error; metadata?: unknown; erroAoLerSessao?: boolean } = {},
) {
  const o = typeof opts === "number" || opts instanceof Error ? { ligados: opts } : opts;
  const ligados = o.ligados ?? 0;
  const filtros: Array<[string, unknown]> = [];
  const tabelas: string[] = [];

  const contagem = {
    select: () => contagem,
    eq(c: string, v: unknown) {
      filtros.push([c, v]);
      return contagem;
    },
    then(res: (v: unknown) => unknown, rej: (e: unknown) => unknown) {
      return ligados instanceof Error
        ? Promise.resolve({ count: null, error: ligados }).then(res, rej)
        : Promise.resolve({ count: ligados, error: null }).then(res, rej);
    },
  };
  const sessao = {
    select: () => sessao,
    eq: () => sessao,
    maybeSingle: async () =>
      o.erroAoLerSessao
        ? { data: null, error: new Error("fora do ar") }
        : { data: { metadata: o.metadata ?? {} }, error: null },
  };

  const admin = {
    from: (t: string) => {
      tabelas.push(t);
      return (t === "channel_sessions" ? sessao : contagem) as unknown;
    },
  } as unknown as SupabaseClient;
  return { admin, filtros, tabelas };
}

const e = { organizationId: ORG, channelSessionId: SESS, sessionRef: "sess_x" };

describe("sincronizarRecebimentoDeGrupos", () => {
  it("sessão com grupo ligado no banco pede ao WhatsApp para RECEBER grupos, filtrando pela organização", async () => {
    const { admin, filtros, tabelas } = adminDoTeste(2);
    const definir = vi.fn(async () => true);
    await expect(sincronizarRecebimentoDeGrupos(admin, definir, e)).resolves.toBe(
      "sincronizado",
    );
    expect(definir).toHaveBeenCalledWith("sess_x", true);
    expect(tabelas).toEqual(["channel_session_groups"]);
    expect(filtros).toEqual(
      expect.arrayContaining([
        ["organization_id", ORG],
        ["channel_session_id", SESS],
        ["enabled", true],
      ]),
    );
  });

  it("sessão sem nenhum grupo ligado pede para IGNORAR grupos", async () => {
    const { admin, tabelas } = adminDoTeste({ ligados: 0, metadata: {} });
    const definir = vi.fn(async () => true);
    await sincronizarRecebimentoDeGrupos(admin, definir, e);
    expect(definir).toHaveBeenCalledWith("sess_x", false);
    // O metadata só é consultado quando não há grupo ligado: caminho quente intacto.
    expect(tabelas).toEqual(["channel_session_groups", "channel_sessions"]);
  });

  it("#5365: nenhum grupo ligado, mas a leitura LIBERADA na aba: a (re)conexão mantém o recebimento", async () => {
    const { admin } = adminDoTeste({
      ligados: 0,
      metadata: { leitura_de_grupos_liberada: true },
    });
    const definir = vi.fn(async () => true);
    await expect(sincronizarRecebimentoDeGrupos(admin, definir, e)).resolves.toBe(
      "sincronizado",
    );
    // Seguir o passo "reinicie a sessão" pelo CRM não pode desfazer o conserto.
    expect(definir).toHaveBeenCalledWith("sess_x", true);
  });

  it("#5365: liberação gravada com outro valor volta a ignorar grupos (a régua é `=== true`)", async () => {
    const { admin } = adminDoTeste({
      ligados: 0,
      metadata: { leitura_de_grupos_liberada: "sim" },
    });
    const definir = vi.fn(async () => true);
    await sincronizarRecebimentoDeGrupos(admin, definir, e);
    expect(definir).toHaveBeenCalledWith("sess_x", false);
  });

  it("banco indisponível: não decide às cegas, não toca no WhatsApp", async () => {
    const { admin } = adminDoTeste(new Error("fora do ar"));
    const definir = vi.fn(async () => true);
    await expect(sincronizarRecebimentoDeGrupos(admin, definir, e)).resolves.toBe(
      "sem_leitura",
    );
    expect(definir).not.toHaveBeenCalled();
  });

  it("#5365: metadata ilegível com zero grupos também é 'não sei' — não desfaz a liberação por palpite", async () => {
    const { admin } = adminDoTeste({ ligados: 0, erroAoLerSessao: true });
    const definir = vi.fn(async () => true);
    await expect(sincronizarRecebimentoDeGrupos(admin, definir, e)).resolves.toBe(
      "sem_leitura",
    );
    expect(definir).not.toHaveBeenCalled();
  });

  it("nunca lança, nem quando o WhatsApp falha — a conexão do número vale mais que o filtro", async () => {
    const { admin } = adminDoTeste(1);
    const definir = vi.fn(async () => {
      throw new Error("timeout");
    });
    await expect(sincronizarRecebimentoDeGrupos(admin, definir, e)).resolves.toBe(
      "nao_confirmado",
    );
  });
});

// ── #5849 — a chave por número também mantém o recebimento aberto ──────────
describe("sincronizarRecebimentoDeGrupos — a chave de grupos novos (#5849)", () => {
  it("chave LIGADA com zero grupos ligados mantém o filtro aberto na (re)conexão", async () => {
    // Sem isto, o grupo novo nunca chegaria: com zero grupos ligados o número
    // está com `ignore.groups` fechado, e a chave seria uma promessa vazia.
    const { admin } = adminDoTeste({ ligados: 0, metadata: { ligar_grupos_novos: true } });
    const definir = vi.fn(async () => true);
    await expect(sincronizarRecebimentoDeGrupos(admin, definir, e)).resolves.toBe("sincronizado");
    expect(definir).toHaveBeenCalledWith("sess_x", true);
  });

  it("chave DESLIGADA e zero grupos ligados FECHA o filtro (comportamento de hoje)", async () => {
    const { admin } = adminDoTeste({ ligados: 0, metadata: { ligar_grupos_novos: false } });
    const definir = vi.fn(async () => true);
    await sincronizarRecebimentoDeGrupos(admin, definir, e);
    expect(definir).toHaveBeenCalledWith("sess_x", false);
  });

  it("chave com valor que não é `true` (texto) não abre o filtro — falha fechada", async () => {
    const { admin } = adminDoTeste({ ligados: 0, metadata: { ligar_grupos_novos: "true" } });
    const definir = vi.fn(async () => true);
    await sincronizarRecebimentoDeGrupos(admin, definir, e);
    expect(definir).toHaveBeenCalledWith("sess_x", false);
  });

  it("grupo ligado segue vencendo a chave: o filtro abre pela contagem, sem ler o metadata", async () => {
    const { admin, tabelas } = adminDoTeste({ ligados: 1, metadata: { ligar_grupos_novos: false } });
    const definir = vi.fn(async () => true);
    await sincronizarRecebimentoDeGrupos(admin, definir, e);
    expect(definir).toHaveBeenCalledWith("sess_x", true);
    expect(tabelas).toEqual(["channel_session_groups"]);
  });
});
