/**
 * A TROCA DE CELULAR NA MESMA CONEXÃO (#5894) — a régua e as três escritas.
 *
 * O defeito: o número novo herdava a idade do anterior, porque
 * `warmup_started_at` só é carimbado no PRIMEIRO `WORKING` e
 * `channel_knobs.number_activated_at` só é escrito pela ficha de ritmo. Aqui se
 * mede o que a troca tem de produzir — e, do outro lado, o que ela NÃO pode
 * produzir (primeiro pareamento e mesmo número com/sem o nono dígito).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

import { audit } from "@/lib/audit";
import { logger } from "@/lib/logger";
import { AVISO_DE_NUMERO_TROCADO, desfechoDoNumeroPareado, reiniciarAquecimentoNaTroca } from "./troca-de-numero";

vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

const ORG = "11111111-1111-4111-8111-111111111111";
const CANAL = "22222222-2222-4222-8222-222222222222";
const AGORA = "2026-11-20T12:00:00.000Z";
const ANTERIOR = "5511988887777";
const NOVO = "5521977776666";

type Linha = Record<string, unknown>;

interface Escrita {
  tipo: "update" | "insert";
  tabela: string;
  dados: Linha;
  filtros: Array<[string, unknown]>;
}

/**
 * Supabase falso, só com o que o módulo usa. O builder é PromiseLike como o de
 * verdade — `await ...update().eq().eq()` executa na hora — e cada escrita fica
 * registrada com seus filtros, para o teste afirmar O QUE foi escrito e PARA
 * QUAL canal, não só que "algo foi escrito".
 */
function banco(opts: { erroKnobs?: boolean; erroAviso?: boolean } = {}) {
  const escritas: Escrita[] = [];

  class Q implements PromiseLike<unknown> {
    private filtros: Array<[string, unknown]> = [];

    constructor(
      private readonly tabela: string,
      private readonly tipo: "update" | "insert",
      private readonly dados: Linha,
    ) {}

    eq(col: string, valor: unknown): this {
      this.filtros.push([col, valor]);
      return this;
    }

    then<R1 = unknown, R2 = never>(
      onOk?: ((v: { data: unknown; error: unknown }) => R1 | PromiseLike<R1>) | null,
      onErr?: ((r: unknown) => R2 | PromiseLike<R2>) | null,
    ): PromiseLike<R1 | R2> {
      escritas.push({ tipo: this.tipo, tabela: this.tabela, dados: this.dados, filtros: this.filtros });
      const erro =
        this.tabela === "channel_knobs" && opts.erroKnobs
          ? { message: "update quebrou" }
          : this.tabela === "agent_inbox_items" && opts.erroAviso
            ? { message: "insert quebrou" }
            : null;
      return Promise.resolve({ data: null, error: erro }).then(onOk, onErr);
    }
  }

  const cliente = {
    from: (tabela: string) => ({
      update: (dados: Linha) => new Q(tabela, "update", dados),
      insert: (dados: Linha) => new Q(tabela, "insert", dados),
    }),
  };

  return { admin: cliente as unknown as SupabaseClient, escritas };
}

