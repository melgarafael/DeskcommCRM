/**
 * O CARD CLONADO E OS ANEXOS, NA MESMA TRANSAÇÃO (#4544) — contra o Postgres.
 *
 * O defeito que esta fatia fecha não é "o anexo não vai junto" (isso o #4569 já
 * entregou). É o estado INTERMEDIÁRIO: o card nasce, o Storage recusa um
 * arquivo e o pós-venda abre o card sem o voucher. A cópia no bucket não
 * participa de transação de banco; a gravação das LINHAS, sim —
 * `fn_criar_lead_com_anexos` insere o negócio e os anexos de uma vez.
 *
 * O que só o banco pode provar, e este arquivo mede:
 *
 *   1. a função grava o card E as linhas dos anexos, com o `lead_id` do card
 *      novo e o vínculo `clonado_do_attachment_id` com a origem;
 *   2. uma linha de anexo recusada (caminho preso a outro negócio) desfaz o
 *      card INTEIRO — nenhum negócio, nenhum anexo parcial;
 *   3. sem anexos (`[]`), o card nasce normalmente: o controle de sempre.
 */
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

const ORG = "4544b000-0000-4000-8000-00000000000a";
const FUNIL = "4544b000-2222-4000-8000-00000000000a";
const ETAPA = "4544b000-3333-4000-8000-00000000000a";
const LEAD_ORIGEM = "4544b000-4444-4000-8000-00000000000a";
const LEAD_NOVO = "4544b000-4444-4000-8000-00000000000b";
const LEAD_NOVO_COM_ANEXO_RECUSADO = "4544b000-4444-4000-8000-00000000000c";
const LEAD_NOVO_SEM_ANEXOS = "4544b000-4444-4000-8000-00000000000d";
const ANEXO_ORIGEM = "4544b000-5555-4000-8000-00000000000a";
const ANEXO_ORIGEM_BILHETE = "4544b000-5555-4000-8000-00000000000b";

const caminho = (lead: string, arquivo: string) => `${ORG}/leads/${lead}/voucher/${arquivo}`;

/** A linha como `createLeadHandler` a prepara: o que o handler sempre manda. */
function linha(id: string, title: string): string {
  return JSON.stringify({
    id,
    organization_id: ORG,
    pipeline_id: FUNIL,
    stage_id: ETAPA,
    title,
    description: "Seguro e voucher emitidos",
    status: "open",
    source: "manual",
    tags: ["venda-fechada"],
    custom_fields: { destino: "Cancún" },
    source_metadata: {},
  });
}

/** Um anexo já copiado no bucket, no caminho do card NOVO. */
function anexo(lead: string, arquivo: string, origem: string | null): Record<string, unknown> {
  return {
    field_key: "voucher",
    file_name: arquivo,
    file_size: 184320,
    mime_type: "application/pdf",
    storage_path: caminho(lead, arquivo),
    created_by: null,
    clonado_do_attachment_id: origem,
  };
}

function criar(linhaJson: string, anexos: Array<Record<string, unknown>>): string {
  return sql(`
    select public.fn_criar_lead_com_anexos(
      '${ORG}'::uuid,
      '${linhaJson}'::jsonb,
      '${JSON.stringify(anexos)}'::jsonb
    )::text;
  `);
}

function contar(query: string): string {
  return lastLine(sql(query));
}

beforeAll(() => {
  sql(`
    insert into organizations (id, slug, legal_name, display_name, settings)
    values ('${ORG}', 'card-com-anexos-4544', 'Card com Anexos LTDA', 'Card com Anexos', '{}'::jsonb)
    on conflict do nothing;
    insert into crm_pipelines (id, organization_id, name, slug)
    values ('${FUNIL}', '${ORG}', 'Experiência do Cliente', 'experiencia-4544b')
    on conflict do nothing;
    insert into crm_stages (id, organization_id, pipeline_id, name, slug, position)
    values ('${ETAPA}', '${ORG}', '${FUNIL}', 'Onboarding', 'onboarding-4544b', 1000)
    on conflict do nothing;
    insert into crm_leads (id, organization_id, pipeline_id, stage_id, title)
    values ('${LEAD_ORIGEM}', '${ORG}', '${FUNIL}', '${ETAPA}', 'Pacote Cancún — Vendas')
    on conflict do nothing;
  `);
});

beforeEach(() => {
  // Os cards que este arquivo cria, e os anexos deles — a origem fica.
  sql(`
    delete from crm_lead_attachments
     where organization_id = '${ORG}'
       and lead_id in ('${LEAD_NOVO}', '${LEAD_NOVO_COM_ANEXO_RECUSADO}', '${LEAD_NOVO_SEM_ANEXOS}');
    delete from crm_leads
     where organization_id = '${ORG}'
       and id in ('${LEAD_NOVO}', '${LEAD_NOVO_COM_ANEXO_RECUSADO}', '${LEAD_NOVO_SEM_ANEXOS}');
    insert into crm_lead_attachments
      (id, organization_id, lead_id, field_key, file_name, file_size, mime_type, storage_path)
    values
      ('${ANEXO_ORIGEM}', '${ORG}', '${LEAD_ORIGEM}', 'voucher', 'apolice.pdf', 184320,
       'application/pdf', '${caminho(LEAD_ORIGEM, `${ANEXO_ORIGEM}.pdf`)}'),
      ('${ANEXO_ORIGEM_BILHETE}', '${ORG}', '${LEAD_ORIGEM}', 'voucher', 'bilhete.pdf', 92160,
       'application/pdf', '${caminho(LEAD_ORIGEM, `${ANEXO_ORIGEM_BILHETE}.pdf`)}')
    on conflict (id) do nothing;
  `);
});

