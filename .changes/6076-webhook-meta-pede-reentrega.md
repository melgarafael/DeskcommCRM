---
impacto: nada_mudou
secao: corrigido
titulo: Mensagem do WhatsApp oficial não se perde mais quando o banco falha por um instante
---

Na conexão direta com a Meta, quando o banco recusava a gravação por um instante (lentidão, falta de recurso), o sistema respondia à Meta que a mensagem tinha sido recebida. A Meta não mandava de novo, e a mensagem do cliente não aparecia em lugar nenhum. Agora, nesse caso, o sistema pede a reentrega, e a mensagem entra quando o banco volta, uma vez só. O mesmo vale para as respostas dadas pelo aplicativo no celular, as reações e os contatos da agenda. Se a falha for de um tipo que tentar de novo não resolve, o conteúdo recebido fica guardado no registro de webhooks, com o motivo. Nada a fazer.
