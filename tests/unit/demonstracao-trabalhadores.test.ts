import { describe, expect, it } from "vitest";

import { motivoParaRecusar } from "@/scripts/demonstracao-trabalhadores";

const LOCAL = {
  NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
  SUPABASE_SERVICE_ROLE_KEY: "chave-ficticia",
  SUPABASE_DB_URL: "postgresql://postgres:ficticia@127.0.0.1:54322/postgres",
  NEXT_PUBLIC_APP_URL: "http://localhost:3001",
  TRABALHADORES_SECRET: "segredo-ficticio-".repeat(3),
};

describe("pnpm demo:trabalhadores só roda com tudo local", () => {
  it("aceita o ambiente de teste, com ou sem a conexão direta", () => {
    expect(motivoParaRecusar(LOCAL)).toBeNull();
    expect(motivoParaRecusar({ ...LOCAL, SUPABASE_DB_URL: undefined })).toBeNull();
  });

  it.each([
    ["NEXT_PUBLIC_SUPABASE_URL", "https://projeto-ficticio.example"],
    ["SUPABASE_DB_URL", "postgresql://postgres:ficticia@db.example:5432/postgres"],
    ["NEXT_PUBLIC_APP_URL", "https://crm.example"],
    ["NEXT_PUBLIC_SUPABASE_URL", ""],
    ["SUPABASE_SERVICE_ROLE_KEY", ""],
    ["NEXT_PUBLIC_APP_URL", undefined],
    ["TRABALHADORES_SECRET", "curto"],
  ])("recusa %s = %s, e diz qual é", (nome, valor) => {
    expect(motivoParaRecusar({ ...LOCAL, [nome]: valor })).toContain(nome);
  });
});
