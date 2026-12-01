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
}): boolean {
  if (!l.temCertificado) return false;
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
    certificadoVencimento: num(raw.certificado_vencimento),
    temCertificado: !!str(raw.certificado) && !!str(raw.certificado_senha),
    representanteNome: nomePlausivel(rl, nomeSocial) ? rl : "",
  };
}

/**
 * "Tem certificado" = existe um .pfx e uma senha para tentar nele. O .pfx e a
 * senha atuais ficam no Portal do Cliente; o Bubble ainda pode ter os antigos
 * e serve de reserva. A mesma regra vale na vitrine (contracts.functions).
 */
export function temCertificadoUtilizavel(
  raw: RegistroBruto,
  doPortal: CertificadoPortal | undefined,
): boolean {
  const senhaBubble = !!str(raw.certificado_senha);
  const peloPortal = !!doPortal && (doPortal.temSenha || senhaBubble);
  const peloBubble = !!str(raw.certificado) && senhaBubble;
  return peloPortal || peloBubble;
}

/**
 * Normaliza a página consultando o certificado de cada locadora no portal.
 * O vencimento vem de dentro do .pfx do portal quando alguma senha o abre — a
 * data do cadastro no Bubble fica com a do certificado antigo após renovação.
 */
export async function normalizarComPortal(brutos: RegistroBruto[]): Promise<Locadora[]> {
  const { certificadosNoPortal } = await import("./portal-arquivos.server");
  const noPortal = await certificadosNoPortal(
    brutos.map((r) => ({ id: str(r._id), senhaBubble: str(r.certificado_senha) })),
  );

  return brutos.map((raw) => {
    const l = normalize(raw);
    const doPortal = noPortal.get(l.id);
    return {
      ...l,
      temCertificado: temCertificadoUtilizavel(raw, doPortal),
      certificadoVencimento: doPortal?.validoAte ?? l.certificadoVencimento,
    };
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

export const getLocadoras = createServerFn({ method: "GET" })
  .inputValidator((d: { offset: number; limit: number; search?: string }) => ({
    offset: z.number().int().min(0).parse(d.offset),
    limit: z.number().int().min(1).max(100).parse(d.limit),
    search: d.search ? z.string().parse(d.search) : "",
  }))
  .handler(async ({ data }) => {
    const { getAppSession } = await import("./session.server");
    const session = await getAppSession();
    if (!session.data.userId) throw new Error("Não autenticado");

    const { locadoras, total } = await fetchLocadorasRaw(data.offset, data.limit, data.search);

    return { locadoras: await normalizarComPortal(locadoras), total };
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
      const urlBubble = str(achada.certificado);
      const senhaBubble = str(achada.certificado_senha);
      const certificados: CandidatoPfx[] = [];
      if (doPortal) {
        certificados.push({
          url: doPortal.url,
          origem: "portal",
          senhas: [doPortal.senha, senhaBubble].filter(Boolean),
        });
      }
      if (urlBubble) {
        certificados.push({
          url: urlBubble,
          origem: "bubble",
          senhas: [senhaBubble].filter(Boolean),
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
