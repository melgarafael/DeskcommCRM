---
impacto: nada_mudou
secao: corrigido
titulo: Atendimento: o cartão do fornecedor e o modo "Só os seus" em inglês
---

Com a interface em inglês, em Configurações › Distribuição de atendimento dois cartões continuavam em português: o do contato fornecedor no rodízio (a pergunta, a explicação e a chave de distribuir) e o interruptor "Esconder também os contatos de outros vendedores" do modo "Só os seus", com a explicação dele. Na tela por número, os rótulos "Setor de entrada" e "Sem setor de entrada" também ficavam em português. As oito frases passam a ter linha em `lib/i18n/traducoes/en.json`, com o vocabulário que o catálogo já usa: "rotation" para o rodízio, "vendor" para o fornecedor e "department" para o setor. Nada muda para quem usa o sistema em português ou espanhol.

Contribuição de @tadatrolai, a partir da issue #6193.
