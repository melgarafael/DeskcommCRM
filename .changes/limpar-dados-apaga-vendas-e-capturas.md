---
impacto: nada_mudou
secao: corrigido
titulo: Limpar dados de teste não para mais no meio quando há venda registrada, e apaga recebimentos, capturas e ligações
---

O botão **Limpar dados de teste** apagava os negócios e depois os contatos, mas deixava de fora quatro tabelas que guardam dado do lead. Uma delas fazia o reset **parar no meio**: a venda registrada exige um negócio ou um contato, e quando os dois sumiam o banco recusava a limpeza, com os negócios já apagados e os contatos de pé. As outras três deixavam para trás recebimentos de pagamento, capturas de formulário e webhook (com nome, telefone e e-mail captados) e ligações de voz (com telefone e transcrição).

Agora vendas, recebimentos, capturas de lead e ligações entram na limpeza, na prévia que a tela mostra antes de confirmar e no texto da zona de perigo, nos quatro idiomas. A configuração do CRM continua intacta: funis, etapas, agentes, canais, tokens e as demais configurações não são tocados, e a limpeza segue só na organização de quem está logado.
