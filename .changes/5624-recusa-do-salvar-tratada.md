---
impacto: nada_mudou
secao: corrigido
titulo: Editar campanha não deixa mais rejeição não tratada no console quando o salvar é recusado
---

Na tela de editar campanha, quando o servidor recusava o salvar (por exemplo, um 422), o aviso aparecia para quem usa, mas a recusa também vazava como erro não tratado no console do navegador. Agora a tela trata a recusa: o aviso continua, a pessoa fica na tela para corrigir, e não sobra rejeição não tratada no console. O navegador ainda registra a própria requisição recusada (por exemplo, o 422), como em qualquer resposta de erro.

Contribuição de @yunshu0909, a partir da issue #5624.
