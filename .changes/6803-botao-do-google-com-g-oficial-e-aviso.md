---
impacto: nada_mudou
secao: alterado
titulo: Botão de conectar o Google usa o G oficial colorido e diz o que é acessado
---

Na Agenda, o cartão de quem ainda não conectou o Google passou a usar o **G oficial multicolorido** (o SVG da marca, com as quatro cores originais, sem recolorir) e o rótulo **"Conectar com o Google Agenda"** no lugar de "Conectar Google". O botão continua apontando para `/api/v1/agenda/google/connect`.

Ao lado do botão, um aviso visível diz o que a conexão acessa — os horários das agendas para não marcar em cima de um compromisso, e a criação, alteração e cancelamento no Google dos atendimentos marcados aqui, com o link do Meet — e que, dos outros eventos da agenda, o sistema guarda só o horário (nunca o título nem a descrição). O aviso traz o link **Política de Privacidade** para `/legal/privacy`. Os escopos OAuth não mudaram (`calendar.events` e `calendar.readonly`).

Refs #6803.
