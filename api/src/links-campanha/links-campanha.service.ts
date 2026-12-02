import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { LinkCampanha } from '@prisma/client';
import { CatalogoService } from '../catalogo/catalogo.service';
import { ConfigApp, CONFIG_APP } from '../comum/config';
import { ErroApi } from '../comum/erros';
import { PrismaService } from '../comum/prisma.service';
import { Idioma, idiomaDe } from '../conectores/demonstracao/espanhol/aplicar';
import { SessoesService } from '../sessoes/sessoes.service';
import { AtualizarLinkCampanhaDto, CriarLinkCampanhaDto } from './dto';

// Link de campanha: a loja escolhe produtos do próprio catálogo (Nuvemshop, catálogo da Kentro, ERP...) e ganha um
// endereço fixo, /l/<codigo>, para mandar no mesmo disparo para muita gente (ex.: botão de um carrossel de
// campanha). Cada pessoa que toca ganha o próprio carrinho, aberto nos produtos escolhidos; quem toca de novo volta
// ao mesmo carrinho (cookie). O pedido segue o caminho de sempre da loja (criado na plataforma ou para o atendente).

const novoCodigo = () => randomBytes(9).toString('base64url');
export const CODIGO_LINK = /^[A-Za-z0-9_-]{12}$/;
const ABERTOS = ['link_enviado', 'navegando'] as const;

const naoEncontrado = () => new ErroApi(404, 'NAO_ENCONTRADO', 'Link de campanha não encontrado.');

export interface LinkCampanhaLido {
  id: string;
  nome: string;
  url: string;
  produtoIds: string[];
  idioma: Idioma;
  ativo: boolean;
  criadoEm: string;
  /** Pessoas que abriram (cada uma ganhou um carrinho). */
  visitas: number;
  /** Desses carrinhos, os finalizados. */
  pedidos: number;
}

@Injectable()
export class LinksCampanhaService {
  constructor(
    @Inject(CONFIG_APP) private readonly config: ConfigApp,
    private readonly prisma: PrismaService,
    private readonly catalogo: CatalogoService,
    private readonly sessoes: SessoesService,
  ) {}

  async listar(lojaId: string): Promise<{ links: LinkCampanhaLido[] }> {
    const links = await this.prisma.linkCampanha.findMany({ where: { lojaId }, orderBy: { criadoEm: 'desc' } });
    const ids = links.map((l) => l.id);
    const [visitas, pedidos] = ids.length
      ? await Promise.all([
          this.prisma.sessao.groupBy({ by: ['linkCampanhaId'], where: { linkCampanhaId: { in: ids } }, _count: { _all: true } }),
          this.prisma.sessao.groupBy({ by: ['linkCampanhaId'], where: { linkCampanhaId: { in: ids }, finalizadaEm: { not: null } }, _count: { _all: true } }),
        ])
      : [[], []];
    const contagem = (lista: { linkCampanhaId: string | null; _count: { _all: number } }[]) => new Map(lista.map((g) => [g.linkCampanhaId, g._count._all]));
    const porVisita = contagem(visitas);
    const porPedido = contagem(pedidos);
    return { links: links.map((l) => this.lido(l, porVisita.get(l.id) ?? 0, porPedido.get(l.id) ?? 0)) };
  }

  /** Recusa produto que o catálogo da loja não tem (código errado ou removido), dizendo quais. */
  private async conferirProdutos(lojaId: string, produtoIds: string[]): Promise<string[]> {
    const ids = [...new Set(produtoIds.map((id) => id.trim()).filter(Boolean))];
    if (!ids.length) throw new ErroApi(400, 'ENTRADA_INVALIDA', 'Escolha pelo menos um produto.');
    const achados = await this.catalogo.obterVarios(lojaId, ids);
    const faltam = ids.filter((id) => !achados.get(id));
    if (faltam.length) throw new ErroApi(400, 'PRODUTO_NAO_ENCONTRADO', `Estes produtos não estão no catálogo: ${faltam.join(', ')}.`);
    return ids;
  }

  async criar(lojaId: string, dto: CriarLinkCampanhaDto): Promise<LinkCampanhaLido> {
    const produtoIds = await this.conferirProdutos(lojaId, dto.produtoIds);
    const link = await this.prisma.linkCampanha.create({
      data: { lojaId, nome: dto.nome.trim(), codigo: novoCodigo(), produtoIds, idioma: dto.idioma === 'es' ? 'es' : null },
    });
    return this.lido(link, 0, 0);
  }

  async atualizar(lojaId: string, id: string, dto: AtualizarLinkCampanhaDto): Promise<LinkCampanhaLido> {
    const atual = await this.prisma.linkCampanha.findFirst({ where: { id, lojaId } });
    if (!atual) throw naoEncontrado();
    const produtoIds = dto.produtoIds ? await this.conferirProdutos(lojaId, dto.produtoIds) : undefined;
    await this.prisma.linkCampanha.update({
      where: { id },
      data: {
        ...(dto.nome !== undefined ? { nome: dto.nome.trim() } : {}),
        ...(produtoIds ? { produtoIds } : {}),
        ...(dto.idioma !== undefined ? { idioma: dto.idioma === 'es' ? 'es' : null } : {}),
        ...(dto.ativo !== undefined ? { ativo: dto.ativo } : {}),
      },
    });
    return (await this.listar(lojaId)).links.find((l) => l.id === id)!;
  }

  /** Os carrinhos já abertos pelo link continuam (e nos relatórios); o link para de abrir na hora. */
  async remover(lojaId: string, id: string): Promise<void> {
    const { count } = await this.prisma.linkCampanha.deleteMany({ where: { id, lojaId } });
    if (!count) throw naoEncontrado();
  }

  /**
   * Quem tocou no link: o token do carrinho dessa pessoa. O do cookie, se ainda for um carrinho aberto deste link;
   * senão, um carrinho novo. null = link inexistente, desligado ou de loja bloqueada.
   */
  async abrir(codigo: string, doCookie?: string): Promise<{ token: string; idioma: Idioma } | null> {
    if (!CODIGO_LINK.test(codigo)) return null;
    const link = await this.prisma.linkCampanha.findUnique({ where: { codigo }, include: { loja: { select: { status: true } } } });
    if (!link || !link.ativo || link.loja.status === 'bloqueada') return null;
    const idioma = idiomaDe(link.idioma);
    if (doCookie) {
      const anterior = await this.prisma.sessao.findFirst({
        where: { token: doCookie, linkCampanhaId: link.id, status: { in: [...ABERTOS] }, expiraEm: { gt: new Date() } },
        select: { token: true },
      });
      if (anterior) return { token: anterior.token, idioma };
    }
    return { token: await this.sessoes.criarParaCampanha(link), idioma };
  }

  private lido(l: LinkCampanha, visitas: number, pedidos: number): LinkCampanhaLido {
    return {
      id: l.id,
      nome: l.nome,
      url: `${this.config.urlPublica}/l/${l.codigo}`,
      produtoIds: l.produtoIds,
      idioma: idiomaDe(l.idioma),
      ativo: l.ativo,
      criadoEm: l.criadoEm.toISOString(),
      visitas,
      pedidos,
    };
  }
}
