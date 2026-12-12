import { describe, expect, it, vi } from "vitest";

import type { EntradaDeGrupo } from "@/lib/grupos/ingest";
import type { WahaPayload } from "@/lib/waha/envelope";

import {
  JANELA_DO_ACERVO_EM_DIAS,
  TAMANHO_DA_PAGINA_DO_ACERVO,
  TETO_DE_MENSAGENS_DO_ACERVO,
  trazerAcervoDoGrupo,
  type DepsDoAcervo,
  type PaginadorDeMensagens,
  type ResultadoDoAcervo,
} from "./acervo-de-grupo";

const ORG = "11111111-1111-4111-8111-111111111111";
const SESS = "22222222-2222-4222-8222-222222222222";
const GRUPO = "120363000000000000@g.us";
const AGORA = new Date("2026-12-12T12:00:00.000Z");
const contexto = { organizationId: ORG, channelSessionId: SESS, sessionRef: "s1", groupChatId: GRUPO };

const mensagem = (o: Partial<WahaPayload> & { id: string; timestamp: number }): WahaPayload =>
  ({
    body: "oi",
    type: "chat",
    fromMe: false,
    hasMedia: false,
    from: GRUPO,
    participant: "5511900000001@c.us",
    _data: { notifyName: "Maria" },
    ...o,
  }) as WahaPayload;

/**
 * Canal de mentira que devolve as páginas na ordem pedida pelo offset, como o
 * `paginaDeMensagens` de verdade (mais antigo para o mais novo).
 */
function canalDeMentira(paginas: WahaPayload[][]): PaginadorDeMensagens & { chamadas: unknown[] } {
  const chamadas: unknown[] = [];
  return {
    chamadas,
    async paginaDeMensagens(_session, _chatId, opts) {
      chamadas.push(opts);
      const pagina = paginas.shift() ?? [];
      return { mensagens: pagina, lidas: pagina.length };
    },
  };
}

function deps(
  canal: PaginadorDeMensagens | null,
  gravar: (e: EntradaDeGrupo) => Promise<"gravada" | "grupo_desligado" | "duplicada" | "vazia"> = async () => "gravada",
): DepsDoAcervo & { gravadasEm: EntradaDeGrupo[] } {
  const gravadasEm: EntradaDeGrupo[] = [];
  return {
    canal,
    gravadasEm,
    gravar: vi.fn(async (e: EntradaDeGrupo) => {
      gravadasEm.push(e);
      return gravar(e);
    }),
    agora: () => AGORA,
  };
}

