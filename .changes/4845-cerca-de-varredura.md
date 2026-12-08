---
impacto: nada_mudou
secao: corrigido
titulo: A cerca das rotas de lista exige o filtro por organização em toda leitura de coleção
---

Comandas e Faturamento mostraram e gravaram dados da outra empresa (#4845): a RLS era piso, não escopo — `fn_user_org_ids()` devolve todas as organizações de que a pessoa é membro, então quem administra duas via as duas misturadas. As rotas foram consertadas e provadas em `tests/helpers/postgrest-de-duas-empresas.ts`, mas nada impedia a próxima rota de listagem de nascer sem o filtro.

Agora uma varredura lê o fonte das rotas de `app/api/v1` (fora `cron/` e `admin/`) e reprova, com arquivo e linha, toda consulta a tabela com `organization_id` que não diga de qual organização está falando. Ela reconhece as formas legítimas — filtro na cadeia, filtro aplicado no construtor logo abaixo, helper declarado — e aceita isenção só com motivo escrito e data; isenção que não casa mais nenhuma consulta reprova. Cinco leituras são isentas hoje, cada uma com o motivo escrito em `ISENCOES`: três são portas de provedor (Meta e as duas do WhatsApp), onde o inquilino vem da própria fonte ou sessão do canal; uma é o histórico de eventos de uma fonte, lido pelo token de uma fonte já conferida com a organização; e uma é a lista de clientes da agência, cujo dono é a agência (`agencia_id`), não a organização do cliente.

O comportamento do produto não muda: é cerca, não conserto. O valor do filtro continua provado pelo teste de duas empresas — ler código não diz se a variável carrega a organização certa.
