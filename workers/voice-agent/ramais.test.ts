import { readFileSync } from "node:fs";

import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ari = vi.hoisted(() => ({
  continueDialplan: vi.fn(async () => {}),
  hangupChannel: vi.fn(async () => {}),
  listarEndpoints: vi.fn(async (): Promise<Array<{ nome: string; noAr: boolean }>> => []),
  setChannelVariable: vi.fn(async () => {}),
}));
const gruposDaEquipe = vi.hoisted(() => vi.fn());
vi.mock("@/lib/voip/ariClient", () => ari);
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: async () => true }));
vi.mock("@/lib/voip/ramais/fila-da-ligacao", () => ({
  gruposDaEquipe,
  filaDoDialplan: (grupos: string[][]) => grupos.map((g) => g.join("&")).join("^"),
}));

import { depoisDaIa, entradaNoRamal, pedirPessoa } from "./ramais";

/** Banco de uma resposta só: todo filtro devolve o próprio construtor. */
function banco(data: unknown) {
  const filtros: Array<[string, unknown]> = [];
  const q: Record<string, unknown> = {
    then: (ok: (r: unknown) => unknown) => Promise.resolve({ data, error: null }).then(ok),
    maybeSingle: async () => ({ data, error: null }),
  };
  for (const m of ["select", "update", "in"]) q[m] = () => q;
  q.eq = (coluna: string, valor: unknown) => {
    filtros.push([coluna, valor]);
    return q;
  };
  return { admin: { from: () => q } as unknown as SupabaseClient, filtros };
}

const chamada = { callRowId: "c1", organizationId: "org-a", metadata: null };

beforeEach(() => vi.clearAllMocks());

