/**
 * O canal e o nome provisório do visitante do chat no site — num módulo SEM dependências.
 *
 * Moram aqui, e não em `ingest.ts`, porque quem decide se um nome ainda é o provisório
 * (`lib/contacts/nome-informado.ts`, chamado pela ferramenta do agente) não pode importar a
 * ingestão inteira: ela puxa o pós-entrada e, por ele, o motor do agente. `ingest.ts` reexporta
 * os dois, então a fonte continua sendo uma só.
 */

/** `conversations.channel` e `contacts.source` deste canal. */
export const CANAL_WEBCHAT = "webchat";

/** Nome provisório do contato até o visitante informar o dele. */
export const NOME_DO_VISITANTE = "Visitante do site";
