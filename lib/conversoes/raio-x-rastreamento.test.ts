import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  avaliarRastreamentoDoLead,
  lerRaioXDeRastreamento,
  mesclarMetadados,
} from "./raio-x-rastreamento";

describe("mesclarMetadados", () => {
  it("preserva valores válidos do contato quando o lead traz null ou vazio", () => {
    const merged = mesclarMetadados(
      { gclid: "gclid-lead", utm_campaign: null, google_customer_id: "" },
      { utm_campaign: "campanha-contato", google_customer_id: "1234567890" },
    );

    expect(merged.gclid).toBe("gclid-lead");
    expect(merged.utm_campaign).toBe("campanha-contato");
    expect(merged.google_customer_id).toBe("1234567890");
  });
});

describe("avaliarRastreamentoDoLead", () => {
  it("retorna verde quando gclid, utm_campaign, campaignid e google_customer_id chegam", () => {
    const res = avaliarRastreamentoDoLead(
      {
        ad_platform: "google_ads",
        gclid: "Cj0KCQiA123",
        utm_campaign: "promo-abril",
        google_campaign_id: "99887766",
        google_customer_id: "1234567890",
      },
      { exigirGoogleCustomerId: true },
    );

    expect(res.semaforo).toBe("verde");
    expect(res.motivo).toBe("completo");
    expect(res.semSufixoDeUrl).toBe(false);
    expect(res.parametros.gclid).toBe("Cj0KCQiA123");
    expect(res.parametros.utmCampaign).toBe("promo-abril");
    expect(res.parametros.campaignId).toBe("99887766");
    expect(res.parametros.googleCustomerId).toBe("1234567890");
  });

  it("retorna verde para fbclid/fbc com utm_campaign", () => {
    const res = avaliarRastreamentoDoLead({
      ad_platform: "meta_ads",
      ad_click_source: "site",
      fbclid: "IwAR123",
      fbc: "fb.1.1700000000.IwAR123",
      utm_campaign: "meta-lead",
      campaign_id: "445566",
    });

    expect(res.semaforo).toBe("verde");
    expect(res.semSufixoDeUrl).toBe(false);
    expect(res.parametros.fbclid).toBe("IwAR123");
    expect(res.parametros.fbc).toBe("fb.1.1700000000.IwAR123");
    expect(res.parametros.campaignId).toBe("445566");
  });

  it("retorna verde para clique CTWA nativo sem exigir sufixo de URL", () => {
    const res = avaliarRastreamentoDoLead({
      ad_platform: "meta_ads",
      ad_source_id: "ctwa-abc",
      ad_id: "ad-999",
    });

    expect(res.semaforo).toBe("verde");
    expect(res.semSufixoDeUrl).toBe(false);
    expect(res.parametros.ctwaClid).toBe("ctwa-abc");
  });

  it("sinaliza amarelo e semSufixoDeUrl quando gclid chega sem utm_campaign nem campaignid", () => {
    const res = avaliarRastreamentoDoLead({
      gclid: "Cj0KCQiA999",
    });

    expect(res.semaforo).toBe("amarelo");
    expect(res.motivo).toBe("sem_sufixo_de_url");
    expect(res.semSufixoDeUrl).toBe(true);
  });

  it("sinaliza amarelo e semSufixoDeUrl quando fbclid chega sem utm_campaign nem campaignid", () => {
    const res = avaliarRastreamentoDoLead({
      fbclid: "IwAR999",
    });

    expect(res.semaforo).toBe("amarelo");
    expect(res.motivo).toBe("sem_sufixo_de_url");
    expect(res.semSufixoDeUrl).toBe(true);
  });

  it("sinaliza amarelo quando falta google_customer_id em instalação que exige conta", () => {
    const res = avaliarRastreamentoDoLead(
      {
        gclid: "Cj0KCQiA111",
        utm_campaign: "institucional",
      },
      { exigirGoogleCustomerId: true },
    );

    expect(res.semaforo).toBe("amarelo");
    expect(res.motivo).toBe("falta_google_customer_id");
    expect(res.semSufixoDeUrl).toBe(false);
  });

  it("sinaliza amarelo quando chega UTM sem identificador de clique", () => {
    const res = avaliarRastreamentoDoLead({
      utm_source: "google",
      utm_campaign: "marca",
    });

    expect(res.semaforo).toBe("amarelo");
    expect(res.motivo).toBe("utm_sem_clique");
  });

  it("sinaliza amarelo como inferida_por_horario quando não há clique real", () => {
    const res = avaliarRastreamentoDoLead({
      utm_campaign: "busca",
      origem_inferida_por: "horario",
    });

    expect(res.semaforo).toBe("amarelo");
    expect(res.motivo).toBe("inferida_por_horario");
  });

  it("sinaliza vermelho quando não chega clique nem UTM", () => {
    const res = avaliarRastreamentoDoLead({});

    expect(res.semaforo).toBe("vermelho");
    expect(res.motivo).toBe("sem_rastreamento");
    expect(res.semSufixoDeUrl).toBe(false);
  });

  it("macro não resolvida não sai verde: {gclid} e {campaignid} não contam como chegados", () => {
    const tudoMacro = avaliarRastreamentoDoLead({
      gclid: "{gclid}",
      utm_campaign: "{campaignid}",
      campaignid: "{campaignid}",
    });
    expect(tudoMacro.semaforo).toBe("vermelho");

    const campanhaMacro = avaliarRastreamentoDoLead({
      gclid: "Cj0KCQiA123",
      utm_campaign: "{campaignid}",
      campaignid: "{campaignid}",
    });
    expect(campanhaMacro.semaforo).toBe("amarelo");
    expect(campanhaMacro.motivo).toBe("sem_sufixo_de_url");
  });

  it("conta do clique segue o envio: só google_customer_id válido conta, o alias customerid não", () => {
    const base = { gclid: "Cj0KCQiA123", utm_campaign: "promo" };
    const opcoes = { exigirGoogleCustomerId: true };

    const alias = avaliarRastreamentoDoLead({ ...base, customerid: "1234567890" }, opcoes);
    expect(alias.semaforo).toBe("amarelo");
    expect(alias.motivo).toBe("falta_google_customer_id");

    const lixo = avaliarRastreamentoDoLead({ ...base, google_customer_id: "lixo" }, opcoes);
    expect(lixo.semaforo).toBe("amarelo");
    expect(lixo.motivo).toBe("falta_google_customer_id");

    const comHifen = avaliarRastreamentoDoLead({ ...base, google_customer_id: "123-456-7890" }, opcoes);
    expect(comHifen.semaforo).toBe("verde");
  });
});

