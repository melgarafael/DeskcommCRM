---
impacto: capacidade_nova
secao: corrigido
titulo: O módulo conectado passa a escrever nas áreas em que a organização consentiu
---

Um módulo conectado com consentimento de escrita numa área recebia "sem permissão" em toda escrita,
porque o token dele nunca carrega o escopo de escrita. Agora a escrita vale nas áreas e no modo que
a organização consentiu, com uma pessoa real no contexto e o papel dela respeitado. Fora do
consentido continua recusada, e as recusas de módulo na decisão de acesso ficam registradas na
auditoria com o motivo. Nada a fazer na atualização. Crédito: @webtecnica.
