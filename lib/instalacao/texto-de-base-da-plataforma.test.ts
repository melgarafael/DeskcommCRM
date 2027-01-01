// @vitest-environment node
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";
import { describe, expect, it, vi } from "vitest";

import { PLATFORM_PLAYBOOK_PATH } from "@/lib/agent-engine/agent/playbook-seed";
import {
  MD5_TEXTO_DE_BASE_ANTIGO,
  MD5_TEXTO_DE_BASE_DESTA_VERSAO,
  classificarTextoDeBase,
  lerSituacaoDoTextoDeBase,
  lerSituacaoDoTextoDeBaseNoPool,
} from "@/lib/instalacao/texto-de-base-da-plataforma";
import { logger } from "@/lib/logger";

const FIXTURE_ANTIGO_PATH = path.join(
  process.cwd(),
  "tests",
  "fixtures",
  "platform-antes-da-v1.22.0.md",
);
const TEXTO_ANTIGO = readFileSync(FIXTURE_ANTIGO_PATH, "utf8");
const TEXTO_ATUAL = readFileSync(PLATFORM_PLAYBOOK_PATH, "utf8");
const FONTE_DO_MODULO = readFileSync(
  path.join(process.cwd(), "lib", "instalacao", "texto-de-base-da-plataforma.ts"),
  "utf8",
);

function md5(texto: string): string {
  return createHash("md5").update(texto, "utf8").digest("hex");
}

function supabaseFalso(opts: {
  ponteiro?: { version_id: string } | null;
  errPonteiro?: { code: string; message: string };
  versao?: { content: string } | null;
  errVersao?: { code: string; message: string };
}): SupabaseClient {
  const from = vi.fn((tabela: string) => {
    const elo = {
      select: () => elo,
      is: () => elo,
      eq: () => elo,
      maybeSingle: async () => {
        if (tabela === "playbook_pointers") {
          return { data: opts.ponteiro ?? null, error: opts.errPonteiro ?? null };
        }
        return { data: opts.versao ?? null, error: opts.errVersao ?? null };
      },
    };
    return elo;
  });
  return { from } as unknown as SupabaseClient;
}

function poolFalso(opts: { rows?: Array<{ content: string }>; erro?: Error }): pg.Pool {
  return {
    query: vi.fn(async () => {
      if (opts.erro) throw opts.erro;
      return { rows: opts.rows ?? [] };
    }),
  } as unknown as pg.Pool;
}

describe("texto-de-base-da-plataforma (#7034)", () => {
  it("o MD5 do padrão antigo bate com a fixture real anterior à v1.22.0", () => {
    expect(md5(TEXTO_ANTIGO)).toBe(MD5_TEXTO_DE_BASE_ANTIGO);
  });

  it("a constante desta versão é o MD5 do platform.md atual", () => {
    const real = md5(TEXTO_ATUAL);
    expect(
      MD5_TEXTO_DE_BASE_DESTA_VERSAO,
      `o platform.md mudou: cole em MD5_TEXTO_DE_BASE_DESTA_VERSAO o hash novo "${real}"`,
    ).toBe(real);
  });

  it("o módulo não lê arquivo: sem node:fs nem playbook-seed (rastreio do build)", () => {
    expect(FONTE_DO_MODULO).not.toContain("node:fs");
    expect(FONTE_DO_MODULO).not.toContain("playbook-seed");
  });

  describe("classificarTextoDeBase", () => {
    it("reconhece o padrão anterior à v1.22.0", () => {
      expect(classificarTextoDeBase(TEXTO_ANTIGO)).toBe("padrao_antigo");
    });

    it("reconhece quando o texto gravado é igual ao da versão instalada", () => {
      expect(classificarTextoDeBase(TEXTO_ATUAL)).toBe("igual");
    });

    it("marca como diferente quando foi personalizado ou é de outra versão", () => {
      expect(classificarTextoDeBase("## Personalizado\nAtenda com clareza.\n")).toBe("diferente");
    });

    it("retorna ausente quando não há conteúdo gravado", () => {
      expect(classificarTextoDeBase(null)).toBe("ausente");
    });
  });

  describe("lerSituacaoDoTextoDeBase (Supabase)", () => {
    it("detecta padrão antigo apontado pelo ponteiro global", async () => {
      const db = supabaseFalso({
        ponteiro: { version_id: "ver-antiga" },
        versao: { content: TEXTO_ANTIGO },
      });
      await expect(lerSituacaoDoTextoDeBase(db)).resolves.toBe("padrao_antigo");
    });

    it("detecta quando já está igual à versão instalada", async () => {
      const db = supabaseFalso({
        ponteiro: { version_id: "ver-atual" },
        versao: { content: TEXTO_ATUAL },
      });
      await expect(lerSituacaoDoTextoDeBase(db)).resolves.toBe("igual");
    });

    it("retorna ausente quando não existe ponteiro global", async () => {
      const db = supabaseFalso({ ponteiro: null });
      await expect(lerSituacaoDoTextoDeBase(db)).resolves.toBe("ausente");
    });

    it("é fail-open: erro no banco devolve null sem lançar", async () => {
      const db = supabaseFalso({
        errPonteiro: { code: "57014", message: "statement timeout" },
      });
      await expect(lerSituacaoDoTextoDeBase(db)).resolves.toBeNull();
    });

    it("é fail-open: erro ao ler versão devolve null sem lançar", async () => {
      const db = supabaseFalso({
        ponteiro: { version_id: "ver-1" },
        errVersao: { code: "42501", message: "permission denied" },
      });
      await expect(lerSituacaoDoTextoDeBase(db)).resolves.toBeNull();
    });
  });

  describe("lerSituacaoDoTextoDeBaseNoPool (worker)", () => {
    it("classifica padrão antigo, igual, diferente e ausente", async () => {
      await expect(lerSituacaoDoTextoDeBaseNoPool(poolFalso({ rows: [{ content: TEXTO_ANTIGO }] }))).resolves.toBe("padrao_antigo");
      await expect(lerSituacaoDoTextoDeBaseNoPool(poolFalso({ rows: [{ content: TEXTO_ATUAL }] }))).resolves.toBe("igual");
      await expect(lerSituacaoDoTextoDeBaseNoPool(poolFalso({ rows: [{ content: "## Outro\nTexto.\n" }] }))).resolves.toBe("diferente");
      await expect(lerSituacaoDoTextoDeBaseNoPool(poolFalso({ rows: [] }))).resolves.toBe("ausente");
    });

    it("é fail-open: erro na query devolve null sem lançar e registra no log", async () => {
      const aviso = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
      await expect(
        lerSituacaoDoTextoDeBaseNoPool(poolFalso({ erro: new Error("connection lost") })),
      ).resolves.toBeNull();
      expect(aviso).toHaveBeenCalledWith(
        expect.stringContaining("texto de base"),
        expect.objectContaining({ detalhe: "connection lost" }),
      );
      aviso.mockRestore();
    });
  });
});
