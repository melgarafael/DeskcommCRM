/**
 * O RÓTULO DO VALOR GUARDADO EM `cpf_encrypted` (issue #2347, item 3).
 *
 * A coluna se chama `cpf_encrypted`, mas NÃO registra o tipo do documento.
 * Numa organização portuguesa o cadastro valida e grava o NIF nela
 * (`contactCreateSchemaDoPais`, `lib/schemas/contacts.ts`), e os CPFs gravados
 * antes de a organização passar do Brasil para Portugal continuam lá. O perfil
 * do país rotula o documento como "NIF" (`lib/legal/perfil-do-pais.ts`), e
 * esses CPFs saíam no PDF do titular como se fossem NIF. Como não há como
 * saber se o que está gravado é CPF ou NIF — a coluna não guarda o tipo —, o
 * rótulo do valor guardado é "NIF ou CPF".
 *
 * A regra depende SÓ do rótulo do país recebido: nada de lista de países aqui.
 * Se o rótulo do país já é "CPF" (Brasil), ele fica como está; qualquer outro
 * rótulo ganha " ou CPF" (Portugal: "NIF ou CPF"; um país hipotético "DNI":
 * "DNI ou CPF"). Rótulo vazio devolve "CPF" — sem deixar um " ou CPF" solto.
 *
 * O ramo do CPF informado na conversa (`pdf-renderer.tsx`) continua "CPF"
 * literal: aquele valor veio da pergunta de roteiro do tipo `cpf`, validada
 * como CPF, e por isso é sempre CPF.
 */
export function rotuloDoValorGuardado(rotuloDoPais: string): string {
  const rotulo = rotuloDoPais.trim();
  if (rotulo === "" || rotulo === "CPF") return "CPF";
  return `${rotulo} ou CPF`;
}
