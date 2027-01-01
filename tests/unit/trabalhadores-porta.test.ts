import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "00000000-0000-4000-8000-0000000000a1";
const estado = vi.hoisted(() => ({ ligada: true, papel: "manager" as string, consultas: 0 }));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (para: string) => {
    throw new Error(`NEXT_REDIRECT ${para}`);
  },
}));
vi.mock("@/lib/auth/server", () => ({
  requireAuth: async () => ({ id: "u1", idioma: "pt-BR" }),
  resolveActiveOrg: async () => ({ orgId: ORG, role: estado.papel }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/organizacao/capacidades", () => ({
  capacidadesDaOrganizacao: async (_db: unknown, org: string) => {
    estado.consultas += 1;
    return org === ORG && estado.ligada ? ["trabalhadores"] : [];
  },
}));
vi.mock("@/lib/instalacao/modulos", () => ({
  moduloLigado: async (_db: unknown, modulo: string, org: string) => modulo === "trabalhadores" && org === ORG && estado.ligada,
}));
vi.mock("@/components/settings/CabecalhoDaSubTela", () => ({ CabecalhoDaSubTela: () => null }));
vi.mock("@/components/trabalhadores/Configuracao", () => ({ Configuracao: () => null }));

import PaginaDeConfiguracao from "@/app/app/settings/trabalhadores/page";
import { idDoEndereco, portaDosTrabalhadores } from "@/app/app/trabalhadores/_porta";

beforeEach(() => Object.assign(estado, { ligada: true, papel: "manager", consultas: 0 }));

describe("a porta das telas", () => {
  it("empresa que ligou: gerente entra", async () => {
    await expect(portaDosTrabalhadores()).resolves.toBeUndefined();
  });
  it("empresa que não ligou: 404", async () => {
    estado.ligada = false;
    await expect(portaDosTrabalhadores()).rejects.toThrow("NEXT_NOT_FOUND");
  });
  it("atendente: 403 sem revelar se a empresa ligou", async () => {
    estado.papel = "agent";
    await expect(portaDosTrabalhadores()).rejects.toThrow("NEXT_REDIRECT /403");
    expect(estado.consultas).toBe(0);
  });
  it("endereço que não é de verdade: 404", async () => {
    await expect(idDoEndereco(Promise.resolve({ id: "../segredo" }))).rejects.toThrow("NEXT_NOT_FOUND");
  });
  it("toda página do módulo passa pela porta antes de qualquer coisa", () => {
    const raiz = join(process.cwd(), "app/app/trabalhadores");
    const paginas = readdirSync(raiz, { recursive: true, encoding: "utf8" }).filter((p) => p.endsWith("page.tsx"));
    expect(paginas.length).toBeGreaterThan(9);
    for (const p of paginas) {
      const corpo = readFileSync(join(raiz, p), "utf8").split("export default async function Page")[1] ?? "";
      expect(corpo.slice(corpo.indexOf(") {") + 3).trimStart().startsWith("await portaDosTrabalhadores();"), p).toBe(true);
    }
  });
});

describe("a tela que liga", () => {
  it("só administrador, e só com o módulo instalado", async () => {
    await expect(PaginaDeConfiguracao()).rejects.toThrow("NEXT_REDIRECT /403");
    estado.papel = "admin";
    await expect(PaginaDeConfiguracao()).resolves.toBeTruthy();
    estado.ligada = false;
    await expect(PaginaDeConfiguracao()).rejects.toThrow("NEXT_NOT_FOUND");
  });
});
