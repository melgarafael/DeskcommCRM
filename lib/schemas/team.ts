/**
 * EPIC-09 Team & Permissions — Zod schemas for invite, accept, role change, and api token.
 *
 * Roles are stored as `text` with a check constraint (not enum) on
 * `user_organizations.role` per project doctrine — keep this list in sync
 * with the DB constraint when adding/removing roles.
 */
import { z } from "zod";
import { PAPEIS_ATRIBUIVEIS } from "@/lib/auth/types";
import { interfaceSettingsSchema, interfaceTemDestino } from "@/lib/navigation/interface";

/**
 * Os QUATRO valores do CHECK de `user_organizations.role`. Espelho do banco:
 * `tests/invariants/vocabulario-banco-x-typescript.test.ts` compara esta lista
 * com o CHECK, então ela não encolhe quando a TELA encolhe.
 */
export const ROLES = ["viewer", "agent", "manager", "admin"] as const;
export type Role = (typeof ROLES)[number];

/**
 * O que as rotas que CONCEDEM papel aceitam (#6103) — Atendente e
 * Administrador, a lista de `PAPEIS_ATRIBUIVEIS`.
 *
 * A recusa é aqui, no schema, e não no seletor da tela: convite, criação de
 * pessoa e troca de papel passam todos por ele, e é isso que faz "a Equipe
 * oferece dois papéis" valer também para quem chama a API direto. Os quatro
 * valores de `ROLES` seguem aceitos na LEITURA e na ACEITAÇÃO de convite já
 * emitido — quem é Gerente hoje não perde o vínculo nem o link que já recebeu.
 */
export const papelConcedivelSchema = z.enum(PAPEIS_ATRIBUIVEIS, {
  message:
    "A Equipe oferece dois papéis: Atendente e Administrador. Gerente e Somente leitura continuam valendo para quem já tem o papel, mas não se concedem mais.",
});

export const inviteMemberSchema = z.object({
  invitations: z
    .array(
      z
        .object({
          email: z.string().email(),
          role: papelConcedivelSchema,
          interface_settings: interfaceSettingsSchema.optional(),
        })
        .refine((v) => !v.interface_settings || interfaceTemDestino(v.interface_settings, v.role), {
          message: "Selecione ao menos uma área permitida ao papel.",
          path: ["interface_settings"],
        }),
    )
    .min(1)
    .max(20),
});
export type InviteMemberInput = z.infer<typeof inviteMemberSchema>;

/**
 * Criar a pessoa SEM convite (#3876): a senha provisória é gerada pelo
 * SERVIDOR (`gerarSenhaProvisoria`) e devolvida uma vez; o corpo não carrega
 * senha nenhuma: quem administra não escolhe (nem reaproveita) a senha de
 * outra pessoa.
 *
 * `.strict()`: um `password` no corpo é recusado, não ignorado — cliente antigo
 * que ainda manda a senha descobre na hora que ela não vale.
 *
 * `interface_settings` segue a regra do convite (`interfaceTemDestino`): papel
 * sem nenhuma área permitida abriria uma conta que não abre nada.
 */
export const createTeamUserSchema = z
  .object({
    full_name: z.string().trim().min(2, "Informe o nome da pessoa").max(120),
    email: z.string().email("Email inválido"),
    role: papelConcedivelSchema,
    interface_settings: interfaceSettingsSchema.optional(),
  })
  .strict()
  .refine((v) => !v.interface_settings || interfaceTemDestino(v.interface_settings, v.role), {
    path: ["interface_settings"],
    message: "Selecione ao menos uma área permitida ao papel.",
  });
export type CreateTeamUserInput = z.infer<typeof createTeamUserSchema>;

export const acceptInviteSchema = z.object({
  token: z.string().min(20),
});
export type AcceptInviteInput = z.infer<typeof acceptInviteSchema>;

export const changeRoleSchema = z.object({
  role: papelConcedivelSchema,
});
export type ChangeRoleInput = z.infer<typeof changeRoleSchema>;

export const createApiTokenSchema = z.object({
  name: z.string().min(2).max(100),
  scopes: z.array(z.string()).min(1),
  expires_in_days: z.coerce.number().int().min(1).max(365).optional(),
});
export type CreateApiTokenInput = z.infer<typeof createApiTokenSchema>;
