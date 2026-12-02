import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import type { CandidatoPfx } from "./escolher-pfx.server";
import type { CertificadoPortal } from "./portal-arquivos.server";
import { nomePlausivel } from "./formatters";

export type Locadora = {
  id: string;
  nomeSocial: string;
  cnpj: string;
  logradouro: string;
  numero: string;
  bairro: string;
  complemento: string;
  cidade: string;
  estado: string;
  cep: string;
  status: string;
  assinaturaUrl: string;
  certificadoVencimento: number | null;
  temCertificado: boolean;
  /** O portal tem o .pfx, mas nenhuma senha conhecida abre o arquivo. */
  certificadoSenhaInvalida: boolean;
  /**
   * Representante legal do cadastro (RL_nome), já filtrado: vem string vazia
   * quando o campo tem lixo. Serve só para a procuração sem assinatura — na
   * assinada, quem manda é o responsável lido do certificado.
   */
  representanteNome: string;
};

/**
 * Regra única de "esta locadora consegue assinar hoje": tem certificado
 * cadastrado e ele não venceu. É usada pelo card em /locadoras (para bloquear
 * o botão) e pela vitrine (para o filtro de procuração) — se as duas telas
 * calculassem por conta própria, uma hora divergiriam.
 */
export function certificadoValido(l: {
  temCertificado: boolean;
  certificadoVencimento: number | null;
  /** O portal tem o .pfx, mas nenhuma senha conhecida abre o arquivo. */
  certificadoSenhaInvalida?: boolean;
}): boolean {
  if (!l.temCertificado || l.certificadoSenhaInvalida) return false;
  return !(l.certificadoVencimento && l.certificadoVencimento < Date.now());
}

/**
 * Locadora + dados sensíveis do certificado digital. NUNCA pode sair do
 * servidor — as URLs do .pfx são públicas (CDN do Bubble, bucket do portal) e
 * as senhas vêm em texto puro, então quem tiver os dois assina como a empresa.
 */
export type LocadoraComCertificado = {
  locadora: Locadora;
  email: string;
  /**
   * Certificados (.pfx) em ordem de preferência, cada um com as senhas a
   * tentar: primeiro o do Portal do Cliente (senha do portal, depois a do
   * Bubble), depois o do Bubble como reserva. A assinatura usa o primeiro par
   * arquivo + senha que abrir.
   */
  certificados: CandidatoPfx[];
};

/** Registro cru do Bubble. Os nomes de campo são do cadastro, não do nosso tipo. */
type RegistroBruto = Record<string, unknown>;

