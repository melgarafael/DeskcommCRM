---
impacto: nada_mudou
secao: corrigido
titulo: O bloco Quem pode mexer na agenda dos colegas aparece em inglês
---

Com a interface em English, o bloco **Configurações › Agenda › Quem pode mexer na agenda dos colegas** seguia em português: título, opções Todos, Ninguém e Por setor, escolha de setores, avisos e explicações.

Doze frases de `components/agenda/AgendaDosColegas.tsx` não tinham entrada em `lib/i18n/traducoes/en.json`. Agora elas têm e o bloco fica em inglês de ponta a ponta, mantidas as mesmas opções já traduzidas, como “Everyone sees everything” e “What each agent sees”. Nada muda para quem usa o sistema em português.

Contribuição de @lx3133584.
