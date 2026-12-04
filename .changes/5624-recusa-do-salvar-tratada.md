---
impacto: nada_mudou
secao: corrigido
titulo: Editar campanha não deixa mais erro não tratado no console quando o salvar é recusado
---

Na tela de editar campanha, quando o servidor recusava o salvar (por exemplo, um 422), o aviso aparecia para quem usa, mas a recusa também vazava como erro não tratado no console do navegador. Agora a tela trata a recusa: o aviso continua, a pessoa fica na tela para corrigir, e nada mais vai para o console.

Contribuição de @yunshu0909, a partir da issue #5624.
