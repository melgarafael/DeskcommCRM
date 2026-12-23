import { beforeEach, describe, expect, it, vi } from "vitest";
import { processRagIndexer } from "@/workers/rag-indexer";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  BindingDeEmbeddingIlegivelError,
  pontoEscolheuServicoCompativel,
  resolverChaveDeEmbedding,
} from "@/lib/ai/embeddings/chave";
import { acquireDebounce } from "@/lib/ai/rag/debounce";

/**
 * O SERVIÇO COMPATÍVEL SEM CHAVE UTILIZÁVEL DEIXA O MATERIAL ESPERANDO COM O
 * MOTIVO DELE (#6883).
 *
 * `resolverChaveDeEmbedding` devolve null quando o ponto escolheu o serviço
 * compatível com OpenAI e a chave dele não pode ser usada — nada é enviado a
 * outro provedor. O indexador não marca erro: deixa o material em
 * `sem_credencial`, reagenda (`retry`) e diz o motivo certo na fonte e na
 * Central. "Cadastre uma chave OpenAI" mandaria a pessoa ao provedor que ela
 * escolheu não usar.
 */

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/ai/embed", () => ({
  embedTexts: vi.fn(),
  SemChaveDeEmbeddingError: class SemChaveDeEmbeddingError extends Error {},
}));
vi.mock("@/lib/ai/embeddings/chave", () => ({
  resolverChaveDeEmbedding: vi.fn(),
  pontoEscolheuServicoCompativel: vi.fn(),
  AVISO_SERVICO_COMPATIVEL_SEM_CHAVE: "AVISO-DO-SERVICO-COMPATIVEL",
  FamiliaDaBaseIlegivelError: class FamiliaDaBaseIlegivelError extends Error {},
  BindingDeEmbeddingIlegivelError: class BindingDeEmbeddingIlegivelError extends Error {},
}));
vi.mock("@/lib/ai/rag/debounce", () => ({ acquireDebounce: vi.fn() }));
vi.mock("@/lib/ai/rag/version", () => ({
  createKnowledgeVersion: vi.fn(),
  markVersionReady: vi.fn(),
  markVersionFailed: vi.fn(),
  activateVersion: vi.fn(),
}));

const FONTE = {
  id: "ks-doc",
  organization_id: "org-1",
  agent_id: null,
  source_type: "documento",
  name: "Tabela de preços",
  status: "ready",
  is_active: true,
  source_metadata: { blob_path: "org-1/0f8c1d2e-3a4b-4c5d-8e6f-7a8b9c0d1e2f.pdf", filename: "tabela.pdf", ext: "pdf" },
};

const EVENTO = {
  id: "ev-1",
  organization_id: "org-1",
  event_type: "knowledge_source.updated",
  entity_kind: "ai_knowledge_source",
  entity_id: "ks-doc",
  payload: { knowledge_source_id: "ks-doc" },
  metadata: {},
  created_at: new Date().toISOString(),
};

let fonteDaVez: typeof FONTE = FONTE;
let carimbos: Array<Record<string, unknown>> = [];
let avisos: Array<Record<string, unknown>> = [];

beforeEach(() => {
  vi.clearAllMocks();
  fonteDaVez = FONTE;
  carimbos = [];
  avisos = [];

  vi.mocked(createAdminClient).mockReturnValue({
    from: (tabela: string) => {
      if (tabela === "ai_knowledge_sources") {
        const leitura = {
          select: () => leitura,
          eq: () => leitura,
          maybeSingle: () => Promise.resolve({ data: fonteDaVez, error: null }),
        };
        return {
          ...leitura,
          update: (campos: Record<string, unknown>) => {
            carimbos.push(campos);
            const escrita = { eq: () => escrita, then: (ok: (v: unknown) => void) => ok({ error: null }) };
            return escrita;
          },
        };
      }
      if (tabela === "agent_inbox_items") {
        const leitura = {
          select: () => leitura,
          eq: () => leitura,
          is: () => leitura,
          maybeSingle: () => Promise.resolve({ data: null, error: null }),
        };
        return {
          ...leitura,
          insert: (linha: Record<string, unknown>) => {
            avisos.push(linha);
            return Promise.resolve({ error: null });
          },
        };
      }
      throw new Error(`tabela não dublada no teste: ${tabela}`);
    },
  } as never);

  vi.mocked(acquireDebounce).mockResolvedValue(true as never);
  vi.mocked(resolverChaveDeEmbedding).mockResolvedValue(null);
});

describe("rag-indexer — serviço compatível sem chave utilizável", () => {
  it("espera com o motivo do serviço compatível, sem marcar erro", async () => {
    vi.mocked(pontoEscolheuServicoCompativel).mockResolvedValue(true);
    const resultado = await processRagIndexer(EVENTO as never);

    expect(resultado.status).toBe("retry");
    const espera = carimbos.find((c) => c["last_index_status"] === "sem_credencial");
    expect(espera, "a fonte precisa esperar, não falhar").toBeDefined();
    expect(String(espera!["last_index_error"])).toContain("AVISO-DO-SERVICO-COMPATIVEL");
    expect(carimbos.some((c) => c["last_index_status"] === "failed")).toBe(false);
    expect(avisos).toHaveLength(1);
    expect(String(avisos[0]!["body"])).toContain("AVISO-DO-SERVICO-COMPATIVEL");
    expect(String(avisos[0]!["body"])).not.toMatch(/chave OpenAI/);
  });

  it("sem o serviço compatível escolhido, segue o texto de sempre (controle)", async () => {
    vi.mocked(pontoEscolheuServicoCompativel).mockResolvedValue(false);
    const resultado = await processRagIndexer(EVENTO as never);

    expect(resultado.status).toBe("retry");
    const espera = carimbos.find((c) => c["last_index_status"] === "sem_credencial");
    expect(String(espera!["last_index_error"])).toContain("Falta uma chave de embedding");
    expect(String(avisos[0]!["body"])).not.toContain("AVISO-DO-SERVICO-COMPATIVEL");
  });
});

describe("rag-indexer — a escolha do painel não pôde ser lida", () => {
  it("tenta de novo depois, sem indexar, sem marcar erro e sem avisar", async () => {
    vi.mocked(resolverChaveDeEmbedding).mockRejectedValue(
      new BindingDeEmbeddingIlegivelError("org-1", "banco fora"),
    );
    const resultado = await processRagIndexer(EVENTO as never);

    expect(resultado.status).toBe("retry");
    expect(resultado.detail).toBe("binding_de_embedding_ilegivel");
    expect(carimbos.some((c) => c["last_index_status"] === "failed")).toBe(false);
    expect(avisos).toHaveLength(0);
  });
});