describe("IA, depois time humano", () => {
  it("o pedido não toca no canal: durante o AudioSocket a ARI responde 409", async () => {
    gruposDaEquipe.mockResolvedValue([["r1"]]);
    const { admin, filtros } = banco([{ id: "c1" }]);
    expect(await pedirPessoa(admin, chamada)).toBe(true);
    expect(filtros).toContainEqual(["organization_id", "org-a"]);
    expect(ari.setChannelVariable).not.toHaveBeenCalled();
    expect(ari.continueDialplan).not.toHaveBeenCalled();
  });

  it("sem ninguém disponível a IA fica sabendo e segue a conversa", async () => {
    gruposDaEquipe.mockResolvedValue([]);
    expect(await pedirPessoa(banco([{ id: "c1" }]).admin, chamada)).toBe(false);
  });

  it("depois da fala, toca na equipe da empresa da ligação", async () => {
    gruposDaEquipe.mockResolvedValue([["r1"], ["r2"]]);
    const { admin } = banco({ organization_id: "org-a", contact_id: null });
    await depoisDaIa(admin, { id: "canal" });
    expect(gruposDaEquipe.mock.calls[0]?.[1]).toBe("org-a");
    expect(ari.setChannelVariable).toHaveBeenCalledWith("canal", "RAMAL_FILA", "r1^r2");
    expect(ari.continueDialplan).toHaveBeenCalledWith("canal", "ramal-toca", "s", 1);
  });

  it("despedida comum desliga, sem tocar em ninguém", async () => {
    await depoisDaIa(banco(null).admin, { id: "canal" });
    expect(ari.hangupChannel).toHaveBeenCalledWith("canal", "normal");
    expect(ari.continueDialplan).not.toHaveBeenCalled();
  });

  it("o dialplan devolve o canal à Stasis depois do AudioSocket", () => {
    const conf = readFileSync("asterisk/extensions.conf", "utf8");
    const contexto = conf.split(/^\[from-trunk-audiosocket\]/m)[1]?.split(/^\[/m)[0] ?? "";
    expect(contexto).toMatch(/AudioSocket\([\s\S]*Stasis\(voice-agent,depois-da-ia\)/);
  });
});

describe("quem atende o ramal", () => {
  const ID = "11111111-1111-4111-8111-111111111111";
  const canal = { id: "canal", name: `PJSIP/ramal-${ID}-00000001`, caller: { number: "205" } };

  /** Liga para o ramal e devolve o que ficou no canal e na linha de `voice_calls`. */
  async function liga(quem_atende: string, comCrmAberto: boolean, jaPerdida = false) {
    ari.listarEndpoints.mockResolvedValue(comCrmAberto ? [{ nome: `web-${ID}`, noAr: true }] : []);
    let linha = null as Record<string, unknown> | null;
    const ramal = { id: ID, organization_id: "org-a", user_id: "ana", quem_atende, ai_agent_id: "ag" };
    const admin = {
      from: (tabela: string) => ({
        insert: async (l: Record<string, unknown>) => {
          linha = l;
          return { error: null };
        },
        select: () => {
          const q = {
            eq: () => q,
            is: () => q,
            gte: () => q,
            limit: async () => ({ data: jaPerdida ? [{ id: "c0" }] : [], error: null }),
            maybeSingle: async () => ({ data: tabela === "organizations" ? { status: "active" } : ramal, error: null }),
          };
          return q;
        },
      }),
    } as unknown as SupabaseClient;
    await entradaNoRamal(admin, canal);
    const chamadas = ari.setChannelVariable.mock.calls as unknown as Array<[string, string, string]>;
    const variaveis = Object.fromEntries(chamadas.map(([, k, v]) => [k, v]));
    return { linha, variaveis };
  }

  it("a IA primeiro: atende com o CRM aberto, faz a triagem e pode passar para a pessoa", async () => {
    const { linha, variaveis } = await liga("ia_depois_pessoa", true);
    expect(variaveis).toMatchObject({ RAMAL_FILA: "", DEPOIS_DA_IA: "equipe" });
    expect(variaveis.AUDIOSOCKET_UUID).toBeTruthy();
    expect(linha).toMatchObject({ ai_agent_id: "ag", metadata: { passa_para_equipe: true, triagem: true } });
  });

  it("só a IA: não toca na pessoa nem passa a ligação", async () => {
    const { linha, variaveis } = await liga("ia", true);
    expect(variaveis.RAMAL_FILA).toBe("");
    expect(variaveis.AUDIOSOCKET_UUID).toBeTruthy();
    expect(variaveis.DEPOIS_DA_IA).toBeUndefined();
    expect(linha!.metadata).not.toHaveProperty("passa_para_equipe");
  });

  it("a pessoa primeiro: toca nela, com a IA de reserva e sem devolver a ligação", async () => {
    const { linha, variaveis } = await liga("pessoa_depois_ia", true);
    expect(variaveis).toMatchObject({ RAMAL_FILA: ID, RAMAL_SEGUNDOS: "15" });
    expect(variaveis.AUDIOSOCKET_UUID).toBeTruthy();
    expect(variaveis.DEPOIS_DA_IA).toBeUndefined();
    expect(linha!.metadata).not.toHaveProperty("passa_para_equipe");
  });

  it("só a pessoa: nunca chega na IA; com o CRM fechado devolve ao PABX", async () => {
    const aberto = await liga("pessoa", true);
    expect(aberto.variaveis.AUDIOSOCKET_UUID).toBeUndefined();
    expect(aberto.linha!.ai_agent_id).toBeNull();
    const fechado = await liga("pessoa", false);
    expect(fechado.linha).not.toBeNull();
    // 480, e não 503: com 503 o PABX repete a ligação, e cada repetição virava uma perdida.
    expect(ari.hangupChannel).toHaveBeenCalledWith("canal", "no_answer");
  });

  it("o PABX repetindo a mesma ligação não vira outra no histórico; se agora há quem atenda, toca", async () => {
    expect((await liga("pessoa", false, true)).linha).toBeNull();
    expect(ari.hangupChannel).toHaveBeenCalledWith("canal", "no_answer");
    expect((await liga("pessoa", true, true)).linha).not.toBeNull();
  });

  it("a passagem do ramal vai só para a dona dele, nunca para a equipe", async () => {
    ari.listarEndpoints.mockResolvedValue([{ nome: `web-${ID}`, noAr: true }]);
    const { admin } = banco({ organization_id: "org-a", contact_id: null, metadata: { ramal_id: ID } });
    await depoisDaIa(admin, { id: "canal" });
    expect(gruposDaEquipe).not.toHaveBeenCalled();
    expect(ari.setChannelVariable).toHaveBeenCalledWith("canal", "RAMAL_FILA", ID);
  });

  it("na triagem, a pessoa que não atende devolve a ligação à IA, uma vez só", async () => {
    ari.listarEndpoints.mockResolvedValue([{ nome: `web-${ID}`, noAr: true }]);
    const linha = { id: "c1", organization_id: "org-a", contact_id: null, asterisk_channel_id: "uuid-1" };
    const responde = (metadata: Record<string, unknown>) => {
      const { admin } = banco({ ...linha, metadata });
      const from = admin.from.bind(admin);
      // A leitura devolve a linha; a escrita da marca devolve uma lista, como o PostgREST.
      const update = vi.fn(() => {
        const q: Record<string, unknown> = {};
        q.eq = () => q;
        q.select = async () => ({ data: [linha], error: null });
        return q;
      });
      return { admin: { from: (t: string) => ({ ...(from(t) as object), update }) } as unknown as SupabaseClient, update };
    };
    const primeira = responde({ ramal_id: ID, triagem: true });
    await depoisDaIa(primeira.admin, { id: "canal" });
    expect(primeira.update).toHaveBeenCalledWith({ metadata: { ramal_id: ID, triagem: true, volta_para_ia: true } });
    expect(ari.setChannelVariable).toHaveBeenCalledWith("canal", "RAMAL_FILA", ID);
    expect(ari.setChannelVariable).toHaveBeenCalledWith("canal", "RAMAL_SEGUNDOS", "15");
    expect(ari.setChannelVariable).toHaveBeenCalledWith("canal", "AUDIOSOCKET_UUID", "uuid-1");

    ari.continueDialplan.mockClear();
    await depoisDaIa(responde({ ramal_id: ID, triagem: true, volta_para_ia: true }).admin, { id: "canal" });
    expect(ari.continueDialplan).not.toHaveBeenCalled();
    expect(ari.hangupChannel).toHaveBeenCalledWith("canal", "normal");
  });
});
