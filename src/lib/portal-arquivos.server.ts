/**
 * Documentos das locadoras no Portal do Cliente (edge function
 * `consultar-arquivos` do Supabase). Server-only: as chaves da API não podem
 * ir para o browser.
 *
 * Hoje só o certificado digital é usado daqui: o .pfx e a senha dele
 * (`senha_certificado`). O Bubble guarda os antigos e fica como reserva.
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
  /** Só no certificado_digital. Nunca pode ir para o browser. */
  senha_certificado?: string | null;
};

export type CertificadoDoPortal = { url: string; senha: string };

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
 * Consulta o portal. `ok: false` quando não deu para saber (portal fora do
 * ar, chave ausente); `cert: null` quando o portal respondeu e não há certificado.
 */
async function consultarCertificado(
  locadoraBubbleId: string,
): Promise<{ ok: true; cert: CertificadoDoPortal | null } | { ok: false }> {
  // As três variáveis guardam os cabeçalhos já prontos, como no curl da API:
  // PROCURACAO_API → apikey, PROCURACAO_AUTH → Authorization ("Bearer …"),
  // PROCURACAO_X_API_KEY → x-api-key (a chave que a função realmente confere).
  const apiKey = process.env.PROCURACAO_X_API_KEY;
  if (!apiKey) return { ok: false };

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
      // Sem isso, uma chamada pendurada no portal prende a função até o limite da Vercel.
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const json = (await res.json()) as RespostaPortal;
    const c = escolherCertificado(json.arquivos ?? []);
    return {
      ok: true,
      cert: c ? { url: c.file_url, senha: String(c.senha_certificado ?? "") } : null,
    };
  } catch (e) {
    console.error("[PORTAL] falha ao consultar arquivos da locadora", locadoraBubbleId, e);
    return { ok: false };
  }
}

/**
 * URL e senha do .pfx/.p12 da locadora no portal, ou null quando não há
 * (locadora sem investidor no portal, sem certificado enviado, portal fora do
 * ar ou chave não configurada). Nunca lança: null faz o chamador cair no Bubble.
 * Senha vazia quando o portal ainda não tem a senha daquele certificado.
 *
 * Sempre consulta na hora — a assinatura não pode usar um certificado de cache.
 */
export async function buscarCertificadoPortal(
  locadoraBubbleId: string,
): Promise<CertificadoDoPortal | null> {
  const r = await consultarCertificado(locadoraBubbleId);
  return r.ok ? r.cert : null;
}

/**
 * As telas (listagem de locadoras e vitrine) precisam saber, por locadora da
 * página, se há certificado no portal e até quando ele vale. A validade vem de
 * dentro do .pfx (aberto com a senha do portal, ou a do Bubble de reserva),
 * porque a data do cadastro no Bubble fica velha quando a locadora renova.
 *
 * Uma consulta + download por locadora a cada carregamento seria lento, então
 * a resposta fica guardada por alguns minutos. Falha do portal ou do download
 * fica guardada só por 30 s (mantendo o último resultado bom, se houver).
 *
 * A API do portal pode levar mais de 10 s "fria", o que travava a tela em
 * produção. Por isso há um prazo: o que não chegou a tempo fica de fora desta
 * resposta (a tela usa os dados do Bubble) e, quando chegar, entra no cache
 * para a próxima carga.
 */
export type CertificadoPortal = {
  /** Vencimento lido do .pfx; null quando nenhuma senha conhecida abre o arquivo. */
  validoAte: number | null;
  /** O portal tem senha cadastrada para este certificado. */
  temSenha: boolean;
};

const CACHE_MS = 5 * 60_000;
/** Falha também é guardada, por pouco tempo, para não segurar o prazo a cada carga. */
const CACHE_FALHA_MS = 30_000;
const PRAZO_PADRAO_MS = 3_000;
/**
 * resolvido: o portal respondeu (cert null = confirmado que não tem). Sem
 * resolvido, a locadora fica fora do resultado: desconhecido, não "sem".
 */
const cache = new Map<
  string,
  { cert: CertificadoPortal | null; resolvido: boolean; expira: number }
>();
/** Consultas já em voo, para cargas seguidas não dispararem a mesma de novo. */
const emAndamento = new Map<string, Promise<void>>();

export function limparCacheCertificados() {
  cache.clear();
  emAndamento.clear();
}

