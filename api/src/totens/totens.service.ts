import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { Totem } from '@prisma/client';
import { ConfigApp, CONFIG_APP } from '../comum/config';
import { ErroApi } from '../comum/erros';
import { PrismaService } from '../comum/prisma.service';
import { ConfigLojaService, LojaRetirada } from '../config-loja/config-loja.service';
import { IntegracoesService } from '../integracoes/integracoes.service';
import { SessoesService, totemIndisponivel } from '../sessoes/sessoes.service';
import { AtualizarTotemDto, CriarTotemDto, ImpressaoTotem, impressaoDo, ModoImpressao } from './dto';

// Totem de autoatendimento na loja física: um link fixo e público por aparelho. Cada compra vira uma sessão
// própria; o pedido entra direto no sistema da loja (sem atendente) e o cliente paga no caixa.

export const MAX_TOTENS = 20;
/** Formato do código público do link (o que o gerador produz, com folga). */
export const CODIGO_TOTEM = /^[A-Za-z0-9_-]{16,64}$/;

const novoCodigo = () => randomBytes(18).toString('base64url');

export interface TotemAdmin {
  id: string;
  nome: string;
  url: string;
  lojaRetiradaId: string;
  /** Loja com unidades (filiais): a unidade do totem. null = a padrão. */
  unidadeId: string | null;
  /** A loja de retirada (null = foi apagada da configuração: o totem não vende até escolher outra). */
  loja: LojaRetirada | null;
  ativo: boolean;
  /** Como imprime o comprovante ao finalizar (nenhuma, navegador, usb, serial ou bluetooth). */
  impressora: ModoImpressao;
  papelMm: number;
  /** Horas sem pagamento até cancelar no ERP; 0 = não cancela. */
  cancelarSemPagamentoHoras: number;
  criadoEm: string;
}

