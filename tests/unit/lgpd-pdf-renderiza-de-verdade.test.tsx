// @vitest-environment node
/**
 * O PDF DA LGPD É GERADO DE VERDADE — não só a árvore do componente.
 *
 * `lgpd-pdf-controlador.test.tsx` olha a ÁRVORE de propósito (o `@react-pdf`
 * gera bytes válidos mesmo quando descarta o que não entende), e por isso
 * nenhum teste passava pelo motor de PDF. Uma atualização do `@react-pdf` —
 * que puxa `pdfkit` e `fontkit` por baixo, inclusive em saltos de major
 * transitivos — podia quebrar a renderização do documento do Art. 18 II sem
 * nenhum check reprovar (medido no #5409, 28/11).
 *
 * Este teste fecha esse buraco pelo lado que a árvore não alcança: chama o
 * mesmo `renderLgpdPdf` que o `workers/lgpd-export-worker.ts` usa, confere que
 * saiu um PDF e LÊ o texto de volta com o extrator do produto. A razão social
 * com acentos no rodapé é a prova de que o motor de fontes desenhou o texto.
 *
 * O payload é tipado como `ExportPayload`, SEM cast: um campo obrigatório que
 * faltar reprova no typecheck, e não vira um "Cannot read properties of null
 * (reading 'props')" vindo de dentro do `@react-pdf` — que engole o erro do
 * componente e devolve um documento vazio.
 */
import { describe, expect, it } from "vitest";

import { extractPdfText } from "@/lib/ai/rag/extractors/pdf";
import type { ExportPayload } from "@/lib/lgpd/export-collector";
import { renderLgpdPdf } from "@/lib/lgpd/pdf-renderer";

const QUANDO = "2026-08-13T12:00:00.000Z";

function payload(): ExportPayload {
  return {
    request_id: "3f2a9c10-0000-4000-8000-000000000001",
    organization_id: "8c1d4e20-0000-4000-8000-000000000002",
    organization_legal_name: "Bem Viver Serviços Médicos LTDA",
    organization_display_name: "Clínica Bem Viver",
    lei_citada: "LGPD Art. 18, II (Lei nº 13.709/2018)",
    documento_rotulo: "CPF",
    dpo_email: "encarregado@bemviver.com.br",
    generated_at: QUANDO,
    no_local_footprint: true,
    contact: null,
    consents: [],
    conversations: [],
    messages_count_total: 0,
    messages_recent: [],
    leads: [],
    lead_field_proposals: [],
    honorarios_contratos: [],
    honorarios_parcelas: [],
    cobrancas_avulsas: [],
    orders: [],
    activities: [],
    appointments: [],
    sales: [],
    proposals: [],
    tasks: [],
    webhook_captures: [],
    audit_log_extract: [],
    meeting_deliveries: [],
    voice_calls: [],
    prospecting_candidates: [],
    cases: [],
    case_events: [],
    case_chat_messages: [],
    checkpoints: [],
    passagens: [],
    avisos_de_caso: [],
    demandas: [],
    campaign_recipients: [],
    campaign_suppressions: [],
    channel_session_groups: [],
    group_messages_authored: [],
    appointment_notices: [],
  };
}

describe("PDF da LGPD gerado pelo motor de verdade", () => {
  it("sai um PDF, e o rodapé nomeia o controlador com os acentos desenhados", async () => {
    const pdf = await renderLgpdPdf(payload(), { unsignedWarning: true });

    expect(pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");

    const texto = await extractPdfText(pdf);
    expect(texto).toContain("Controlador: Bem Viver Serviços Médicos LTDA");
  }, 60_000);
});
