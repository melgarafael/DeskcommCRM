/**
 * CONVITE DE EQUIPE PELO WHATSAPP (#5714) — a saída 2 da issue, do começo ao fim.
 *
 * ## O que faltava
 *
 * O convite é um token assinado preso ao e-mail convidado (`lib/team/convites.ts`).
 * A tela Equipe mostra o link em "Copiar link" quando o e-mail não sai, e a única
 * forma de levá-lo ao WhatsApp era colar à mão numa conversa. Quem opera o CRM
 * com vários assinantes pediu o caminho direto: escolher o número conectado, o
 * telefone e mandar.
 *
 * ## Por que reusa a fila do aviso de caso, e não escreve um envio novo
 *
 * O que quebra um envio não é o `sendText`: é a fila de condições antes dele —
 * canal arquivado, canal pausado, canal que só manda modelo aprovado, transporte
 * fora do ar, teto do aquecimento, destino que é um número da própria
 * organização. `enviarAvisoDeTeste` (`lib/escalacao/aviso-de-teste.ts`) já é
 * exatamente essa fila, com as MESMAS portas do motor de aviso. Um envio escrito
 * à parte ficaria verde nas instalações em que a mensagem nunca sai.
 *
 * ## O que este arquivo acrescenta à fila
 *
 * Duas perguntas que só existem para um convite:
 *
 *   1. **O convite está em aberto?** Aceito e revogado não saem por caminho
 *      nenhum. Expirado também não, e por um motivo medido: `linkDeAceite`
 *      assina `exp` com o `expires_at` da linha, então o token de um convite
 *      expirado JÁ NASCE MORTO. Mandá-lo por WhatsApp trocaria o problema de
 *      lugar — o convidado receberia um link que não abre. A recusa tem nome
 *      (`convite_expirado`) e a frase manda reenviar, que é a única saída real.
 *   2. **Este link abre no celular de outra pessoa?** `urlPublicaUsavel`: uma
 *      instalação em `localhost` ou num host privado manda um link que só existe
 *      dentro da máquina. O texto do convite é justamente um link.
 *
 * ## Telefone
 *
 * Vem do formulário (`+E.164`), não da linha do convite: `team_invites` não tem
 * coluna de telefone, e inventar uma migração para uma fatia que já funciona
 * ponta a ponta seria trocar entrega medida por schema novo. Sem persistência, o
 * admin digita o número de novo para reenviar; persisti-lo é o passo seguinte,
 * declarado no PR.
 */
import { rotuloDoPapel, type Role } from "@/lib/auth/types";
import {
  enviarAvisoDeTeste,
  type DepsDoAvisoDeTeste,
  type MotivoDoTeste,
} from "@/lib/escalacao/aviso-de-teste";
import { urlPublicaUsavel } from "@/lib/escalacao/url-publica";
import { traduzir } from "@/lib/i18n/dicionario";
import { preencher } from "@/lib/i18n/idioma-do-aviso";
import type { Idioma } from "@/lib/i18n/idiomas";

import { statusConvite } from "./convite-status";
import { linkDeAceite, type ConviteDeTime } from "./convites";

/**
 * As deps são as MESMAS do aviso de teste: `db` só com as quatro leituras,
 * transporte, pacing, relógio e o endereço público já lido pelo chamador. Um
 * dublê de teste que troque a porta deixa de provar a fila real.
 */
export type DepsDoConvitePeloWhatsapp = DepsDoAvisoDeTeste;

/**
 * `MotivoDoTeste` mais os dois que só um convite produz. O vocabulário é o mesmo
 * da rota: o motivo que chega à tela é o que a pessoa lê, não um `throw`.
 */
export type MotivoDoConvitePeloWhatsapp =
  | "convite_aceito"
  | "convite_revogado"
  | "convite_expirado"
  | "sem_endereco_publico"
  | MotivoDoTeste;

export type ResultadoDoConvitePeloWhatsapp =
  | { enviado: true; destinoMascarado: string; externalId: string | null }
  | {
      enviado: false;
      codigo: MotivoDoConvitePeloWhatsapp;
      /** ISO do instante em que o número volta a poder enviar, quando se sabe. */
      liberaEm?: string;
      /** Causa crua do transporte, TRUNCADA. Nunca vai para auditoria. */
      detalhe?: string;
    };

/**
 * O texto que o convidado recebe.
 *
 * O nome da EMPRESA vem primeiro porque é o que faz a mensagem deixar de
 * parecer golpe: quem recebe um link de convite de um número desconhecido
 * precisa reconhecer a origem antes de tocar nele. A marca entra só como o
 * produto, na mesma frase do e-mail de convite (`lib/email/templates/invite.ts`)
 * — nunca no lugar da empresa: `marcaDaSaida` devolve o nome da instalação, e
 * numa instalação padrão "a equipe de {marca}" saía com o nome do produto.
 */
