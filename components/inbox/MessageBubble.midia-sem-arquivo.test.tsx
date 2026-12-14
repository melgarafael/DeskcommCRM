/**
 * MÍDIA SEM ARQUIVO NÃO É UM BALÃO SÓ COM A HORA; TEXTO VAZIO NÃO É BALÃO
 * (#6156).
 *
 * ─── O defeito, medido antes do conserto ───────────────────────────────────
 *
 * `MessageBubble` decidia o desenho da mídia por `hasMedia`
 * (`media_url || media_storage_path`). Quando o canal dizia "isto é um áudio"
 * mas a linha chegava sem arquivo — importação de histórico, arquivo que a
 * plataforma não entregou —, o componente caía no caso `!hasMedia` e não
 * desenhava NADA: nem player, nem aviso, nem o de expiração (que exige
 * `metadata.media_status === "expired"`). O balão ficava só com a hora.
 *
 * O mesmo vão aparecia no texto: linha `type === "text"` com `body` vazio
 * (histórico importado) montava a bolha inteira para mostrar apenas a hora.
 *
 * ─── O que este arquivo mede ───────────────────────────────────────────────
 *
 * (a) cada um dos cinco tipos de arquivo SEM `media_url` e SEM
 *     `media_storage_path` mostra o aviso, com o TEXTO EXATO;
 * (b) CONTROLE: o mesmo tipo COM `media_url` mostra a mídia e NÃO o aviso —
 *     sem ele, "avisar em todo mundo" passaria no (a) e destruiria a tela;
 * (c) mídia marcada como expirada continua com o aviso da retenção de hoje, e
 *     não com dois avisos;
 * (d) `text` com corpo vazio, sem mídia/anúncio/localização/apagamento não
 *     renderiza nada;
 * (e) CONTROLE: `text` com corpo continua sendo balão normal;
 * (f) texto vazio COM mídia (áudio sem legenda) continua mostrando a mídia.
 *
 * O texto esperado é o português porque sem provider de idioma o `t()`
 * degrada para a chave — a cobertura do espanhol é do guarda de i18n.
 */
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";

import { MessageBubble } from "./MessageBubble";
import type { Message } from "@/lib/types/messaging";

const AVISO_SEM_ARQUIVO = "O arquivo não está no CRM. Veja no WhatsApp do celular.";

function msg(over: Partial<Message> = {}): Message {
  return {
    id: "m1",
    organization_id: "org1",
    conversation_id: "c1",
    channel_session_id: "s1",
    contact_id: "ct1",
    external_id: null,
    type: "text",
    direction: "inbound",
    status: "delivered",
    ack: null,
    error_code: null,
    error_message: null,
    body: null,
    media_url: null,
    media_mime: null,
    media_size_bytes: null,
    media_storage_path: null,
    sent_via: "external_device",
    sent_by_user_id: null,
    sent_at: "2026-12-08T12:00:00.000Z",
    delivered_at: null,
    read_at: null,
    metadata: {},
    edited_at: null,
    revoked_at: null,
    reply_to_message_id: null,
    created_at: "2026-12-08T12:00:00.000Z",
    ...over,
  };
}

const TIPOS_DE_ARQUIVO = ["audio", "image", "video", "document", "sticker"] as const;

describe("MessageBubble — mídia que chegou sem o arquivo (#6156)", () => {
  // (a) O defeito original: sem arquivo e sem expiração, NADA era desenhado.
  it.each(TIPOS_DE_ARQUIVO)(
    "%s sem media_url e sem media_storage_path mostra o aviso do arquivo ausente",
    (tipo) => {
      render(<MessageBubble message={msg({ type: tipo })} />);
      expect(screen.getByText(AVISO_SEM_ARQUIVO)).toBeInTheDocument();
    },
  );

  // (b) CONTROLE: com arquivo, o aviso não existe e a mídia é que aparece.
  it.each(TIPOS_DE_ARQUIVO)(
    "CONTROLE: %s COM media_url mostra a mídia e não o aviso",
    (tipo) => {
      render(<MessageBubble message={msg({ type: tipo, media_url: "https://cdn.exemplo/m1" })} />);
      expect(screen.queryByText(AVISO_SEM_ARQUIVO)).not.toBeInTheDocument();
      // Cada tipo desenha o seu: só a existência do player importa aqui.
      expect(screen.getByTestId("message-bubble")).toBeInTheDocument();
    },
  );

  it("a legenda continua embaixo do aviso, como embaixo do player", () => {
    render(<MessageBubble message={msg({ type: "image", body: "olha o comprovante" })} />);
    expect(screen.getByText(AVISO_SEM_ARQUIVO)).toBeInTheDocument();
    expect(screen.getByText("olha o comprovante")).toBeInTheDocument();
  });

  // (c) A expiração é outro estado: a poda anulou os campos DE PROPÓSITO. O
  // aviso é o da retenção, com os dias — e nunca os dois ao mesmo tempo.
  it("mídia expirada continua com o aviso da retenção, e só ele", () => {
    render(<MessageBubble message={msg({
      type: "image",
      metadata: { media_status: "expired", media_retention_days: 30 },
    })} />);
    expect(screen.getByText("Mídia apagada pela política de retenção (30 dias)")).toBeInTheDocument();
    expect(screen.queryByText(AVISO_SEM_ARQUIVO)).not.toBeInTheDocument();
  });
});

describe("MessageBubble — texto sem corpo não vira balão (#6156)", () => {
  // (d) O balão vazio do histórico importado: hora e nada mais.
  it("text com body vazio e sem mídia/anúncio/localização não renderiza nada", () => {
    const { container } = render(<MessageBubble message={msg({ type: "text", body: "" })} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("body só de espaços também não renderiza balão", () => {
    const { container } = render(<MessageBubble message={msg({ type: "text", body: "   \n  " })} />);
    expect(container).toBeEmptyDOMElement();
  });

  // (e) CONTROLE: o texto de verdade continua desenhando o balão.
  it("CONTROLE: text com corpo continua sendo balão normal", () => {
    render(<MessageBubble message={msg({ type: "text", body: "bom dia" })} />);
    expect(screen.getByText("bom dia")).toBeInTheDocument();
    expect(screen.getByTestId("message-bubble")).toBeInTheDocument();
  });

  // (f) O corpo vazio não pode esconder a MÍDIA: áudio sem legenda é o caso
  // comum, e o arquivo é o conteúdo da mensagem.
  it("CONTROLE: texto vazio com mídia (áudio sem legenda) continua mostrando a mídia", () => {
    render(<MessageBubble message={msg({ type: "audio", body: null, media_url: "https://cdn.exemplo/a1" })} />);
    expect(screen.getByRole("button", { name: "Reproduzir áudio" })).toBeInTheDocument();
    expect(screen.queryByText(AVISO_SEM_ARQUIVO)).not.toBeInTheDocument();
  });

  // O registro não se esconde: "ocultada no CRM" é o único aviso de que a linha
  // existe, então continua desenhado mesmo sem corpo.
  it("text vazio e oculta no CRM continua mostrando o aviso de ocultação", () => {
    render(<MessageBubble message={msg({
      type: "text",
      body: "",
      metadata: { crm_hidden_at: "2026-12-08T12:05:00.000Z" },
    })} onRestaurar={async () => undefined} />);
    expect(screen.getByText("Mensagem ocultada no CRM")).toBeInTheDocument();
  });
});
