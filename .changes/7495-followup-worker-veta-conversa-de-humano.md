---
impacto: nada_mudou
secao: corrigido
titulo: Follow-up do worker também respeita conversa atribuída pelo rodízio
---

Antes, quando uma conversa era atribuída a uma pessoa pelo rodízio (sem silenciar
a IA), o cron do follow-up já barrava o texto fixo com `conversa_de_humano`, mas
o worker ainda enviava porque olhava apenas `force_human` e o silêncio da
conversa. Agora o worker aplica o mesmo veto nos dois caminhos quando a opção
"enviar mesmo com dono" do fluxo está desligada, lendo `ai_com_dono` por
`lerModoIaComDono`.

Refs #7495.
