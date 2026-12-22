---
impacto: nada_mudou
secao: corrigido
titulo: Aba Conexão do hotel sai em inglês quando a tela está em English
---

A aba **Conexão** do hotel (Hotelaria › abrir um hotel › Conexão) passou a ser exibida em inglês quando o seletor do topo está em **EN**. Foram acrescentadas as 14 chaves que faltavam em `lib/i18n/traducoes/en.json`, sem alterar o `.tsx`: os estados de entrega (`Processado`, `Repetido`, `Desatualizado`), as origens (`Webhook`, `API`, `Sincronização`), o endereço, a confirmação de novo segredo, o exemplo de envio e a lista vazia.

Refs #6815.
