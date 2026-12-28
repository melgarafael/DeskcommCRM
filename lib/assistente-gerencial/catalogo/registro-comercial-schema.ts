import { z } from "zod";
import { passoEditarTarefa } from "./tarefas-da-equipe-schema";

const texto = z.string().trim().min(1).max(255);
const pessoa = z.strictObject({ pessoa: texto, negocio: texto.nullable() });
const campo = z.enum(["email", "phone_number", "birthdate", "name"]);
const papel = z.string().trim().min(1).max(40).nullable();
const marcas = z.array(z.string().trim().min(1).max(40)).max(20);
const decisao = z.enum(["won", "lost"]);
const motivo = z.string().trim().min(1).max(250).nullable();
const dado = { campo, valor: texto };
export const lerRegistro = z.discriminatedUnion("fonte", [
  pessoa.extend({ fonte: z.literal("contato") }),
  z.strictObject({
    fonte: z.literal("negocio"),
    negocio: texto,
    pessoa: texto.nullable(),
    situacao: z.enum(["open", "won", "lost"]).nullable(),
  }),
  z.strictObject({ fonte: z.literal("marcadores") }),
  z.strictObject({ fonte: z.literal("conversa_selecionada") }),
]);
const referencia = z.uuid();
export const ajusteRegistro = z.discriminatedUnion("acao", [
  z.strictObject({ acao: z.literal("marcar"), referencia, adicionar: marcas, remover: marcas }),
  z.strictObject({ acao: z.literal("propor_dado"), referencia, ...dado }),
  z.strictObject({
    acao: z.literal("participante"),
    referencia,
    contato: referencia,
    modo: z.enum(["vincular", "desligar"]),
    papel,
  }),
  z.strictObject({ acao: z.literal("encerrar_negocio"), referencia, resultado: decisao, motivo }),
  z.strictObject({ acao: z.literal("retomar_negocio"), referencia, etapa: texto.nullable() }),
  z.strictObject({ acao: z.literal("apagar_tarefa"), referencia }),
]);
const alvo = z.strictObject({
  origem: z.enum(["contato", "negocio", "conversa_selecionada"]),
  id: z.uuid(),
  versao: z.string(),
  nome: texto,
  pessoa: texto,
  ficha: z.uuid(),
  assinatura: z.uuid(),
  marcadores: z.array(z.string()),
  etapa: texto.nullable(),
  situacao: z.string().nullable(),
});
const destino = z.strictObject({ id: z.uuid(), nome: texto });
export const passoRegistro = z.strictObject({
  tipo: z.literal("registro_comercial"),
  operacao: z.uuid(),
  efeito: z.discriminatedUnion("acao", [
    z.strictObject({
      acao: z.literal("marcar"),
      alvo,
      adicionar: marcas,
      remover: marcas,
      depois: marcas,
    }),
    z.strictObject({ acao: z.literal("propor_dado"), alvo, ...dado }),
    z.strictObject({
      acao: z.literal("participante"),
      alvo,
      contato: alvo,
      modo: z.enum(["vincular", "desligar"]),
      papel,
      anterior: z.strictObject({ id: z.uuid(), papel }).nullable(),
    }),
    z.strictObject({
      acao: z.literal("encerrar_negocio"),
      alvo,
      resultado: decisao,
      motivo,
      destino,
    }),
    z.strictObject({ acao: z.literal("retomar_negocio"), alvo, destino }),
    z.strictObject({
      acao: z.literal("apagar_tarefa"),
      alvo: passoEditarTarefa.omit({ tipo: true, operacao: true, depois: true }),
    }),
  ]),
});
export type AlvoRegistro = z.infer<typeof alvo>;
export type PassoRegistro = z.infer<typeof passoRegistro>;
export type AjusteRegistro = z.infer<typeof ajusteRegistro>;
export type ConsultaRegistro = z.infer<typeof lerRegistro>;
export const telaDoRegistro = (p: PassoRegistro["efeito"]) =>
  p.acao === "apagar_tarefa"
    ? "/app/tasks"
    : p.alvo.origem === "contato"
      ? "/app/contacts/" + p.alvo.id
      : p.alvo.origem === "negocio"
        ? "/app/leads/" + p.alvo.id
        : "/app/inbox?id=" + p.alvo.id;
