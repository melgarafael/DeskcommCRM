---
impacto: capacidade_nova
secao: adicionado
titulo: Proxy de saída por número, com o padrão da empresa como herança
---

Cada número conectado por QR pode agora sair por um proxy próprio (`http`, `https` ou `socks5`, com usuário e senha opcionais), configurado no cartão da conexão em **Conexões**. Quem não tem proxy próprio herda o **proxy padrão da empresa**, salvo no topo da mesma aba; sem nenhum dos dois, a conexão sai pelo IP público da instalação exatamente como antes.

A troca num número que está `WORKING` só reinicia a sessão quando o operador marca "Reconectar agora": sem isso, a escolha fica salva e vale na próxima reconexão. A senha do proxy fica guardada cifrada, com a mesma chave das chaves de IA (`AI_CRED_AES_KEY`, que o instalador já gera), e nunca volta para a tela, para a API nem para a auditoria. O endereço do proxy precisa ser um destino público. Remover o proxy (do número ou da empresa) faz a sessão voltar a sair pelo IP da instalação na próxima reconexão. O proxy vale para as mensagens do WhatsApp — as ligações saem pelo caminho de voz e não mudam.
