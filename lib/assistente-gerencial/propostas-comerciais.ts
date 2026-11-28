import { z } from "zod";

export const novoContato = z.strictObject({
  nome: z.string().trim().min(1).max(200),
  email: z.email().max(254).optional(),
  telefone: z
    .string()
    .regex(/^\+\d{8,15}$/)
    .optional(),
});

export type PropostaComercial =
  | { tipo: "contato"; dados: z.infer<typeof novoContato> }
  | {
      tipo: "negocio";
      titulo: string;
      funil: { id: string; nome: string };
      contato: { id: string; nome: string };
    };
