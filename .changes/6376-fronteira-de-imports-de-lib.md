---
impacto: nada_mudou
secao: adicionado
titulo: Regra escrita e invariante para imports entre pastas de lib/
---

A direção de dependência entre as pastas de primeiro nível de `lib/` agora está escrita em
`docs/architecture/fronteira-de-imports-de-lib.md`: o núcleo não importa de pasta de módulo
opcional, salvo as 39 relações (37 arquivos × 11 pastas) declaradas com motivo. O invariante
`tests/invariants/fronteira-de-imports-de-lib.test.ts` congela esse baseline e reprova import
novo que cruze a fronteira; a limpeza dos arquivos fica para depois. Nenhum comportamento do
produto muda.
