import { describe, expect, it } from "vitest";

import {
  AVISO_ESCRITA,
  AVISO_LEITURA_AMPLA,
  AVISO_SEM_CONFERIR,
  interpretarPrivilegiosOracle,
  type PrivilegiosOracle,
} from "./grants";

function privilegios(extra: Partial<PrivilegiosOracle> = {}): PrivilegiosOracle {
  return { tabela: [], sistema: [], sessao: [], ...extra };
}

describe("interpretarPrivilegiosOracle", () => {
  it("usuário só de leitura em view: sem aviso", () => {
    const p = privilegios({
      tabela: [{ privilegio: "SELECT", dono: "APP", tabela: "V_PEDIDOS", grantable: false }],
      sistema: [{ privilegio: "CREATE SESSION", administrador: false }],
      sessao: ["CREATE SESSION"],
    });
    expect(interpretarPrivilegiosOracle(p)).toBeNull();
  });

  it("READ e CREATE SESSION são inofensivos", () => {
    expect(
      interpretarPrivilegiosOracle(
        privilegios({
          tabela: [{ privilegio: "READ", dono: "APP", tabela: "V", grantable: false }],
          sessao: ["create session"],
        }),
      ),
    ).toBeNull();
  });

  it("privilégios de escrita/administração avisam", () => {
    const privilegiosDeEscrita = [
      "INSERT",
      "UPDATE",
      "DELETE",
      "CREATE TABLE",
      "DROP ANY TABLE",
      "ALTER ANY TABLE",
      "CREATE ANY VIEW",
      "EXECUTE ANY PROCEDURE",
      "CREATE USER",
      "GRANT ANY PRIVILEGE",
      "ALTER SYSTEM",
    ];
    for (const privilegio of privilegiosDeEscrita) {
      expect(
        interpretarPrivilegiosOracle(privilegios({ sistema: [{ privilegio, administrador: false }] })),
        privilegio,
      ).toContain(AVISO_ESCRITA);
    }
  });

  it("INSERT/UPDATE/DELETE em tabela e WITH GRANT OPTION avisam escrita", () => {
    for (const privilegio of ["INSERT", "UPDATE", "DELETE"]) {
      expect(
        interpretarPrivilegiosOracle(
          privilegios({ tabela: [{ privilegio, dono: "APP", tabela: "T", grantable: false }] }),
        ),
        privilegio,
      ).toContain(AVISO_ESCRITA);
    }
    expect(
      interpretarPrivilegiosOracle(
        privilegios({ tabela: [{ privilegio: "SELECT", dono: "APP", tabela: "V", grantable: true }] }),
      ),
    ).toContain(AVISO_ESCRITA);
  });

  it("ADMIN OPTION em privilégio de sistema conta como escrita", () => {
    expect(
      interpretarPrivilegiosOracle(
        privilegios({ sistema: [{ privilegio: "CREATE SESSION", administrador: true }] }),
      ),
    ).toContain(AVISO_ESCRITA);
  });

  it("SELECT ANY TABLE/DICTIONARY é leitura ampla (e não escrita)", () => {
    expect(
      interpretarPrivilegiosOracle(
        privilegios({ sistema: [{ privilegio: "SELECT ANY TABLE", administrador: false }] }),
      ),
    ).toBe(AVISO_LEITURA_AMPLA);
    expect(interpretarPrivilegiosOracle(privilegios({ sessao: ["SELECT ANY DICTIONARY"] }))).toBe(
      AVISO_LEITURA_AMPLA,
    );
  });

  it("privilégio vindo de papel (SESSION_PRIVS) é conferido do mesmo jeito", () => {
    expect(interpretarPrivilegiosOracle(privilegios({ sessao: ["CREATE SESSION", "INSERT ANY TABLE"] }))).toContain(
      AVISO_ESCRITA,
    );
  });

  it("privilégio vazio/não reconhecido pede conferência manual", () => {
    expect(interpretarPrivilegiosOracle(privilegios({ sistema: [{ privilegio: "  ", administrador: false }] }))).toBe(
      AVISO_SEM_CONFERIR,
    );
  });

  it("junta os avisos, escrita primeiro, e nunca passa de 500 caracteres", () => {
    const aviso = interpretarPrivilegiosOracle(
      privilegios({
        sistema: [
          { privilegio: "SELECT ANY TABLE", administrador: false },
          { privilegio: "INSERT ANY TABLE", administrador: true },
        ],
        sessao: [""],
      }),
    )!;
    expect(aviso.indexOf(AVISO_ESCRITA)).toBeLessThan(aviso.indexOf(AVISO_LEITURA_AMPLA));
    expect(aviso.length).toBeLessThanOrEqual(500);
  });
});