describe("fn_criar_lead_com_anexos — o card e os anexos na mesma transação (#4544)", () => {
  it("grava o card E as linhas dos anexos, com o lead do card novo e o vínculo com a origem", () => {
    criar(linha(LEAD_NOVO, "Pacote Cancún — pós-venda"), [
      anexo(LEAD_NOVO, "apolice.pdf", ANEXO_ORIGEM),
      anexo(LEAD_NOVO, "bilhete.pdf", ANEXO_ORIGEM_BILHETE),
    ]);

    expect(contar(`select count(*) from crm_leads where id = '${LEAD_NOVO}';`)).toBe("1");
    expect(
      contar(`
        select count(*)::text || '|' || coalesce(string_agg(file_name, ',' order by file_name), '')
          from crm_lead_attachments
         where lead_id = '${LEAD_NOVO}' and clonado_do_attachment_id in ('${ANEXO_ORIGEM}', '${ANEXO_ORIGEM_BILHETE}');
      `),
    ).toBe("2|apolice.pdf,bilhete.pdf");
    // O card herda o título que o handler preparou, e nasce aberto.
    expect(
      contar(`select title || '|' || status from crm_leads where id = '${LEAD_NOVO}';`),
    ).toBe("Pacote Cancún — pós-venda|open");
    // A origem continua com o anexo dela, intocada.
    expect(
      contar(`select count(*) from crm_lead_attachments where id = '${ANEXO_ORIGEM}';`),
    ).toBe("1");
  });

  it("anexo recusado pelo check do caminho: o card INTEIRO é desfeito", () => {
    // O segundo anexo aponta para o caminho da ORIGEM — o mesmo erro que o
    // check `crm_lead_attachments_storage_path_check` recusa em qualquer INSERT.
    const erro = (() => {
      try {
        criar(linha(LEAD_NOVO_COM_ANEXO_RECUSADO, "Pacote Cancún — pós-venda"), [
          anexo(LEAD_NOVO_COM_ANEXO_RECUSADO, "apolice.pdf", ANEXO_ORIGEM),
          anexo(LEAD_ORIGEM, "voucher-do-outro-card.pdf", ANEXO_ORIGEM),
        ]);
        return "";
      } catch (err) {
        return (err as { stderr?: string }).stderr ?? String(err);
      }
    })();

    expect(erro).toContain("crm_lead_attachments_storage_path_check");
    // O defeito da issue era este card: ele existia e o documento não.
    expect(
      contar(`select count(*) from crm_leads where id = '${LEAD_NOVO_COM_ANEXO_RECUSADO}';`),
    ).toBe("0");
    expect(
      contar(`select count(*) from crm_lead_attachments where lead_id = '${LEAD_NOVO_COM_ANEXO_RECUSADO}';`),
    ).toBe("0");
  });

  it("a organização é a do pedido: o jsonb não escolhe onde o card nasce, e o anexo não atravessa", () => {
    // Uma linha que traz OUTRA organização no corpo: o card nasce na `p_org`.
    const outraOrg = "4544b000-0000-4000-8000-00000000000b";
    const comOutraOrg = JSON.stringify({ ...JSON.parse(linha(LEAD_NOVO, "Pacote com org forjada")), organization_id: outraOrg });
    criar(comOutraOrg, []);
    expect(contar(`select organization_id from crm_leads where id = '${LEAD_NOVO}';`)).toBe(ORG);

    // Um anexo com o caminho de OUTRA organização é recusado, e leva o card junto.
    const erro = (() => {
      try {
        criar(linha(LEAD_NOVO_COM_ANEXO_RECUSADO, "Pacote com anexo de fora"), [
          {
            ...anexo(LEAD_NOVO_COM_ANEXO_RECUSADO, "apolice.pdf", ANEXO_ORIGEM),
            storage_path: `${outraOrg}/leads/${LEAD_NOVO_COM_ANEXO_RECUSADO}/voucher/apolice.pdf`,
          },
        ]);
        return "";
      } catch (err) {
        return (err as { stderr?: string }).stderr ?? String(err);
      }
    })();
    expect(erro).toContain("crm_lead_attachments_storage_path_check");
    expect(
      contar(`select count(*) from crm_leads where id = '${LEAD_NOVO_COM_ANEXO_RECUSADO}';`),
    ).toBe("0");
  });

  it("CONTROLE: sem anexos o card nasce normalmente", () => {
    criar(linha(LEAD_NOVO_SEM_ANEXOS, "Pacote sem documento"), []);

    expect(contar(`select count(*) from crm_leads where id = '${LEAD_NOVO_SEM_ANEXOS}';`)).toBe("1");
    expect(
      contar(`select count(*) from crm_lead_attachments where lead_id = '${LEAD_NOVO_SEM_ANEXOS}';`),
    ).toBe("0");
  });
});
