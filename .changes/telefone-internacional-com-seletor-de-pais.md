---
impacto: capacidade_nova
secao: adicionado
titulo: Telefone com seletor de país (DDI) em todo o CRM
---

Quem atende clientes fora do Brasil não precisa mais digitar o `+595` na mão nem ver o número do Paraguai virar `+55 0981…`. Os campos de telefone do CRM agora têm um combo de países — todos os que existem, com o Brasil e o Paraguai no topo —, que formata o número enquanto se digita e grava sempre o formato internacional (`+595981123456`).

- **Colar `+595 981 123456` (ou `00595…`)** troca o país sozinho e tira o código do campo. O zero na frente do número nacional (`0981…`) é aceito e removido na gravação.
- **Número incompleto ou inválido** mostra "Número inválido para {país}. Exemplo: …", e o formulário não salva o contato sem o telefone em silêncio.
- **Onde há campo sem combo** — formulário do site (webhook de captação), planilha de contatos, Lead Ads, API — o número sem o código do país é lido no **país padrão**: o da fonte de captação, senão o da organização (Configurações › Empresa › País padrão dos telefones), senão o Brasil. A importação de planilha ganhou a opção "País padrão dos números sem DDI", e a tela de cada fonte de captação, o "País padrão dos telefones".
- **API:** `POST` e `PATCH /api/v1/contacts` e `POST /api/v1/contacts/{id}/phones` aceitam o campo opcional `phone_country` (ISO-2, ex.: `PY`) para ler um número sem DDI.

O Brasil continua exatamente como era: DDD + número ganham `+55` e o celular mantém o nono dígito. Quem já usa o produto só no Brasil não precisa mexer em nada; a atualização acrescenta as duas colunas do país padrão (todas começam em Brasil, e organizações com o país legal diferente de Brasil começam com o próprio país). Nenhuma ação é necessária para atualizar.
