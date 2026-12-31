---
impacto: nada_mudou
secao: corrigido
titulo: A lista de API Tokens volta a abrir em empresas com muito uso do agente
---

O agente cria um token temporário a cada execução, e todos entravam na lista de Configurações › API Tokens. Com milhares deles, a lista não carregava e parecia vazia. Agora ela traz só os tokens da empresa, e os temporários vencidos passam a ser apagados uma vez por dia. Ficam guardados os que a auditoria ainda cita, para não perder o registro de quem fez o quê. Crédito: @Todoroski22.
