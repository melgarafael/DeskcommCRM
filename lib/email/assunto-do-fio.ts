/**
 * O assunto de uma resposta de e-mail — um prefixo só, nunca uma pilha.
 *
 * ─── Por que isto existe ──────────────────────────────────────────────────
 *
 * `lib/cadencias/worker.ts` monta o assunto do passo "mesma conversa" com
 * `Re: ${assuntoDoPasso}`. Se o passo já nasce com `Re:` — o caso comum, porque
 * quem escreve a cadência copia o assunto da mensagem anterior — a resposta sai
 * `Re: Re: Proposta`, e cada passo seguinte acrescenta mais um. É o mesmo defeito
 * que qualquer cliente de e-mail evita: o prefixo é do FIO, não do texto.
 *
 * ─── Por que aqui, e não no worker ────────────────────────────────────────
 *
 * Quando o e-mail virar canal de atendimento (#1121), o fio passa a ser
 * reconhecido por `Message-ID`/`References`, e o assunto deixa de ser a chave:
 * vira o título visível. Naquele dia esta função continua sendo o que o título
 * usa. Escrever a regra no worker faria ela ser reinventada no canal novo — e as
 * duas versões divergirem no primeiro `ENC:` em português.
 *
 * ─── O que ela deliberadamente NÃO faz ────────────────────────────────────
 *
 * Não decide de quem é a conversa (isso é `Message-ID`/`References`, não assunto),
 * não remove prefixo no meio do texto (`"Proposta Re: valores"` fica como está) e
 * não traduz o prefixo: `Re:` é o que o cliente de e-mail do destinatário espera,
 * em qualquer idioma que ele tenha escrito antes.
 */

/**
 * As marcas de resposta/encaminhamento que aparecem antes dos dois-pontos.
 *
 * A lista não é decorativa: cada uma foi escolha de um cliente de e-mail real —
 * `RES`/`ENC` (português), `AW`/`ANTW` (alemão), `SV` (sueco), `VS` (finlandês),
 * `TR` (turco), `WG` (polonês), `REF` (francês antigo). Sem elas, uma thread
 * respondida do Outlook em alemão volta a empilhar.
 *
 * `R:` (italiano) fica FORA de propósito: é indistinguível de uma sigla de uma
 * letra seguida de dois-pontos, e tirar isso de um assunto legítimo seria pior
 * que deixar `R: Re:` passar.
 */
const MARCA = /^\s*(?:re|res|enc|fwd|fw|aw|antw|sv|vs|tr|wg|ref)\s*(?:[[(]\d+[\])])?\s*:\s*/i;

/**
 * O assunto sem nenhuma marca de resposta na frente.
 *
 * Idempotente por construção: `"Re: Re: X"` e `"Re: X"` devolvem `"X"`. O laço
 * existe porque o caso real do produto tem três marcas na mesma linha
 * (`"RES: ENC: Re: Proposta"`), e `replace` uma vez só deixaria duas.
 */
export function assuntoSemPrefixo(assunto: string | null | undefined): string {
  let atual = (assunto ?? "").trim();
  // O laço tem teto de propósito: o caso real é 1 a 3 marcas, e um assunto
  // patológico (centenas de `Re:`) não pode virar tempo de CPU no caminho de
  // envio. Acima do teto o resto fica — é assunto corrompido de qualquer forma,
  // e o destinatário vê o resíduo em vez de o produto travar.
  for (let voltas = 0; voltas < 64; voltas += 1) {
    const seguinte = atual.replace(MARCA, "");
    if (seguinte === atual) break;
    atual = seguinte.trim();
  }
  return atual;
}

/**
 * O assunto da resposta: `Re: <assunto sem prefixo>`.
 *
 * Assunto vazio (ou só marcas) devolve `Re:` — que é o que o produto já fazia e
 * o que um cliente de e-mail mostra quando a mensagem original não tinha assunto.
 */
export function assuntoDeResposta(assunto: string | null | undefined): string {
  const base = assuntoSemPrefixo(assunto);
  return base ? `Re: ${base}` : "Re:";
}
