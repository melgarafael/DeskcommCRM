---
impacto: nada_mudou
secao: corrigido
titulo: A tela de prazos do follow-up por etapa aparece em inglês
---

Com a interface em English, a tela **Configurações › Follow-up por etapa** seguia em português — o
título e o subtítulo, a explicação, as mensagens de lista vazia, o rótulo de prazo, os avisos de
fluxo desligado e de mensagem definida, as confirmações de salvamento e as mensagens de erro ao
salvar — porque vinte e duas frases da tela não tinham entrada em `lib/i18n/traducoes/en.json` e
caíam no texto em português por padrão. Agora elas têm entrada e a tela fica em inglês de ponta a
ponta. Nada muda para quem usa o sistema em português.

Contribuição de @EnnilavanSV.
