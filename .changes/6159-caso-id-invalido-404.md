---
impacto: nada_mudou
secao: corrigido
titulo: Abrir um caso com id inválido responde 404 e mostra "Caso não encontrado." em vez de travar no esqueleto
---

Abrir `/app/ai/cases?caso=<valor-invalido>` ou consultar `GET /api/v1/ai/cases/<id>` com um identificador que não é UUID passa a responder `404` (`not_found`) sem consultar o banco, em vez de falhar com `500`. Na tela de Casos, o painel de detalhe exibe "Caso não encontrado." (ou a mensagem de erro quando a carga falha) em vez de permanecer no esqueleto de carregamento. Contribuição de @pingshengyanyuren-a11y (#6161), a partir da issue #6159.
