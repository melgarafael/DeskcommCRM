---
impacto: nada_mudou
secao: corrigido
titulo: O instalador single-server não troca mais, calado, o Supabase da nuvem por um banco vazio
---

Quem rodava `hostgator-setup-kit/install-single-server.sh` numa pasta cujo
`.env` já usava o Supabase da nuvem (`*.supabase.co`) terminava com o CRM
ligado ao Supabase novo desta VPS, que nasce vazio. Os dados continuavam na
nuvem, mas o CRM deixava de enxergá-los.

Agora o instalador para logo no começo, antes de criar qualquer coisa, e
explica o motivo. Para trazer os dados para a VPS, o caminho é a migração da
issue #5433. Quem quer mesmo descartar o Supabase da nuvem e começar do zero
roda com `--substituir-supabase-da-nuvem` (ou `SUBSTITUIR_SUPABASE_NUVEM=1`).

Nada muda para quem instala sem `.env` nem para quem reinstala uma VPS que já
usa o Supabase dela.
