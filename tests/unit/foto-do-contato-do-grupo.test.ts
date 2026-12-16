/**
 * #6287 — a foto do grupo de WhatsApp e o botão de atualizar a foto.
 *
 * Defeito medido na main (`212e6875b2`):
 *  - `lib/grupos/ingest.ts:580-590` cria o contato `kind = 'whatsapp_group'`
 *    só com `source_metadata.group_chat_id`, sem `wa_identity`;
 *  - `app/api/v1/cron/contact-avatars/route.ts:137` excluía o grupo com
 *    `.not("wa_identity", "is", null)`, e `chatIdDoContato` (:97-105) só sabia
 *    montar `@lid` e `@c.us`;
 *  - `components/contacts/AvatarDoContato.tsx` não tinha botão para pedir a
 *    foto de novo (o único atalho era remover a imagem manual).
 *
 * CERCA (`--project cercas`): roda em node, sem banco nem DOM. Importa a régua
 * pura do chatId e lê o código do cron e da ficha com `node:fs`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { chatIdDoContato } from "@/lib/contacts/chat-id-do-contato";

const RAIZ = join(__dirname, "..", "..");

function fonte(caminho: string): string {
  return readFileSync(join(RAIZ, caminho), "utf8");
}

/** Fonte sem comentário: a varredura é do CÓDIGO, não da explicação. */
function codigo(caminho: string): string {
  return fonte(caminho)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

const GRUPO = "120363000000000777@g.us";
const GRUPO_LEGADO = "5511999990000-1600000000@g.us";

describe("chatIdDoContato — grupo de WhatsApp", () => {
  it("monta o chatId do grupo a partir de source_metadata.group_chat_id", () => {
    const grupo = {
      kind: "whatsapp_group",
      wa_identity: null,
      wa_lid: null,
      phone_number: null,
    };

    expect(chatIdDoContato({ ...grupo, source_metadata: { group_chat_id: GRUPO } })).toBe(GRUPO);
    // O formato legado <telefone>-<timestamp>@g.us também é grupo e passa inteiro.
    expect(chatIdDoContato({ ...grupo, source_metadata: { group_chat_id: GRUPO_LEGADO } })).toBe(
      GRUPO_LEGADO,
    );
    // Sem o sufixo, o montador anexa @g.us; sem id, ou com outro domínio, nada.
    expect(
      chatIdDoContato({ ...grupo, source_metadata: { group_chat_id: "120363000000000777" } }),
    ).toBe(GRUPO);
    expect(chatIdDoContato({ ...grupo, source_metadata: {} })).toBeNull();
    expect(chatIdDoContato({ ...grupo, source_metadata: null })).toBeNull();
    expect(chatIdDoContato({ ...grupo, source_metadata: { group_chat_id: "   " } })).toBeNull();
    expect(
      chatIdDoContato({ ...grupo, source_metadata: { group_chat_id: "123@newsletter" } }),
    ).toBeNull();
  });
});

describe("chatIdDoContato — contato comum", () => {
  it("mantém a ordem wa_lid, lid:, phone:, telefone — sem o grupo mudar nada", () => {
    expect(
      chatIdDoContato({
        kind: "person",
        wa_lid: "142704667287623",
        wa_identity: "phone:+5511990000001",
        phone_number: "+5511990000001",
      }),
    ).toBe("142704667287623@lid");
    expect(
      chatIdDoContato({
        wa_lid: null,
        wa_identity: "lid:142704667287623",
        phone_number: null,
      }),
    ).toBe("142704667287623@lid");
    expect(
      chatIdDoContato({
        wa_lid: null,
        wa_identity: "phone:+5511990000001",
        phone_number: null,
      }),
    ).toBe("5511990000001@c.us");
    expect(
      chatIdDoContato({
        wa_lid: null,
        wa_identity: null,
        phone_number: "+5511990000002",
      }),
    ).toBe("5511990000002@c.us");
    expect(chatIdDoContato({ wa_lid: null, wa_identity: null, phone_number: null })).toBeNull();
  });
});

describe("cron de fotos — o grupo entra na varredura e pede pela sessão da conversa", () => {
  const rota = codigo("app/api/v1/cron/contact-avatars/route.ts");

  it("seleciona kind/source_metadata, usa o montador do grupo e não exclui mais por wa_identity", () => {
    expect(rota).toMatch(
      /import\s*\{[^}]*chatIdDoContato[^}]*\}\s*from\s*"@\/lib\/contacts\/chat-id-do-contato"/,
    );
    expect(rota).toContain("chatIdDoContato(c)");
    expect(rota).toMatch(/\.select\([\s\S]*?kind[\s\S]*?source_metadata[\s\S]*?\)/);
    expect(rota).toContain("kind.eq.whatsapp_group");
    // O filtro que deixava o grupo de fora por construção.
    expect(rota).not.toMatch(/\.not\(\s*"wa_identity"\s*,\s*"is"\s*,\s*null\s*\)/);
    // O vencimento de 7 dias continua na mesma varredura: o contato volta à fila.
    expect(rota).toContain("avatar_updated_at.is.null");
    expect(rota).toContain("avatar_updated_at.lt.${cutoff}");
    // A foto é pedida ao adapter da sessão da conversa, com o chatId montado.
    expect(rota).toMatch(/fetchProfilePictureUrl\(\{[\s\S]*?recipient:\s*chatId/);
  });
});

describe("ficha — botão 'Atualizar foto do WhatsApp' respeita a foto manual", () => {
  const componente = codigo("components/contacts/AvatarDoContato.tsx");
  const rotaAvatar = codigo("app/api/v1/contacts/[id]/avatar/route.ts");

  it("mostra o botão só fora de 'manual' e reclama a atualização pelo DELETE que zera o carimbo", () => {
    expect(componente).toContain("Atualizar foto do WhatsApp");
    expect(componente).toMatch(
      /!manual\s*&&\s*\(\s*<Button[\s\S]{0,400}Atualizar foto do WhatsApp/,
    );
    expect(componente).toMatch(
      /async function atualizarDoWhatsapp\(\)[\s\S]{0,700}method:\s*"DELETE"/,
    );
    // O DELETE já existente é o que devolve o contato à fila da varredura.
    // Fora de 'manual' ele preserva o caminho e grava o carimbo mais antigo
    // (comportamento medido em route-manual.test.ts); aqui só a ligação.
    expect(rotaAvatar).toMatch(/avatar_source:\s*ORIGEM_WHATSAPP/);
    expect(rotaAvatar).toContain("new Date(0).toISOString()");
  });
});
