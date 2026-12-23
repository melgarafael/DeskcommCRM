import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { getAdapter } from "@/lib/channels";
import {
  CHANNEL_PROVIDER_FZAP,
  PROVIDERS_DE_MENSAGEM,
  PROVIDERS_DE_TELEFONE,
  capabilitiesOf,
  transportaMensagem,
} from "@/lib/channels/capabilities";
import { channelBrand } from "@/lib/channels/presentation";
import { CHANNEL_SESSION_REF_COLUMNS, resolveSessionRef } from "@/lib/channels/session-ref";
import { fonteDeTemplates } from "@/lib/channels/templates-fonte";
import { nomeiaProvider } from "../../scripts/lint-channels.pattern";

describe("canal fzap — vocabulário e seam", () => {
  it("declara o perfil auto-restrição e as capacidades aprovadas", () => {
    const caps = capabilitiesOf(CHANNEL_PROVIDER_FZAP);
    expect(caps).toMatchObject({
      freeformOutsideWindow: true,
      requiresTemplates: false,
      canManageTemplates: false,
      banRisk: true,
      minIntervalMs: null,
      voiceNote: "opus-only",
      groups: "none",
      costPerMessage: false,
      alteraMensagemEnviada: false,
      podeReagir: true,
      transmissao: false,
      phonebook: false,
      whatsappLabels: false,
      statusUpdates: false,
      reportaConversao: false,
      marcaLidasPorMensagem: true,
      confirmaAckPorMensagem: false,
      figurinha: false,
      notaDeVideo: false,
    });
  });

  it("é canal de mensagem, de telefone, e aparece como WhatsApp", () => {
    expect(transportaMensagem("fzap")).toBe(true);
    expect((PROVIDERS_DE_MENSAGEM as readonly string[]).includes("fzap")).toBe(true);
    expect((PROVIDERS_DE_TELEFONE as readonly string[]).includes("fzap")).toBe(true);
    expect(channelBrand({ provider: "fzap" })).toBe("whatsapp");
    expect(fonteDeTemplates("fzap")).toBeNull();
  });

  it("o sessionRef usa o id da instância e cai para a base URL quando o manual não informa id", () => {
    expect(resolveSessionRef({ provider: "fzap", fzap_instance_id: "inst-1", fzap_base_url: "https://a" })).toBe("inst-1");
    expect(resolveSessionRef({ provider: "fzap", fzap_instance_id: null, fzap_base_url: "https://a" })).toBe("https://a");
    expect(CHANNEL_SESSION_REF_COLUMNS).toContain("fzap_instance_id");
    expect(CHANNEL_SESSION_REF_COLUMNS).toContain("fzap_base_url");
  });

  it("o adapter está registrado e os códigos carregam o nome do provider", () => {
    const adapter = getAdapter("fzap");
    expect(adapter.provider).toBe("fzap");
    expect(adapter.codes.notConfigured).toBe("fzap_not_configured");
    expect(adapter.codes.sendFailed).toContain("fzap");
    expect(adapter.codes.throttled).toBe("fzap_throttled");
  });

  it("a catraca reconhece fzap e Fzap, nas formas separada e PascalCase", () => {
    expect(nomeiaProvider("lib/channels/fzap/client")).toBe(true);
    expect(nomeiaProvider("FZAP_BASE_URL")).toBe(true);
    expect(nomeiaProvider("FzapClient")).toBe(true);
    const pattern = readFileSync("scripts/lint-channels.pattern.ts", "utf8");
    expect(pattern).toContain("fzap");
    expect(pattern).toContain("Fzap");
  });
});