describe("trazerAcervoDoGrupo (#5849)", () => {
  it("traz o que o canal guardou, do mais antigo ao mais novo, com a chave de histórico importado", async () => {
    const canal = canalDeMentira([
      [
        mensagem({ id: "m1", timestamp: 1_700_000_000, body: "primeira" }),
        mensagem({ id: "m2", timestamp: 1_700_000_060, fromMe: true, body: "resposta do celular", participant: undefined }),
        mensagem({ id: "m3", timestamp: 1_700_000_120, body: "última" }),
      ],
    ]);
    const d = deps(canal);

    const r = await trazerAcervoDoGrupo(d, contexto);

    expect(r).toEqual({ lidas: 3, gravadas: 3, repetidas: 0, truncado: false, erro: null });
    expect(d.gravadasEm.map((e) => e.externalId)).toEqual(["m1", "m2", "m3"]);
    expect(d.gravadasEm.map((e) => e.direction)).toEqual(["inbound", "outbound", "inbound"]);
    // É a chave que o banco lê para não tratar passado como atendimento (0760).
    for (const e of d.gravadasEm) expect(e.historicoImportado).toBe(true);
    // Eco do celular não tem remetente; recebida tem, pelo mesmo leitor do ao vivo.
    expect(d.gravadasEm[1]!.remetente).toBeNull();
    expect(d.gravadasEm[0]!.remetente).toMatchObject({ name: "Maria" });
    expect(d.gravadasEm[0]).toMatchObject({ organizationId: ORG, channelSessionId: SESS, groupChatId: GRUPO, type: "text" });
  });

  it("pede ao canal a MESMA janela do 'Trazer conversas antigas' (30 dias)", async () => {
    const canal = canalDeMentira([[]]);
    await trazerAcervoDoGrupo(deps(canal), contexto);
    expect(canal.chamadas[0]).toMatchObject({
      desde: Math.floor((AGORA.getTime() - JANELA_DO_ACERVO_EM_DIAS * 86_400_000) / 1000),
      offset: 0,
      limit: TAMANHO_DA_PAGINA_DO_ACERVO,
    });
  });

  it("mensagem que já está no CRM conta como repetida e não é gravada de novo pelo chamador", async () => {
    // O dedup é do caminho de gravação (`external_id`); aqui só se conta o que
    // ele respondeu, para trazer o acervo de novo não virar erro.
    const d = deps(canalDeMentira([[mensagem({ id: "m1", timestamp: 1_700_000_000 })]]), async (e) =>
      e.externalId === "m1" ? "duplicada" : "gravada",
    );
    await expect(trazerAcervoDoGrupo(d, contexto)).resolves.toEqual({
      lidas: 1,
      gravadas: 0,
      repetidas: 1,
      truncado: false,
      erro: null,
    });
  });

  it("grupo desligado no meio do trago: para na hora e diz por quê", async () => {
    const d = deps(
      canalDeMentira([
        [mensagem({ id: "m1", timestamp: 1_700_000_000 }), mensagem({ id: "m2", timestamp: 1_700_000_060 })],
      ]),
      async () => "grupo_desligado",
    );
    const r = await trazerAcervoDoGrupo(d, contexto);
    expect(r.erro).toBe("grupo_desligado");
    expect(r.gravadas).toBe(0);
    // Não insiste na segunda mensagem depois da recusa.
    expect(vi.mocked(d.gravar)).toHaveBeenCalledTimes(1);
  });

  it("reação não é fala: não vira linha no acervo", async () => {
    const d = deps(canalDeMentira([[mensagem({ id: "r1", timestamp: 1_700_000_000, type: "reaction" })]]));
    await trazerAcervoDoGrupo(d, contexto);
    expect(d.gravar).not.toHaveBeenCalled();
  });

  it("mensagem sem id não entra (sem external_id não haveria como não duplicar)", async () => {
    const d = deps(canalDeMentira([[mensagem({ id: undefined as unknown as string, timestamp: 1_700_000_000 })]]));
    await trazerAcervoDoGrupo(d, contexto);
    expect(d.gravar).not.toHaveBeenCalled();
  });

  it("canal não configurado não é exceção: é resultado com erro", async () => {
    const d = deps(null);
    await expect(trazerAcervoDoGrupo(d, contexto)).resolves.toMatchObject({ erro: "canal_indisponivel", lidas: 0 });
  });

  it("canal fora do ar no meio não derruba quem chamou: o que já entrou fica contado", async () => {
    const cheia = Array.from({ length: TAMANHO_DA_PAGINA_DO_ACERVO }, (_, i) =>
      mensagem({ id: `m${i}`, timestamp: 1_700_000_000 + i }),
    );
    const canal: PaginadorDeMensagens = {
      paginaDeMensagens: vi
        .fn()
        .mockResolvedValueOnce({ mensagens: cheia, lidas: cheia.length })
        .mockRejectedValueOnce(new Error("canal_messages_502")),
    };
    const d = deps(canal);
    const r: ResultadoDoAcervo = await trazerAcervoDoGrupo(d, contexto);
    expect(r).toMatchObject({ lidas: TAMANHO_DA_PAGINA_DO_ACERVO, erro: "canal_messages_502" });
    expect(r.gravadas).toBe(TAMANHO_DA_PAGINA_DO_ACERVO);
  });

  it("respeita o teto de mensagens e diz que truncou", async () => {
    const pagina = Array.from({ length: TAMANHO_DA_PAGINA_DO_ACERVO }, (_, i) =>
      mensagem({ id: `m${i}`, timestamp: 1_700_000_000 + i }),
    );
    const paginas = Array.from({ length: Math.ceil(TETO_DE_MENSAGENS_DO_ACERVO / TAMANHO_DA_PAGINA_DO_ACERVO) + 1 }, () => [
      ...pagina,
    ]);
    const r = await trazerAcervoDoGrupo(deps(canalDeMentira(paginas)), contexto);
    expect(r.lidas).toBe(TETO_DE_MENSAGENS_DO_ACERVO);
    expect(r.truncado).toBe(true);
  });
});
