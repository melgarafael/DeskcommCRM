---
impacto: capacidade_nova
secao: adicionado
titulo: A ligação SIP pode sair por um número (DID) da própria organização
---

Até aqui o número que aparece para quem recebe a ligação era um só por instalação, definido na configuração do servidor, mesmo quando a empresa cadastrava os próprios números em Telefonia. Agora a chamada de saída pode pedir um desses números, por `POST /api/v1/calls` com `fromNumberId`, e a ligação sai por ele. O corpo manda só o identificador do número: o número em si é lido no cadastro da própria organização, então um identificador de outra empresa ou de um número desligado é recusado com `from_number_invalid` antes de a chamada existir. Sem essa escolha, nada muda: a ligação continua saindo pelo número da instalação.

Vale a ressalva do provedor: muitos troncos recusam ou marcam como suspeita uma ligação cujo número de origem não é um número do próprio tronco, e o CRM não tem como conferir isso pelo provedor.

Contribuição de @webtecnica (#6028).
