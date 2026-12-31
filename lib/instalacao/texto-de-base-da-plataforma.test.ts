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
  classificarTextoDeBase,
  lerSituacaoDoTextoDeBase,
  lerSituacaoDoTextoDeBaseNoPool,
} from "@/lib/instalacao/texto-de-base-da-plataforma";

const FIXTURE_ANTIGO_PATH = path.join(
  process.cwd(),
  "tests",
  "fixtures",
  "platform-antes-da-v1.22.0.md",
);
const TEXTO_ANTIGO = readFileSync(FIXTURE_ANTIGO_PATH, "utf8");
const TEXTO_ATUAL = readFileSync(PLATFORM_PLAYBOOK_PATH, "utf8");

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
    const hashFixture = createHash("md5").update(TEXTO_ANTIGO, "utf8").digest("hex");
    expect(hashFixture).toBe(MD5_TEXTO_DE_BASE_ANTIGO);
  });

  describe("classificarTextoDeBase", () => {
    it("reconhece o padrão anterior à v1.22.0", () => {
      expect(classificarTextoDeBase(TEXTO_ANTIGO, TEXTO_ATUAL)).toBe("padrao_antigo");
    });

    it("reconhece quando o texto gravado é igual ao da versão instalada", () => {
      expect(classificarTextoDeBase(TEXTO_ATUAL, TEXTO_ATUAL)).toBe("igual");
    });

    it("marca como diferente quando foi personalizado ou é de outra versão", () => {
      expect(classificarTextoDeBase("## Personalizado\nAtenda com clareza.\n", TEXTO_ATUAL)).toBe(
        "diferente",
      );
    });

    it("retorna ausente quando não há conteúdo gravado", () => {
      expect(classificarTextoDeBase(null, TEXTO_ATUAL)).toBe("ausente");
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

    it("é fail-open: erro na query devolve null sem lançar", async () => {
      await expect(
        lerSituacaoDoTextoDeBaseNoPool(poolFalso({ erro: new Error("connection lost") })),
      ).resolves.toBeNull();
    });
  });
});