describe("lerRaioXDeRastreamento", () => {
  it("lê leads de WhatsApp e Webhook, ignora automação não-WhatsApp e calcula totais", async () => {
    const rows = [
      {
        id: "lead-1",
        title: "Maria Silva",
        source: "webhook",
        source_metadata: {
          gclid: "gclid-1",
          utm_campaign: "camp-1",
          google_campaign_id: "111",
          google_customer_id: "222",
        },
        created_at: "2026-12-07T14:00:00Z",
        contacts: {
          name: "Maria Silva",
          phone_number: "+5511999990001",
          source: "webhook",
          source_metadata: {},
        },
      },
      {
        id: "lead-2",
        title: "João Souza",
        source: "automation",
        source_metadata: {},
        created_at: "2026-12-07T13:50:00Z",
        contacts: {
          name: "João Souza",
          phone_number: "+5511999990002",
          source: "whatsapp",
          source_metadata: {
            gclid: "gclid-2",
          },
        },
      },
      {
        id: "lead-3",
        title: "Automação interna",
        source: "automation",
        source_metadata: {},
        created_at: "2026-12-07T13:40:00Z",
        contacts: {
          name: "Outro",
          phone_number: null,
          source: "manual",
          source_metadata: {},
        },
      },
      {
        id: "lead-4",
        title: "Ana Paula",
        source: "whatsapp",
        source_metadata: {},
        created_at: "2026-12-07T13:30:00Z",
        contacts: {
          name: "Ana Paula",
          phone_number: "+5511999990004",
          source: "whatsapp",
          source_metadata: {},
        },
      },
    ];

    const limit = vi.fn().mockResolvedValue({ data: rows, error: null });
    const order = vi.fn().mockReturnValue({ limit });
    const inFn = vi.fn().mockReturnValue({ order });
    const eq = vi.fn().mockReturnValue({ in: inFn });
    const select = vi.fn().mockReturnValue({ eq });
    const from = vi.fn().mockReturnValue({ select });
    const admin = { from } as unknown as SupabaseClient;

    const resumo = await lerRaioXDeRastreamento(admin, "org-1");

    expect(resumo.totais).toEqual({
      total: 3,
      verde: 1,
      amarelo: 1,
      vermelho: 1,
      semSufixoDeUrl: 1,
    });
    expect(resumo.leads.map((l) => [l.id, l.canal, l.semaforo])).toEqual([
      ["lead-1", "webhook", "verde"],
      ["lead-2", "whatsapp", "amarelo"],
      ["lead-4", "whatsapp", "vermelho"],
    ]);
  });
});
