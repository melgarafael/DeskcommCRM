---
impacto: nada_mudou
secao: corrigido
titulo: A escolha do contato do teste em Agentes de IA sai em inglês
---

No painel Testar de Agentes de IA, com o seletor de idioma em «EN», as frases da escolha do contato do teste caíam no português porque faltavam no catálogo `lib/i18n/traducoes/en.json` (a chave é o texto em português já usado por `t()` em `ContatoDoTeste.tsx`, que não mudou). Foram acrescentadas as seis entradas em inglês:

- `Consultar um contato cadastrado (opcional)` → `Look up a saved contact (optional)`
- `Ao selecionar, este teste pode ler os dados desse contato. Nenhuma mensagem é enviada. Nome e telefone de amostra não autorizam essa consulta.` → `Once selected, this test can read this contact's data. No message is sent. Sample name and phone do not authorize this lookup.`
- `Remover contato do teste` → `Remove test contact`
- `Digite pelo menos três caracteres para buscar` → `Type at least three characters to search`
- `Buscando contatos…` → `Searching contacts…`
- `Não foi possível buscar os contatos. Tente novamente.` → `Could not search the contacts. Try again.`

Refs #6811.
