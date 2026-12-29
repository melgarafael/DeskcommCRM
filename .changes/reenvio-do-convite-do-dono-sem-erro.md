---
impacto: nada_mudou
secao: corrigido
titulo: O reenvio do convite do dono não falha mais quando o convite da criação mudou de papel ou já foi aceito
---

No cartão "Convite do dono", em `/admin`, o reenvio respondia erro em dois casos: quando a Equipe tinha reconvidado o mesmo e-mail com outro papel, e quando o dono já era membro com outro papel e tinha clicado no link. Agora o convite sai como administrador nos dois. Ao trocar o e-mail, o link de administrador que a Equipe havia reconvidado com outro papel também deixa de valer.
