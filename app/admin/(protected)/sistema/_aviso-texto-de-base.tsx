import { Aviso } from "@/components/ui/aviso";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";
import type { SituacaoDoTextoDeBase } from "@/lib/instalacao/texto-de-base-da-plataforma";

export function AvisoTextoDeBase({
  situacao,
  idioma,
}: {
  situacao: SituacaoDoTextoDeBase | null;
  idioma: Idioma;
}) {
  if (situacao !== "padrao_antigo" && situacao !== "diferente") {
    return null;
  }

  const titulo =
    situacao === "padrao_antigo"
      ? traduzir("Texto de base anterior à v1.22.0 em uso", idioma)
      : traduzir("Texto de base diferente do padrão desta versão", idioma);

  const corpo =
    situacao === "padrao_antigo"
      ? traduzir(
          "O texto de base gravado no banco ainda é o padrão antigo, que instrui os agentes a se apresentarem como assistente virtual mesmo com outra instrução na tela. Atualizar a versão não troca esse texto sozinho. Para atualizar com segurança, siga o guia docs/runbooks/trocar-texto-de-base-antigo.md.",
          idioma,
        )
      : traduzir(
          "O texto de base gravado no banco é diferente do arquivo que vem nesta versão (pode ter sido personalizado ou ser de outra versão). Se quiser comparar antes de decidir, siga o guia docs/runbooks/trocar-texto-de-base-antigo.md.",
          idioma,
        );

  return (
    <Aviso tom="atencao" titulo={titulo}>
      <p>{corpo}</p>
    </Aviso>
  );
}
