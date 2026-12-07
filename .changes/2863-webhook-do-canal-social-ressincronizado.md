---
impacto: capacidade_nova
secao: adicionado
titulo: Redes sociais avisam quando o webhook ficou no domínio antigo e oferecem a ressincronização
---

Quem troca o domínio da instalação continuava com a assinatura de webhook do Instagram e do Facebook apontando para o endereço antigo, e o canal seguia aparecendo como conectado — as mensagens novas paravam de chegar sem nenhum aviso. Agora Conexões › Redes sociais compara a assinatura registrada no provedor com o endereço público atual: quando ela aponta para outro host, o cartão diz **Webhook desalinhado**, mostra as duas origens e destaca o botão **Ressincronizar webhook**, que regrava a URL mantendo o mesmo token e o mesmo segredo, sem arquivar o canal nem desligar os agentes publicados nele. Quando o provedor não tem mais assinatura para o canal, ou quando ela está desativada, o aviso diz o motivo e não oferece uma ação que não resolveria; se o provedor não responder, o cartão avisa que não foi possível verificar em vez de fingir que está tudo bem. O envio não muda: o status gravado no banco continua o mesmo e só o que a tela mostra é corrigido.

Contribuição de @webtecnica (#2863).
