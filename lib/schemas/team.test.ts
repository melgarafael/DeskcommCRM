import { describe, expect, it } from "vitest";

import { PAPEIS_ATRIBUIVEIS, PAPEIS_HUMANOS } from "@/lib/auth/types";
import {
  ROLES,
  changeRoleSchema,
  createTeamUserSchema,
  inviteMemberSchema,
} from "./team";

/**
 * #6103 — "a Equipe oferece dois papéis" tem de valer no schema, não só no
 * `<Select>`.
 *
 * Estes três são os caminhos que CONCEDEM papel (convite da aba Membros,
 * criação de pessoa com senha provisória e troca de papel). O seletor some na
 * tela; a requisição, não. Se o `z.enum` voltasse a aceitar os quatro valores,
 * Gerente nasceria por `curl` na primeira integração que quisesse.
 *
 * O CONTROLE que impede a régua de virar regressão: `ROLES` continua com os
 * quatro do CHECK — é o espelho do banco que
 * `tests/invariants/vocabulario-banco-x-typescript.test.ts` compara, e ele não
 * pode encolher só porque a tela encolheu.
 */
describe("#6103 — papéis que se CONCEDEM", () => {
  it("a lista concedível é Atendente e Administrador", () => {
    expect([...PAPEIS_ATRIBUIVEIS]).toEqual(["agent", "admin"]);
  });

  it("o espelho do banco continua com os quatro papéis humanos", () => {
    expect([...ROLES]).toEqual([...PAPEIS_HUMANOS]);
    expect(ROLES).toContain("manager");
    expect(ROLES).toContain("viewer");
  });

  it("convite recusa `manager` — e a mensagem diz o porquê", () => {
    const r = inviteMemberSchema.safeParse({
      invitations: [{ email: "nova@exemplo.invalid", role: "manager" }],
    });
    expect(r.success).toBe(false);
    if (r.success) return;
    expect(r.error.issues[0]?.message).toContain("Gerente");
  });

  it("convite aceita os dois papéis oferecidos", () => {
    for (const role of PAPEIS_ATRIBUIVEIS) {
      expect(
        inviteMemberSchema.safeParse({ invitations: [{ email: "nova@exemplo.invalid", role }] })
          .success,
      ).toBe(true);
    }
  });

  it("criação de pessoa recusa `viewer` (somente leitura não é opção hoje)", () => {
    const r = createTeamUserSchema.safeParse({
      full_name: "Pessoa Nova",
      email: "nova@exemplo.invalid",
      role: "viewer",
    });
    expect(r.success).toBe(false);
  });

  it("troca de papel recusa `manager` e aceita `admin`", () => {
    expect(changeRoleSchema.safeParse({ role: "manager" }).success).toBe(false);
    expect(changeRoleSchema.safeParse({ role: "admin" }).success).toBe(true);
  });
});