function str(v: unknown): string {
  return String(v ?? "");
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function normalize(raw: RegistroBruto): Locadora {
  const nomeSocial = str(raw.nome);
  const rl = str(raw.RL_nome).trim();
  return {
    id: str(raw._id),
    nomeSocial,
    cnpj: str(raw.cnpj),
    logradouro: str(raw.logradouro),
    numero: str(raw.numero),
    bairro: str(raw.bairro),
    complemento: str(raw.complemento),
    cidade: str(raw.cidade),
    estado: str(raw.estado),
    cep: str(raw.cep),
    status: str(raw.status),
    assinaturaUrl: str(raw.assinatura),
    // Certificado e vencimento vêm só do Portal do Cliente (normalizarComPortal);
    // os campos de certificado do Bubble são de certificados antigos e não valem.
    certificadoVencimento: null,
    temCertificado: false,
    certificadoSenhaInvalida: false,
    representanteNome: nomePlausivel(rl, nomeSocial) ? rl : "",
  };
}

/**
 * "Tem certificado" = o Portal do Cliente tem o .pfx da locadora e há uma senha
 * para tentar nele (a do portal ou, de reserva, a do Bubble). O arquivo de
 * certificado do Bubble não é usado. A mesma regra vale na vitrine
 * (contracts.functions).
 */
export function temCertificadoUtilizavel(
  raw: RegistroBruto,
  doPortal: CertificadoPortal | null | undefined,
): boolean {
  return !!doPortal && (doPortal.temSenha || !!str(raw.certificado_senha));
}

export type StatusCertificado = Pick<
  Locadora,
  "temCertificado" | "certificadoVencimento" | "certificadoSenhaInvalida"
>;

/**
 * Status do certificado de cada locadora, consultado no portal. O vencimento
 * vem só de dentro do .pfx do portal; a data do Bubble é do certificado antigo.
 *
 * A API do portal é lenta quando está fria, por isso a tela pede isto numa
 * chamada separada da listagem, com prazo longo: assim nunca mostra "sem
 * certificado" só porque o portal demorou.
 */
export async function statusCertificados(
  brutos: RegistroBruto[],
  prazoMs = 8_000,
): Promise<Record<string, StatusCertificado>> {
  const { certificadosNoPortal } = await import("./portal-arquivos.server");
  const noPortal = await certificadosNoPortal(
    brutos.map((r) => ({ id: str(r._id), senhaBubble: str(r.certificado_senha) })),
    { prazoMs },
  );
  // Quem o portal ainda não respondeu fica fora: a tela mostra "verificando"
  // e pergunta de novo, em vez de afirmar "sem certificado".
  const status: Record<string, StatusCertificado> = {};
  for (const raw of brutos) {
    const id = str(raw._id);
    if (!noPortal.has(id)) continue;
    const doPortal = noPortal.get(id);
    const temCertificado = temCertificadoUtilizavel(raw, doPortal);
    status[id] = {
      temCertificado,
      certificadoVencimento: doPortal?.validoAte ?? null,
      // A validade só é lida quando alguma senha abre o .pfx.
      certificadoSenhaInvalida: temCertificado && doPortal?.validoAte == null,
    };
  }
  return status;
}

/** Normaliza a página já com o status do certificado (usado nos testes). */
export async function normalizarComPortal(brutos: RegistroBruto[]): Promise<Locadora[]> {
  const status = await statusCertificados(brutos);
  return brutos.map((raw) => ({ ...normalize(raw), ...status[str(raw._id)] }));
}

function semAcento(t: string): string {
  return t
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

/**
 * Busca por nome ou CNPJ sem diferenciar maiúsculas nem acentos. A busca do
 * próprio Bubble diferencia ("br lo" não achava "BR LOCACOES").
 */
export function filtrarBusca<T extends RegistroBruto>(brutos: T[], busca: string): T[] {
  const termo = semAcento(busca.trim());
  if (!termo) return brutos;
  // Só busca por CNPJ quando o termo não tem letras ("motos 2000" é nome).
  const digitos = /[a-z]/i.test(termo) ? "" : busca.replace(/\D/g, "");
  return brutos.filter((r) => {
    if (semAcento(str(r.nome)).includes(termo)) return true;
    return digitos.length >= 3 && str(r.cnpj).replace(/\D/g, "").includes(digitos);
  });
}

type PaginaBruta = { locadoras: RegistroBruto[]; total: number };

/**
 * Busca uma página crua no Bubble. Server-only: o retorno inclui os campos de
 * certificado, que não podem trafegar até o browser.
 */
export async function fetchLocadorasRaw(
  offset: number,
  limit: number,
  busca: string,
): Promise<PaginaBruta> {
  const baseUrl = process.env.VITE_BUBBLE_BASE_URL;
  const platformToken = process.env.VITE_BUBBLE_PLATFORM_TOKEN;
  const apiToken = process.env.VITE_BUBBLE_API_TOKEN;

  if (!baseUrl || !platformToken) return { locadoras: [], total: 0 };

  const res = await fetch(`${baseUrl.replace(/\/$/, "")}/get_locadoras`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${platformToken}`,
    },
    body: JSON.stringify({
      apikey: apiToken ?? "",
      offset,
      limit,
      locadoras: null,
      busca,
    }),
  });

  if (!res.ok) throw new Error("Erro ao buscar locadoras.");

  const json = await res.json();
  const data = json.response ?? json;
  const locadoras: RegistroBruto[] = data.locadoras ?? data.results ?? [];
  const total: number = typeof data.total === "number" ? data.total : locadoras.length;

  return { locadoras, total };
}

/**
 * Uma página da listagem. Com busca, traz todas do Bubble (são poucas
 * dezenas) e filtra aqui, porque a busca do Bubble diferencia maiúsculas.
 */
/**
 * Lista completa do Bubble, guardada por 30 s: a tela pede o status em blocos
 * e repete a cada poucos segundos, e cada pedido não deve varrer o Bubble.
 */
const LISTA_CACHE_MS = 30_000;
let listaCache: { em: number; lista: Promise<RegistroBruto[]> } | null = null;

async function varrerBubble(): Promise<RegistroBruto[]> {
  const todas: RegistroBruto[] = [];
  for (let off = 0; ;) {
    const p = await fetchLocadorasRaw(off, 100, "");
    todas.push(...p.locadoras);
    off += p.locadoras.length;
    if (p.locadoras.length === 0 || off >= p.total) break;
  }
  return todas;
}

function buscarTodasLocadoras(): Promise<RegistroBruto[]> {
  if (!listaCache || Date.now() - listaCache.em > LISTA_CACHE_MS) {
    const lista = varrerBubble();
    listaCache = { em: Date.now(), lista };
    // Falha não fica em cache: a próxima chamada tenta de novo.
    lista.catch(() => {
      if (listaCache?.lista === lista) listaCache = null;
    });
  }
  return listaCache.lista;
}

async function buscarPagina(offset: number, limit: number, busca: string): Promise<PaginaBruta> {
  if (!busca.trim()) return fetchLocadorasRaw(offset, limit, "");
  const filtradas = filtrarBusca(await buscarTodasLocadoras(), busca);
  return { locadoras: filtradas.slice(offset, offset + limit), total: filtradas.length };
}

const validarPagina = (d: { offset: number; limit: number; search?: string }) => ({
  offset: z.number().int().min(0).parse(d.offset),
  limit: z.number().int().min(1).max(100).parse(d.limit),
  search: d.search ? z.string().parse(d.search) : "",
});

/**
 * Status dos certificados das locadoras pedidas (ver statusCertificados). Recebe
 * os ids que a tela está mostrando — não um offset — para o status bater com a
 * lista mesmo se o Bubble mudar de ordem entre uma chamada e outra.
 */
export const getCertificadosLocadoras = createServerFn({ method: "POST" })
  .inputValidator((d: { ids: string[] }) => ({
    ids: z.array(z.string().min(1)).max(100).parse(d.ids),
  }))
  .handler(async ({ data }) => {
    const { getAppSession } = await import("./session.server");
    const session = await getAppSession();
    if (!session.data.userId) throw new Error("Não autenticado");

    const pedidos = new Set(data.ids);
    if (pedidos.size === 0) return {};
    const brutos = (await buscarTodasLocadoras()).filter((r) => pedidos.has(str(r._id)));
    return statusCertificados(brutos);
  });

export const getLocadoras = createServerFn({ method: "GET" })
  .inputValidator(validarPagina)
  .handler(async ({ data }) => {
    const { getAppSession } = await import("./session.server");
    const session = await getAppSession();
    if (!session.data.userId) throw new Error("Não autenticado");

    // Sem o portal: a lista aparece na hora e o status do certificado chega
    // depois, por getCertificadosLocadoras.
    const { locadoras, total } = await buscarPagina(data.offset, data.limit, data.search);
    return { locadoras: locadoras.map(normalize), total };
  });

/**
 * Localiza uma locadora pelo id e devolve os dados dela junto com o
 * certificado. Só pode ser chamada de dentro de um handler server-side.
 *
 * O .pfx e a senha vêm do Portal do Cliente, com os do Bubble de reserva.
 *
 * O endpoint do Bubble não filtra por id e devolve no máximo 50 por página,
 * então percorre as páginas até achar.
 */
export async function getLocadoraComCertificado(
  locadoraId: string,
): Promise<LocadoraComCertificado | null> {
  const PAGINA = 50;
  let offset = 0;
  let total = Infinity;

  while (offset < total) {
    const pagina = await fetchLocadorasRaw(offset, PAGINA, "");
    total = pagina.total;

    const achada = pagina.locadoras.find((l) => str(l._id) === locadoraId);
    if (achada) {
      const { buscarCertificadoPortal } = await import("./portal-arquivos.server");
      const doPortal = await buscarCertificadoPortal(locadoraId);
      const senhaBubble = str(achada.certificado_senha);
      const certificados: CandidatoPfx[] = [];
      if (doPortal) {
        certificados.push({
          url: doPortal.url,
          origem: "portal",
          senhas: [doPortal.senha, senhaBubble].filter(Boolean),
        });
      }
      return {
        locadora: normalize(achada),
        email: str(achada.email),
        certificados,
      };
    }

    if (pagina.locadoras.length === 0) break;
    offset += pagina.locadoras.length;
  }

  return null;
}
