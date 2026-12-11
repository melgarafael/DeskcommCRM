---
impacto: nada_mudou
secao: corrigido
titulo: O número restrito pelo WhatsApp (463/475) passa a aparecer em Conexões e na Central
---

Quando o WhatsApp restringe o número a **contatos novos**, a sessão continua `WORKING` — as conversas em andamento seguem funcionando —, e o CRM não dizia nada: nem a Conexões, nem a Central. Numa instalação real a equipe só descobriu no celular, e o que fez em seguida (abrir conversas novas e reconectar a sessão) é justamente o que piora o quadro, porque reiniciar não desfaz a restrição.

Agora os dois sinais que o WAHA entrega são lidos e mostrados, com o motivo certo:

- **Reachout Timelock (código 463)** — o envio a contatos novos é recusado e a conexão passa a dizer "restrito para contatos novos", com a sessão conectada em letras claras;
- **Message Capping (código 475)** — a cota de contatos novos do ciclo acabou, e o aviso diz que ela volta no próximo ciclo.

A sonda de saúde lê `reachoutTimelock` e `messageCapping` da sessão, e o envio recusado carrega o código do WhatsApp que vem no corpo da resposta (antes ele morria como erro genérico do serviço, com o conselho errado de conferir se o WAHA estava no ar). A mensagem não é reenviada — repetir o envio não resolve e ainda conta contra o número. Os textos **não** mandam reconectar, e o aviso fecha sozinho quando o WhatsApp liberar o número.

Nenhuma regra de envio, de status ou de aviso do canal oficial mudou: o número pareado pelo WAHA entra no mesmo molde do "número de pé com defeito" que já existia (motivo em `status_reason`, aviso crítico na Central, uma vez por episódio).

Crédito: @webtecnica, a partir do relato do #5891.
