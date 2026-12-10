import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { descreverConformidade } from "@/lib/hotelaria/adaptadores/conformidade";
import { ADAPTADORES, adaptadorDe } from "@/lib/hotelaria/adaptadores/index";
import type { ContextoDoAdaptador } from "@/lib/hotelaria/adaptadores/porta";
import { adaptadorUniversal } from "@/lib/hotelaria/adaptadores/universal";

const ctx: ContextoDoAdaptador = {
  credenciais: null,
  fetch: (() => {
    throw new Error("o adaptador universal não vai à rede");
  }) as unknown as typeof fetch,
  agora: () => new Date("2026-12-10T12:00:00Z"),
  propriedadeId: "propriedade-sintetica",
  mapeamento: {
    lista: "bookings",
    campos: {
      id_externo: { caminho: "id", formato: "texto" },
      status: { caminho: "state" },
      chegada: { caminho: "arrival", formato: "data_iso" },
      saida: { caminho: "departure", formato: "data_iso" },
      "hospede.nome": { caminho: "guest.name" },
      "hospede.telefone": { caminho: "guest.phone", formato: "telefone_br" },
      valor_total_cents: { caminho: "amount", formato: "dinheiro_decimal" },
    },
    status: { booked: "confirmada", in_house: "hospedada" },
  },
};

const booking = {
  id: 4471,
  state: "booked",
  arrival: "2026-12-20T14:00:00-03:00",
  departure: "2026-12-23",
  guest: { name: "Pessoa Sintética", phone: "(31) 99896-6398" },
  amount: 1200.5,
};

// O kit confere que este é o mesmo objeto registrado em ADAPTADORES.universal.
descreverConformidade(adaptadorUniversal, {
  ctx,
  entregasValidas: [
    { corpo: { bookings: [booking] }, cabecalhos: {} },
    { corpo: { bookings: [booking, { ...booking, id: 4472, state: "in_house" }] }, cabecalhos: { "content-type": "application/json" } },
  ],
  entregasInvalidas: [
    { corpo: { bookings: [{ ...booking, state: "Maria Hospede Sintetica" }] }, cabecalhos: {} },
    { corpo: { bookings: [{ ...booking, arrival: "31/02/2026 e Maria Hospede" }] }, cabecalhos: {} },
    { corpo: "não é json de reserva", cabecalhos: {} },
    { corpo: null, cabecalhos: {} },
  ],
});

describe("registro de adaptadores", () => {
  it("o universal está registrado e adaptadorDe acha pelo slug", () => {
    expect(adaptadorDe("universal")).toBe(adaptadorUniversal);
    expect(adaptadorDe("cloudbeds")).toBeNull();
    expect(adaptadorDe("__proto__")).toBeNull();
    expect(adaptadorDe("toString")).toBeNull();
    expect(Object.isFrozen(ADAPTADORES)).toBe(true);
  });

  it("o universal só recebe: não sincroniza nem consulta disponibilidade", () => {
    expect(adaptadorUniversal.sincronizar).toBeUndefined();
    expect(adaptadorUniversal.disponibilidade).toBeUndefined();
  });

  it("o universal entrega o erro do tradutor com índice e campo", async () => {
    const r = await adaptadorUniversal.receber!(ctx, { corpo: { bookings: [booking, { ...booking, state: "?" }] }, cabecalhos: {} });
    expect(r).toEqual({ ok: false, erros: [{ indice: 1, campo: "status", motivo: "valor sem correspondência — mapeie na aba Tradutor" }] });
  });

  it("o kit de conformidade (que importa vitest) só é importado por teste", () => {
    const quem = execFileSync("git", ["grep", "--untracked", "-l", "adaptadores/conformidade", "--", "*.ts", "*.tsx"], { encoding: "utf8" })
      .split("\n")
      .filter(Boolean);
    expect(quem.filter((f) => !f.endsWith(".test.ts"))).toEqual([]);
  });

  it("nenhum adaptador recebe cliente do banco: nada na pasta importa supabase", () => {
    const pasta = join(process.cwd(), "lib/hotelaria/adaptadores");
    const codigo = readdirSync(pasta).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
    expect(codigo.length).toBeGreaterThan(0);
    for (const f of codigo) expect(readFileSync(join(pasta, f), "utf8"), f).not.toMatch(/from\s+["'](?:@supabase\/|@\/lib\/supabase)/);
  });
});
