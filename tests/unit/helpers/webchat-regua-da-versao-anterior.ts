/**
 * RÉGUA DA VERSÃO ANTERIOR: cópia do `configuracaoDoChatSchema` como ele era na revisão `68c6cfe`,
 * a última ANTES de existir tema por canal.
 *
 * Para que serve. Quem lê `channel_sessions.metadata.webchat` troca a configuração INTEIRA por
 * `{}` quando ela não passa no schema, e o schema é `.strict()`. Se uma versão nova do CRM gravar
 * um campo que a anterior não conhece DENTRO de `webchat`, voltar a imagem faz a conexão perder
 * título, cor, saudação, coleta e aberturas, e o primeiro salvar de quem administra regrava `{}`
 * por cima. Por isso o tema mora numa chave irmã (`webchat_tema`), e `webchat` só pode levar o
 * que esta régua aceita.
 *
 * Os testes passam por aqui tudo o que a versão atual grava em `webchat`. Se alguém voltar a
 * pôr campo novo lá, esta régua recusa e o teste reprova.
 *
 * NÃO atualize esta cópia para "acompanhar" o schema atual: ela é o retrato de uma versão que já
 * está em produção. Ela só muda quando a versão que serve de volta (a que roda em produção
 * antes do deploy) mudar, e aí muda para o schema DAQUELA versão.
 */
import { z } from "zod";

import type { TemaDoChat } from "@/lib/channels/webchat/config";

const campoDaColeta = z.enum(["oculto", "opcional", "obrigatorio"]);

/** `TETO_ANONIMO_MAXIMO` de `lib/channels/teto-do-anonimo.ts` na revisão `68c6cfe`. */
const TETO_ANONIMO_MAXIMO_DA_VERSAO_ANTERIOR = 200;

export const reguaDaVersaoAnterior = z
  .object({
    titulo: z.string().trim().min(1).max(60).optional(),
    saudacao: z.string().trim().min(1).max(500).optional(),
    cor: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
    coleta: z
      .object({
        nome: campoDaColeta,
        telefone: campoDaColeta,
        email: campoDaColeta,
      })
      .partial()
      .strict()
      .optional(),
    pausado: z.boolean().optional(),
    formato: z.enum(["bolha", "painel", "embutido", "pagina"]).optional(),
    posicao: z.enum(["direita", "esquerda"]).optional(),
    avatar_url: z
      .string()
      .trim()
      .max(300)
      .refine((v) => {
        if (v === "") return true;
        try {
          return new URL(v).protocol === "https:";
        } catch {
          return false;
        }
      })
      .optional(),
    auto_abrir_segundos: z.number().int().min(0).max(120).optional(),
    som: z.boolean().optional(),
    respostas_rapidas: z.array(z.string().trim().min(1).max(80)).max(5).optional(),
    aberturas: z
      .array(
        z
          .object({
            botao: z.string().trim().min(1).max(80),
            agent_id: z.string().uuid(),
            texto: z.string().trim().min(1).max(500),
          })
          .strict(),
      )
      .min(1)
      .max(5)
      .optional(),
    teto_anonimo: z.number().int().min(1).max(TETO_ANONIMO_MAXIMO_DA_VERSAO_ANTERIOR).optional(),
  })
  .strict();

/** Uma configuração com TODOS os campos que a versão anterior conhece. */
export const CONFIG_COMPLETA_DA_VERSAO_ANTERIOR = {
  titulo: "Atendimento",
  saudacao: "Olá! Como posso ajudar?",
  cor: "#0b3d91",
  coleta: { nome: "obrigatorio", telefone: "opcional", email: "oculto" },
  pausado: false,
  formato: "painel",
  posicao: "esquerda",
  avatar_url: "https://cdn.example.com/avatar.gif",
  auto_abrir_segundos: 30,
  som: true,
  respostas_rapidas: ["Sim", "Não"],
  aberturas: [{ botao: "Vendas", agent_id: "11111111-1111-4111-8111-111111111111", texto: "Oi" }],
  teto_anonimo: 50,
} as const;

/** Um tema com TODOS os campos do tema por canal. */
export const TEMA_COMPLETO: TemaDoChat = {
  bolha: { texto: "Olá! Como posso ajudar?", imagem_url: "https://cdn.example.com/mascote.png", cor: "#0b3d91" },
  cor_secundaria: "#ff5500",
  fonte: "sora",
  mostrar_online: true,
  avatar_tamanho: "grande",
  mostrar_digitando: true,
  subtitulo: "Atendimento · resposta em minutos",
  boas_vindas_titulo: "Olá! Eu sou o assistente",
  placeholder: "Escreva o que você precisa…",
  atalhos: [
    { rotulo: "Quero um orçamento", icone: "obra" },
    { rotulo: "Falar com uma pessoa", icone: "telefone", secundario: true },
  ],
  aceite_ao_enviar: true,
  texto_sobre_cor: "claro",
};
