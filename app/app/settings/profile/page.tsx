import { CabecalhoDaSubTela } from "@/components/settings/CabecalhoDaSubTela";
import { MeuRamal } from "@/components/voice/ramal/MeuRamal";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { traduzir } from "@/lib/i18n/dicionario";
import { normalizarIdioma } from "@/lib/i18n/idiomas";
import { SEM_PREFERENCIA_DE_IDIOMA } from "@/lib/schemas/settings";
import { createAdminClient } from "@/lib/supabase/admin";
import { ramaisDisponiveis } from "@/lib/voip/ramais/modulo";
import { ProfileForm } from "./_form";

export const dynamic = "force-dynamic";

export default async function ProfilePage() {
  const user = await requireAuth();
  // `locale` já vem tipado em AuthUser (loadAuthUser lê user_metadata.locale) —
  // o comentário antigo dizia que não vinha; estava desatualizado. `timezone`
  // não está em AuthUser e segue pelo cast do meta, como full_name/avatar_url.
  const meta = user as unknown as {
    full_name: string | null;
    avatar_url: string | null;
    timezone?: string | null;
  };
  // DOIS idiomas nesta tela, e confundi-los seria o defeito:
  //   `user.idioma`  → o que a interface está usando AGORA (já resolvido com a
  //                    organização). É com ele que esta página se traduz.
  //   `user.locale`  → a PREFERÊNCIA da pessoa, que pode estar vazia. É ela que
  //                    o formulário mostra, porque vazio significa "sigo minha
  //                    empresa" e o seletor tem uma opção para isso. Mostrar o
  //                    efetivo aqui faria quem salvasse sem mexer em nada gravar
  //                    uma preferência que ela nunca escolheu — e daí em diante
  //                    a troca de idioma da empresa passaria por cima dela.
  const idioma = user.idioma;

  // "Meu ramal" só existe com o recurso ligado para a empresa E o Asterisk respondendo.
  const org = user.support ? null : await resolveActiveOrg(user);
  const comRamal =
    org !== null && ROLE_RANK[org.role] >= ROLE_RANK.agent && (await ramaisDisponiveis(org.orgId));
  // Admin client porque o atendente não lê a tabela do PABX; sai daqui só um sim ou não.
  const pabx = comRamal
    ? await createAdminClient()
        .from("voip_trunk_settings")
        .select("organization_id")
        .eq("organization_id", org.orgId)
        .maybeSingle()
    : null;
  return (
    <div className="flex h-full flex-col gap-6 p-6">
      <CabecalhoDaSubTela titulo={traduzir("Perfil", idioma)} idioma={idioma}>
        <p className="text-sm text-muted-foreground">
          {traduzir("Informações pessoais. Email só pode ser trocado em breve.", idioma)}
        </p>
      </CabecalhoDaSubTela>
      <ProfileForm
        email={user.email}
        initialFullName={meta.full_name}
        initialAvatarUrl={meta.avatar_url}
        initialLocale={user.locale ? normalizarIdioma(user.locale) : SEM_PREFERENCIA_DE_IDIOMA}
        initialTimezone={meta.timezone ?? "America/Sao_Paulo"}
      />
      {comRamal ? <MeuRamal pabxCadastrado={Boolean(pabx?.data)} /> : null}
    </div>
  );
}
