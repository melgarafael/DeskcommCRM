---
impacto: nada_mudou
secao: corrigido
titulo: O cartão de Proxy padrão da empresa aparece em inglês
---

Com a interface em English, o cartão **Conexões › Proxy padrão da empresa** seguia em
português — título, explicação, campos, dica de formato, avisos e toasts — porque
treze frases de `components/connections/ProxyPadraoDaEmpresa.tsx` não tinham entrada
em `lib/i18n/traducoes/en.json`. Agora elas têm e o cartão fica em inglês de ponta a ponta.
Nada muda para quem usa o sistema em português.

Contribuição de @lx3133584.
