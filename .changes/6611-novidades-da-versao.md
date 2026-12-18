---
impacto: capacidade_nova
secao: adicionado
titulo: Depois de uma atualização, cada pessoa vê o que mudou e abre a tela da novidade
---

Quem usa o sistema não lê o CHANGELOG, e uma mudança que o afeta chegava sem aviso. Agora, depois de uma atualização, cada pessoa vê uma vez um modal "Novidades" com as mudanças da versão instalada e um link para a tela de cada uma. O modal só mostra as telas que aparecem no menu daquela pessoa, respeita o idioma dela e espera o fechamento de outro diálogo modal que esteja aberto (por até 30 segundos) antes de aparecer.

As frases vêm de campos novos e opcionais no fragmento de release (`novidade`, `novidade_es`, `novidade_en` e `tela`), descritos em `docs/doctrine/versionamento.md`. Fragmento sem eles continua valendo, e `pnpm release:conferir` só avisa quando uma capacidade nova não traz a novidade.

Contribuição de @strnchn (a partir da #6611).
