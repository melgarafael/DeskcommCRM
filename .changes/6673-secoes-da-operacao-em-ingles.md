---
impacto: nada_mudou
secao: corrigido
titulo: Operação do dia e relatórios salvos mostram em inglês as seções e as tabelas
---

Com o idioma em English, a parte de baixo da tela Operação › Operação do dia e o relatório salvo de um dia deixam de mostrar em português os títulos das seções, os contadores, os cabeçalhos das tabelas e as mensagens de lista vazia e de falha. As 35 frases de `components/operacao/SecoesDaOperacao.tsx` passam a ter linha em `lib/i18n/traducoes/en.json`, e o teste da tela passa a varrer esse componente. Com o idioma em português, nada muda. Contribuição de @tadatrolai (#6696, a partir da #6673).
