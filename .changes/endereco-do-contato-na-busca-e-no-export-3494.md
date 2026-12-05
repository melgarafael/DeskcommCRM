---
impacto: capacidade_nova
secao: adicionado
titulo: A busca de Contatos acha a pessoa pelo endereço, e a exportação leva o endereço
---

A busca de Contatos passa a achar a pessoa pela rua, pelo bairro e pela cidade, digitados com ou sem acento, e também pelo CEP, com ou sem máscara. Antes ela procurava só por nome, e-mail, telefone e CPF, e quem recebia o cliente pelo endereço ("o da Rua XV, 120") não achava o cadastro.

Para quem lê o arquivo exportado: o CSV de contatos passa a ter sete colunas de endereço (rua, número, complemento, bairro, cidade, UF e CEP), e o vCard leva o endereço no campo `ADR`. O importador reconhece as mesmas colunas, então exportar e reimportar devolve o contato inteiro. Se você tem uma planilha ou integração que lê o CSV por posição de coluna, confira as colunas novas.

A atualização acrescenta a coluna de busca às instalações que já existem; nenhuma ação é necessária.

Contribuição de @webtecnica (#3494).
