---
impacto: capacidade_nova
secao: adicionado
titulo: Conexões › Grupos: a lista vazia explica a hipótese e oferece "Liberar a leitura de grupos"
---

A aba **Conexões › Grupos** não conclui mais "o número não está em grupo nenhum"
a partir de uma lista vazia, e o conserto passou a existir dentro do CRM.

- **A causa só aparece quando é verdadeira.** A rota lê `ignore.groups` e o
  acervo (`noweb.store`) da sessão e devolve `meta.causa` (código
  `ignore_groups_ligado`) apenas com os **dois** ligados — só `ignore.groups` é
  o estado padrão de toda sessão e não esconde grupo nenhum. O texto fala em
  *"pode estar escondendo os grupos"*: o mecanismo dentro do canal é hipótese
  da issue, não medição.
- **Nova ação na aba: "Liberar a leitura de grupos".** Com o mesmo aviso de
  volume de ligar o primeiro grupo, ela abre o filtro desta conexão e
  **registra a decisão no CRM** (`channel_sessions.metadata`, sem migration).
  A (re)conexão do número — conectar, reativar e reconectar —
  **respeita** o registro: sem ele, `sincronizarRecebimentoDeGrupos` voltava o
  filtro para `true` com zero grupos ligados e desfazia o conserto.
- Desligar o último grupo ligado desfaz a liberação (o número volta a ignorar
  grupos), para a chave não ser de mão única.
- Lista vazia com o filtro desligado, com o acervo desligado ou com a leitura do
  canal falhando: nada é declarado — "Nenhum grupo encontrado", sem causa
  inventada.
- Cada conexão continua sendo de uma organização: a rota usa a organização da
  sessão autenticada e a gravação filtra `organization_id`.

O que segue aberto: a prova de que desligar o filtro faz os grupos aparecerem
nesta versão do WAHA com o store já vazio — a issue não mediu.