const TROCA = {
  organizationId: ORG,
  channelSessionId: CANAL,
  numeroAnterior: ANTERIOR,
  numeroNovo: NOVO,
  agora: AGORA,
  apelido: "Comercial",
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("desfechoDoNumeroPareado", () => {
  it("sem JID utilizável → sem_observacao: nem troca, nem primeiro pareamento", () => {
    expect(desfechoDoNumeroPareado(ANTERIOR, null)).toBe("sem_observacao");
    expect(desfechoDoNumeroPareado(ANTERIOR, "   ")).toBe("sem_observacao");
    expect(desfechoDoNumeroPareado(null, undefined)).toBe("sem_observacao");
  });

  it("conexão sem número gravado → primeiro_pareamento, que NÃO reinicia aquecimento", () => {
    expect(desfechoDoNumeroPareado(null, ANTERIOR)).toBe("primeiro_pareamento");
    expect(desfechoDoNumeroPareado("", ANTERIOR)).toBe("primeiro_pareamento");
  });

  it("mesmo celular com ou sem o nono dígito → mesmo_numero", () => {
    // 13 dígitos × 12: o WhatsApp devolve o wa_id das duas formas.
    expect(desfechoDoNumeroPareado("+5511988887777", "551188887777")).toBe("mesmo_numero");
    expect(desfechoDoNumeroPareado("551188887777", "+5511988887777")).toBe("mesmo_numero");
    // Formatação e prefixo diferentes não são aparelho novo.
    expect(desfechoDoNumeroPareado("+55 (11) 98888-7777", "5511988887777")).toBe("mesmo_numero");
  });

  it("outro celular → numero_novo", () => {
    expect(desfechoDoNumeroPareado(ANTERIOR, NOVO)).toBe("numero_novo");
    // Um dígito a menos no DDD é OUTRO número — a régua canônica não é frouxa
    // com o que não é o caso do nono dígito.
    expect(desfechoDoNumeroPareado("5511988887777", "5511988887770")).toBe("numero_novo");
  });
});

describe("reiniciarAquecimentoNaTroca", () => {
  it("zera a idade do número no canal certo e devolve reiniciado", async () => {
    const { admin, escritas } = banco();

    const desfecho = await reiniciarAquecimentoNaTroca(admin, TROCA);

    expect(desfecho).toBe("reiniciado");
    const knobs = escritas.find((e) => e.tabela === "channel_knobs");
    expect(knobs?.tipo).toBe("update");
    expect(knobs?.dados).toEqual({ number_activated_at: AGORA, updated_at: AGORA });
    // O filtro é o par (org, canal): sem a organização o update atravessaria
    // canais de outras instalações com o mesmo id.
    expect(knobs?.filtros).toEqual([
      ["organization_id", ORG],
      ["channel_session_id", CANAL],
    ]);
  });

  it("abre na Central o aviso com a frase da issue, ligado à conexão", async () => {
    const { admin, escritas } = banco();

    await reiniciarAquecimentoNaTroca(admin, TROCA);

    const aviso = escritas.find((e) => e.tabela === "agent_inbox_items");
    expect(aviso?.tipo).toBe("insert");
    expect(aviso?.dados).toMatchObject({
      organization_id: ORG,
      kind: "channel_number_alert",
      severity: "info",
      title: AVISO_DE_NUMERO_TROCADO,
      ref_kind: "channel_session",
      ref_id: CANAL,
    });
    // A frase é a da issue, palavra por palavra — é o que o operador lê na lista.
    expect(aviso?.dados.title).toBe("Número novo nesta conexão: o ritmo de aquecimento recomeçou");
    // O corpo diz onde declarar a data real: sem isso, quem tem chip antigo não
    // sabe como sair do aquecimento do zero.
    expect(String(aviso?.dados.body)).toContain("ficha de ritmo");
  });

  it("audita channel.numero_trocado com os finais mascarados", async () => {
    const { admin } = banco();

    await reiniciarAquecimentoNaTroca(admin, TROCA);

    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "channel.numero_trocado",
        organizationId: ORG,
        resourceType: "channel_session",
        resourceId: CANAL,
        bypassedRls: true,
        metadata: {
          numero_anterior_final: "7777",
          numero_novo_final: "6666",
          aquecimento: "reiniciado",
        },
      }),
    );
  });

  it("knobs que falham → falhou, aviso mesmo assim, e o audit diz que a idade não voltou", async () => {
    const { admin, escritas } = banco({ erroKnobs: true });

    const desfecho = await reiniciarAquecimentoNaTroca(admin, TROCA);

    expect(desfecho).toBe("falhou");
    // O aviso continua: é ele que leva o operador a olhar o canal.
    expect(escritas.some((e) => e.tabela === "agent_inbox_items")).toBe(true);
    expect(logger.warn).toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ aquecimento: "idade_nao_reiniciada" }),
      }),
    );
  });

  it("aviso que falha não desfaz o ritmo nem lança", async () => {
    const { admin, escritas } = banco({ erroAviso: true });

    await expect(reiniciarAquecimentoNaTroca(admin, TROCA)).resolves.toBe("falhou");
    expect(escritas.find((e) => e.tabela === "channel_knobs")?.dados).toMatchObject({
      number_activated_at: AGORA,
    });
  });
});