export function montarConvitePeloWhatsapp(entrada: {
  organizacao: string;
  marca: string;
  idioma: Idioma;
  link: string;
  papel: Role;
}): string {
  const t = (texto: string): string => traduzir(texto, entrada.idioma);
  return [
    `👋 ${entrada.organizacao}: ${t("convite para entrar na equipe")}`,
    "",
    preencher(t("Você foi convidado para a {organizacao} como {papel} no {marca}."), {
      organizacao: entrada.organizacao,
      papel: t(rotuloDoPapel(entrada.papel)),
      marca: entrada.marca,
    }),
    "",
    `${t("Abrir o convite")}: ${entrada.link}`,
    "",
    t(
      "O link é pessoal e só vale para o e-mail que recebeu o convite. Se você não esperava esta mensagem, ignore.",
    ),
  ].join("\n");
}

/**
 * A frase da recusa, no idioma de quem clicou.
 *
 * Existe para a rota não montar mensagem e para o teste poder cobrar que todo
 * motivo tem frase de gente. Chave é o texto em português, como no dicionário.
 */
export function fraseDaRecusa(codigo: MotivoDoConvitePeloWhatsapp, idioma: Idioma): string {
  const t = (texto: string): string => traduzir(texto, idioma);
  switch (codigo) {
    case "convite_aceito":
      return t("Este convite já foi aceito. A pessoa já é membro da equipe.");
    case "convite_revogado":
      return t("Este convite foi revogado. Envie um novo convite.");
    case "convite_expirado":
      return t("Este convite expirou e o link não abre mais. Reenvie o convite e mande de novo.");
    case "sem_endereco_publico":
      return t(
        "O endereço desta instalação não abre fora da rede. Configure o domínio público para mandar o link.",
      );
    case "canal_arquivado":
      return t("A conexão escolhida foi arquivada. Escolha outro número.");
    case "canal_desativado":
      return t("A conexão escolhida está pausada. Reative o número ou escolha outro.");
    case "canal_desconectado":
      return t("O WhatsApp desta conexão está desconectado. Reconecte o número e tente de novo.");
    case "canal_nao_aceita_aviso_livre":
      return t(
        "Esta conexão só envia modelo aprovado e o convite é texto livre. Escolha um número por QR.",
      );
    case "transporte_ausente":
      return t("O serviço de WhatsApp desta instalação não está configurado.");
    case "teto_diario_do_numero":
      return t("Este número já mandou o máximo de mensagens do dia. Tente amanhã.");
    case "espacamento":
      return t("O número acabou de mandar outra mensagem. Tente de novo em alguns segundos.");
    case "destino_invalido":
      return t("Este telefone não é um WhatsApp válido. Confira o número com o código do país.");
    case "destino_da_propria_organizacao":
      return t("Este telefone é de um número conectado da sua conta. Escolha o celular da pessoa.");
    case "falha_no_envio":
      return t("O WhatsApp não aceitou a mensagem agora. Tente de novo em instantes.");
    case "indeterminado":
      return t("Não foi possível falar com o serviço de WhatsApp desta instalação. Tente de novo.");
    case "expirou":
      return t("Este envio ficou tempo demais na fila e foi encerrado. Tente de novo.");
    case "titular_anonimizado":
      return t("O titular deste convite pediu para ser esquecido. Gere um convite novo.");
  }
}

/**
 * Manda o convite em aberto para um telefone, pela conexão escolhida.
 *
 * A ordem dos passos é a da leitura de quem usa: primeiro "este convite ainda
 * vale?", depois "este link abre lá fora?", só então a fila do transporte.
 */
export async function enviarConvitePeloWhatsapp(
  deps: DepsDoConvitePeloWhatsapp,
  entrada: {
    organizationId: string;
    /** O nome da organização, da sessão de quem convida — é quem a mensagem nomeia. */
    organizationName: string;
    channelSessionId: string;
    telefone: string;
    invite: ConviteDeTime;
  },
): Promise<ResultadoDoConvitePeloWhatsapp> {
  const agora = deps.clock().getTime();
  const status = statusConvite(entrada.invite, agora);

  if (status === "aceito") return { enviado: false, codigo: "convite_aceito" };
  if (status === "revogado") return { enviado: false, codigo: "convite_revogado" };
  if (status === "expirado") return { enviado: false, codigo: "convite_expirado" };

  if (!urlPublicaUsavel(deps.urlPublica)) {
    return { enviado: false, codigo: "sem_endereco_publico" };
  }

  const link = linkDeAceite(entrada.invite, deps.urlPublica);

  return enviarAvisoDeTeste(deps, {
    organizationId: entrada.organizationId,
    channelSessionId: entrada.channelSessionId,
    telefone: entrada.telefone,
    // O texto vai pronto, com o link dentro: o aviso de teste monta um texto
    // fixo de "teste de aviso", que não é o que o convidado deve receber.
    corpo: (marca) =>
      montarConvitePeloWhatsapp({
        organizacao: entrada.organizationName,
        marca: marca.nome,
        idioma: marca.idioma,
        link,
        papel: entrada.invite.role,
      }),
  });
}