/**
 * No máximo 6 consultas ao portal ao mesmo tempo. Com dezenas de chamadas
 * simultâneas a Supabase sobe instâncias frias, todas estouram o tempo e a
 * tela inteira aparecia como "sem certificado".
 */
const MAX_SIMULTANEAS = 6;
let simultaneas = 0;
const filaDeEspera: (() => void)[] = [];

async function comLimite<T>(tarefa: () => Promise<T>): Promise<T> {
  if (simultaneas >= MAX_SIMULTANEAS) {
    // A vaga chega já contada: quem libera não decrementa (ver finally).
    await new Promise<void>((libera) => filaDeEspera.push(libera));
  } else {
    simultaneas++;
  }
  try {
    return await tarefa();
  } finally {
    const proximo = filaDeEspera.shift();
    // Passa a vaga direto para o próximo da fila; sem fila, devolve a vaga.
    if (proximo) proximo();
    else simultaneas--;
  }
}

async function lerCertificadoPortal(
  id: string,
  senhaBubble: string,
): Promise<{ ok: true; cert: CertificadoPortal | null } | { ok: false }> {
  const r = await consultarCertificado(id);
  if (!r.ok) return { ok: false };
  if (!r.cert) return { ok: true, cert: null };

  const temSenha = !!r.cert.senha;
  const senhas = [...new Set([r.cert.senha, senhaBubble].filter(Boolean))];
  if (senhas.length === 0) return { ok: true, cert: { validoAte: null, temSenha } };

  try {
    const { baixarPfx, validadeDoPfx } = await import("./escolher-pfx.server");
    const pfx = await baixarPfx(r.cert.url);
    for (const senha of senhas) {
      const validade = await validadeDoPfx(pfx, senha);
      if (validade) return { ok: true, cert: { validoAte: validade.getTime(), temSenha } };
    }
    return { ok: true, cert: { validoAte: null, temSenha } };
  } catch (e) {
    console.error("[PORTAL] falha ao baixar o certificado da locadora", id, e);
    return { ok: false };
  }
}

export async function certificadosNoPortal(
  locadoras: { id: string; senhaBubble: string }[],
  { prazoMs = PRAZO_PADRAO_MS }: { prazoMs?: number } = {},
): Promise<Map<string, CertificadoPortal | null>> {
  // A senha do Bubble entra na chave: trocá-la muda a leitura do .pfx.
  const chave = (id: string, senha: string) => JSON.stringify([id, senha]);
  const vistos = new Set<string>();
  const pedidos: { id: string; k: string }[] = [];
  const consultas: Promise<void>[] = [];

  for (const { id, senhaBubble } of locadoras) {
    if (!id || vistos.has(id)) continue;
    vistos.add(id);
    const k = chave(id, senhaBubble);
    pedidos.push({ id, k });

    const c = cache.get(k);
    if (c && c.expira > Date.now()) continue;

    let p = emAndamento.get(k);
    const jaTemResultado = !!c?.resolvido;
    if (!p) {
      p = comLimite(() => lerCertificadoPortal(id, senhaBubble))
        .then((r) => {
          const anterior = cache.get(k);
          cache.set(
            k,
            r.ok
              ? { cert: r.cert, resolvido: true, expira: Date.now() + CACHE_MS }
              : {
                  // Falhou: mantém o último resultado bom, se houver.
                  cert: anterior?.cert ?? null,
                  resolvido: anterior?.resolvido ?? false,
                  expira: Date.now() + CACHE_FALHA_MS,
                },
          );
        })
        .finally(() => emAndamento.delete(k));
      emAndamento.set(k, p);
    }
    // Com resultado antigo em mãos, devolve ele já e deixa a atualização correr
    // por trás — não segura a resposta esperando o portal.
    if (!jaTemResultado) consultas.push(p);
    // Atualização por trás não é aguardada por ninguém: falha não pode virar
    // unhandledRejection e derrubar o processo.
    else p.catch(() => {});
  }

  if (consultas.length > 0) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all(consultas),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, prazoMs);
      }),
    ]);
    clearTimeout(timer);
  }

  // Só entra quem o portal respondeu: com certificado, ou null (não tem).
  const resultado = new Map<string, CertificadoPortal | null>();
  for (const { id, k } of pedidos) {
    const c = cache.get(k);
    if (c?.resolvido) resultado.set(id, c.cert);
  }
  return resultado;
}
