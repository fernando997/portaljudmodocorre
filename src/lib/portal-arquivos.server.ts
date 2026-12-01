/**
 * Documentos das locadoras no Portal do Cliente (edge function
 * `consultar-arquivos` do Supabase). Server-only: as chaves da API não podem
 * ir para o browser.
 *
 * Hoje só o certificado digital é usado daqui — a senha dele continua no
 * cadastro do Bubble, que a API do portal não devolve.
 */

export const PORTAL_ARQUIVOS_URL =
  "https://dmcsfceqxffajewahjgj.supabase.co/functions/v1/consultar-arquivos";

export type ArquivoPortal = {
  id: string;
  /** fechamento | precontrato | procuracao | rg_cnh | cnh | certificado_digital | cnpj | contrato | outro */
  tipo: string;
  tipo_label: string;
  nome: string;
  file_url: string;
  created_at: string;
};

type RespostaPortal = {
  success?: boolean;
  arquivos?: ArquivoPortal[];
  message?: string;
};

/** Certificado digital mais recente — quando a locadora renova, sobe outro e o antigo fica. */
export function escolherCertificado(arquivos: ArquivoPortal[]): ArquivoPortal | null {
  const certificados = arquivos
    .filter((a) => a.tipo === "certificado_digital" && !!a.file_url)
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  return certificados[0] ?? null;
}

/**
 * URL do .pfx/.p12 da locadora no portal, ou null quando não há (locadora sem
 * investidor no portal, sem certificado enviado, portal fora do ar ou chaves
 * não configuradas). Nunca lança: null faz o chamador cair no Bubble.
 */
export async function buscarCertificadoPortal(locadoraBubbleId: string): Promise<string | null> {
  // As três variáveis guardam os cabeçalhos já prontos, como no curl da API:
  // PROCURACAO_API → apikey, PROCURACAO_AUTH → Authorization ("Bearer …"),
  // PROCURACAO_X_API_KEY → x-api-key (a chave que a função realmente confere).
  const apiKey = process.env.PROCURACAO_X_API_KEY;
  if (!apiKey) return null;

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "x-api-key": apiKey,
  };
  if (process.env.PROCURACAO_API) headers.apikey = process.env.PROCURACAO_API;
  if (process.env.PROCURACAO_AUTH) headers.Authorization = process.env.PROCURACAO_AUTH;

  try {
    const res = await fetch(PORTAL_ARQUIVOS_URL, {
      method: "POST",
      headers,
      body: JSON.stringify({ locadora_bubble_id: locadoraBubbleId }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const json = (await res.json()) as RespostaPortal;
    return escolherCertificado(json.arquivos ?? [])?.file_url ?? null;
  } catch (e) {
    console.error("[PORTAL] falha ao consultar arquivos da locadora", locadoraBubbleId, e);
    return null;
  }
}
