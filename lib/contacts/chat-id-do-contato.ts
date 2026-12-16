/**
 * Identidade do contato → o chatId que o adapter espera ao pedir a foto.
 *
 * A ORDEM daqui é a do resolvedor de chatId do envio de mensagem e de
 * `chatIdOf` (session-reconciler) DEPOIS do passo que só eles têm: o número da última
 * mensagem recebida (Spec 31, B4). Aquele passo é do ENVIO — responder pelo
 * número por onde a pessoa escreveu; aqui a foto é a DA FICHA, então este cron
 * segue no principal de propósito. Do `wa_lid` em diante a ordem é a mesma:
 * `wa_lid` primeiro, `wa_identity` depois, telefone por último. Esta função só
 * lia `wa_identity` — que é GERADA com o telefone antes
 * do lid (migration 0122). Num número BR cujo wa_id não tem o nono dígito, isso
 * produzia `55AA9BBBBCCCC@c.us`, endereço inexistente: o provider devolvia
 * `profilePictureURL: null`, o job carimbava "sem foto" e o avatar nunca vinha.
 * O lid não depende do telefone, por isso vem na frente.
 *
 * ─── O GRUPO NÃO TEM IDENTIDADE DE PESSOA ──────────────────────────────────
 *
 * O contato `kind = 'whatsapp_group'` nasce em `criarContatoDoGrupo`
 * (`lib/grupos/ingest.ts`) sem `wa_identity`, sem `wa_lid` e sem telefone: o
 * único endereço dele está em `source_metadata.group_chat_id` (`…@g.us`). Sem
 * este ramo, o cron de fotos nunca montava um chatId para o grupo e o contato
 * ficava para sempre nas iniciais.
 *
 * O `kind` vem ANTES dos outros campos de propósito: grupo não é pessoa, e um
 * hipotético `wa_identity` na mesma linha não pode trocar o endereço do grupo
 * por um `@lid`/`@c.us` que não existe.
 *
 * Módulo PURO: sem import nenhum, é a régua que o teste de cerca importa.
 */
export interface ContatoDaFoto {
  wa_identity: string | null;
  wa_lid: string | null;
  phone_number: string | null;
  kind?: string | null;
  source_metadata?: { group_chat_id?: unknown } | null;
}

/**
 * `source_metadata.group_chat_id` → `…@g.us`.
 *
 * O id é gravado como o provedor o entrega; os dois formatos reais observados
 * (o moderno de 18 dígitos e o legado `<telefone>-<timestamp>`) já terminam em
 * `@g.us`. Anexar o sufixo quando ele veio sem é só tolerância de leitura; um
 * valor com outro `@` é recusado em vez de virar endereço inventado.
 */
function chatIdDoGrupo(meta: ContatoDaFoto["source_metadata"]): string | null {
  const bruto = meta?.group_chat_id;
  if (typeof bruto !== "string") return null;
  const id = bruto.trim();
  if (!id) return null;
  if (id.endsWith("@g.us")) return id;
  if (id.includes("@")) return null;
  return `${id}@g.us`;
}

export function chatIdDoContato(c: ContatoDaFoto): string | null {
  if (c.kind === "whatsapp_group") return chatIdDoGrupo(c.source_metadata);
  if (c.wa_lid) return `${c.wa_lid}@lid`;
  if (c.wa_identity?.startsWith("lid:")) return `${c.wa_identity.slice(4)}@lid`;
  if (c.wa_identity?.startsWith("phone:")) {
    return `${c.wa_identity.slice(6).replace(/\D/g, "")}@c.us`;
  }
  if (c.phone_number) return `${c.phone_number.replace(/\D/g, "")}@c.us`;
  return null;
}