@Injectable()
export class TotensService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly configLoja: ConfigLojaService,
    private readonly integracoes: IntegracoesService,
    private readonly sessoes: SessoesService,
    @Inject(CONFIG_APP) private readonly config: ConfigApp,
  ) {}

  /** O que falta na loja para os totens venderem. Vazio = pronta. */
  async pendencias(lojaId: string): Promise<string[]> {
    const config = await this.configLoja.obter(lojaId);
    const faltando: string[] = [];
    if (!config.mostrarPrecos) faltando.push('Mostre os preços no catálogo: o totem vende com preço.');
    const pedido = await this.integracoes.pedidoNaPlataforma(lojaId, config.modoPedido);
    if (!pedido) {
      faltando.push('Ligue a criação do pedido no sistema da loja (aba Pedidos): no totem não há atendente para fechar a venda.');
    } else if (!pedido.pagamentoNaEntrega) {
      faltando.push('O totem precisa de um sistema que receba o pedido para pagar na loja (ex.: Automatiza).');
    }
    return faltando;
  }

  async listar(lojaId: string): Promise<{ pendencias: string[]; totens: TotemAdmin[] }> {
    const [pendencias, totens, { lojasRetirada }] = await Promise.all([
      this.pendencias(lojaId),
      this.prisma.totem.findMany({ where: { lojaId }, orderBy: { criadoEm: 'asc' } }),
      this.configLoja.obter(lojaId),
    ]);
    return { pendencias, totens: totens.map((t) => this.paraAdmin(t, lojasRetirada)) };
  }

  async criar(lojaId: string, dto: CriarTotemDto): Promise<TotemAdmin> {
    const nome = this.nomeValido(dto.nome);
    const lojas = await this.lojaValida(lojaId, dto.lojaRetiradaId);
    if ((await this.prisma.totem.count({ where: { lojaId } })) >= MAX_TOTENS) {
      throw new ErroApi(400, 'LIMITE_TOTENS', `A loja pode ter até ${MAX_TOTENS} totens.`);
    }
    const unidadeId = await this.unidadeValida(lojaId, dto.unidadeId);
    const totem = await this.prisma.totem.create({ data: { lojaId, nome, codigo: novoCodigo(), lojaRetiradaId: dto.lojaRetiradaId, unidadeId } });
    return this.paraAdmin(totem, lojas);
  }

  async atualizar(lojaId: string, id: string, dto: AtualizarTotemDto): Promise<TotemAdmin> {
    await this.daLoja(lojaId, id);
    const lojas = dto.lojaRetiradaId !== undefined ? await this.lojaValida(lojaId, dto.lojaRetiradaId) : (await this.configLoja.obter(lojaId)).lojasRetirada;
    const unidadeId = dto.unidadeId !== undefined ? await this.unidadeValida(lojaId, dto.unidadeId) : undefined;
    const totem = await this.prisma.totem.update({
      where: { id },
      data: {
        ...(unidadeId !== undefined ? { unidadeId } : {}),
        ...(dto.nome !== undefined ? { nome: this.nomeValido(dto.nome) } : {}),
        ...(dto.lojaRetiradaId !== undefined ? { lojaRetiradaId: dto.lojaRetiradaId } : {}),
        ...(dto.ativo !== undefined ? { ativo: dto.ativo } : {}),
        ...(dto.impressora !== undefined ? { impressora: dto.impressora } : {}),
        ...(dto.papelMm !== undefined ? { papelMm: dto.papelMm } : {}),
        ...(dto.cancelarSemPagamentoHoras !== undefined ? { cancelarSemPagamentoHoras: dto.cancelarSemPagamentoHoras || null } : {}),
      },
    });
    return this.paraAdmin(totem, lojas);
  }

  /** Link novo: o antigo para de funcionar na hora (aparelho perdido, link vazado). */
  async gerarNovoCodigo(lojaId: string, id: string): Promise<TotemAdmin> {
    await this.daLoja(lojaId, id);
    const totem = await this.prisma.totem.update({ where: { id }, data: { codigo: novoCodigo() } });
    return this.paraAdmin(totem, (await this.configLoja.obter(lojaId)).lojasRetirada);
  }

  /** As compras feitas nele continuam nos relatórios (a sessão perde só a ligação com o totem). */
  async remover(lojaId: string, id: string): Promise<void> {
    await this.daLoja(lojaId, id);
    await this.prisma.totem.delete({ where: { id } });
  }

  /** Tela inicial do totem (pública): o nome do aparelho e a aparência da loja. */
  async publico(codigo: string): Promise<{
    nome: string;
    tema: { nome: string; corPrimaria: string; corTopo?: string; logoUrl?: string };
    impressao: ImpressaoTotem | null;
  }> {
    const totem = await this.prontoParaVender(codigo);
    const { tema } = await this.configLoja.obter(totem.lojaId);
    // A tela inicial usa a impressão para pedir a autorização da impressora direta (USB, serial, Bluetooth) uma vez.
    return { nome: totem.nome, tema: { nome: tema.nome, corPrimaria: tema.corPrimaria, corTopo: tema.corTopo, logoUrl: tema.logoUrl }, impressao: impressaoDo(totem) };
  }

  /**
   * O que o app instalado precisa (nome e cor), mesmo com o totem fora do ar: instalar não depende de a loja já estar
   * vendendo. null = código desconhecido.
   */
  async dadosDoApp(codigo: string): Promise<{ loja: string; totem: string; cor: string } | null> {
    if (!CODIGO_TOTEM.test(codigo)) return null;
    const totem = await this.prisma.totem.findUnique({ where: { codigo } });
    if (!totem) return null;
    const { tema } = await this.configLoja.obter(totem.lojaId);
    return { loja: tema.nome, totem: totem.nome, cor: /^#[0-9a-f]{6}$/i.test(tema.corPrimaria) ? tema.corPrimaria : '#7c3aed' };
  }

  /** Cliente tocou em "começar": uma compra nova, com carrinho vazio. */
  async iniciarCompra(codigo: string): Promise<{ token: string; expiraEm: string }> {
    const totem = await this.prontoParaVender(codigo);
    return this.sessoes.criarParaTotem(totem);
  }

  /** Totem pelo código público, ativo, com loja de retirada e numa loja pronta para vender. */
  private async prontoParaVender(codigo: string): Promise<Totem> {
    if (!CODIGO_TOTEM.test(codigo)) throw totemNaoEncontrado();
    const totem = await this.prisma.totem.findUnique({ where: { codigo }, include: { loja: { select: { status: true } } } });
    if (!totem || totem.loja.status === 'bloqueada') throw totemNaoEncontrado();
    const { loja: _loja, ...semLoja } = totem;
    const { lojasRetirada } = await this.configLoja.obter(totem.lojaId);
    if (!totem.ativo || !lojasRetirada.some((l) => l.id === totem.lojaRetiradaId)) throw totemIndisponivel();
    if ((await this.pendencias(totem.lojaId)).length) throw totemIndisponivel();
    return semLoja;
  }

  /** Unidade da própria loja; vazio = a padrão (null). */
  private async unidadeValida(lojaId: string, unidadeId: string | undefined): Promise<string | null> {
    const id = (unidadeId ?? '').trim();
    if (!id) return null;
    const existe = /^[0-9a-f-]{36}$/i.test(id) && (await this.prisma.unidadeLoja.count({ where: { id, lojaId } })) > 0;
    if (!existe) throw new ErroApi(400, 'ENTRADA_INVALIDA', 'Escolha uma das unidades (filiais) da loja.');
    return id;
  }

  private nomeValido(nome: string): string {
    const limpo = nome.replace(/\p{Cc}/gu, ' ').replace(/\s+/g, ' ').trim();
    if (!limpo) throw new ErroApi(400, 'ENTRADA_INVALIDA', 'Dê um nome ao totem (ex.: Totem da entrada).');
    return limpo;
  }

  private async lojaValida(lojaId: string, lojaRetiradaId: string): Promise<LojaRetirada[]> {
    const { lojasRetirada } = await this.configLoja.obter(lojaId);
    if (!lojasRetirada.some((l) => l.id === lojaRetiradaId)) {
      throw new ErroApi(400, 'ENTRADA_INVALIDA', 'Escolha uma das lojas de retirada (aba Entrega) para o totem.');
    }
    return lojasRetirada;
  }

  private async daLoja(lojaId: string, id: string): Promise<Totem> {
    const totem = await this.prisma.totem.findFirst({ where: { id, lojaId } });
    if (!totem) throw new ErroApi(404, 'NAO_ENCONTRADO', 'Totem não encontrado.');
    return totem;
  }

  private paraAdmin(t: Totem, lojas: LojaRetirada[]): TotemAdmin {
    return {
      id: t.id,
      nome: t.nome,
      url: `${this.config.urlPublica}/totem/${t.codigo}`,
      lojaRetiradaId: t.lojaRetiradaId,
      unidadeId: t.unidadeId,
      loja: lojas.find((l) => l.id === t.lojaRetiradaId) ?? null,
      ativo: t.ativo,
      impressora: t.impressora as ModoImpressao,
      papelMm: t.papelMm,
      cancelarSemPagamentoHoras: t.cancelarSemPagamentoHoras ?? 0,
      criadoEm: t.criadoEm.toISOString(),
    };
  }
}

export const totemNaoEncontrado = () => new ErroApi(404, 'TOTEM_NAO_ENCONTRADO', 'Este endereço de totem não existe mais. Peça o link novo ao administrador da loja.');
