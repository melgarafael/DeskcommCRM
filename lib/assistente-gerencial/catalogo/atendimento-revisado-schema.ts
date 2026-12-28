import { z } from "zod";
const titulo = z.string().trim().min(1).max(80);
const texto = z.string().trim().min(1).max(4096);
const canal = z.string().trim().min(1).max(255);
const escopo = z.enum(["equipe", "pessoal"]);
const trecho = z.string().trim().min(1).max(300);
export const consultaDeAtendimento = [
  z.strictObject({ fonte: z.literal("respostas_rapidas"), titulo: titulo.nullable(), escopo }),
  z.strictObject({
    fonte: z.literal("avisos_do_aparelho"),
    canal,
    exemplo: z.string().trim().min(1).max(1000).nullable(),
  }),
] as const;
export type ConsultaDeAtendimento = z.infer<(typeof consultaDeAtendimento)[number]>;
const criar = z.strictObject({
  acao: z.literal("criar_resposta"),
  titulo,
  escopo,
  texto,
  atalho: z.string().trim().min(1).max(40).nullable(),
  barra: z.boolean(),
});
const editar = z.strictObject({
  acao: z.literal("editar_resposta"),
  titulo,
  escopo,
  texto: texto.nullable(),
  barra: z.boolean().nullable(),
});
const aviso = z.strictObject({
  acao: z.enum(["incluir_excecao", "remover_excecao"]),
  canal,
  trecho,
});
export const ajustesDeAtendimento = [criar, editar, aviso] as const;
export type AjusteDeAtendimento = z.infer<(typeof ajustesDeAtendimento)[number]>;
export const passoAtendimento = z.strictObject({
  tipo: z.literal("configurar_atendimento"),
  id: z.uuid(),
  operacao: z.uuid(),
  versao: z.string().nullable(),
  efeito: z.discriminatedUnion("acao", [
    criar,
    editar.extend({
      anterior: z.string().max(4096),
      barra_anterior: z.boolean(),
      atalho: z.string().nullable(),
    }),
    aviso.extend({ assinatura: z.string(), quantidade: z.number().int().nonnegative() }),
  ]),
});
export type PassoAtendimento = z.infer<typeof passoAtendimento>;
