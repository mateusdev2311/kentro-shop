import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { PrismaService } from '../comum/prisma.service';
import { traduzirErroConector } from '../conectores/nucleo/erros';
import { OPCOES_SINCRONIZACAO, OpcoesSincronizacao } from '../integracoes/sincronizacao.service';
import { CarrinhoService } from './carrinho.service';
import { PedidoNaLoja } from './tipos';

// Acompanha sozinho os pedidos criados no sistema da loja (ex.: ERP): lê a situação de tempos em tempos, para o
// painel e os relatórios saberem quando o pedido foi pago no caixa (cupom fiscal) sem alguém clicar em "atualizar".
// No totem, se a loja ligou, também cancela no ERP o pedido que não passou pelo caixa depois de algumas horas.

const A_CADA_MS = 15 * 60_000;
/** Só os pedidos recentes: depois disso a situação não muda mais na prática. */
const JANELA_MS = 2 * 24 * 3_600_000;
/** Pedidos por rodada (cada leitura é uma consulta ao sistema da loja). */
const POR_RODADA = 100;
/** Situações que não mudam mais: não precisa ler de novo. */
const FINAIS = new Set(['CANCELADO', 'CANCELLED', 'CANCELED', 'PAGO']);

export interface ResultadoRodada {
  lidos: number;
  cancelados: number;
}

@Injectable()
export class AcompanhamentoPedidosService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('AcompanhamentoPedidos');
  private relogio: NodeJS.Timeout | null = null;
  private rodando = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly carrinho: CarrinhoService,
    @Inject(OPCOES_SINCRONIZACAO) private readonly opcoes: OpcoesSincronizacao,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.opcoes.automatica) return;
    this.relogio = setInterval(() => void this.rodada(), A_CADA_MS);
    this.relogio.unref();
  }

  onApplicationShutdown(): void {
    if (this.relogio) clearInterval(this.relogio);
  }

  async rodada(agora = new Date()): Promise<ResultadoRodada> {
    const resultado: ResultadoRodada = { lidos: 0, cancelados: 0 };
    if (this.rodando) return resultado;
    this.rodando = true;
    try {
      const sessoes = await this.prisma.sessao.findMany({
        where: {
          status: 'pedido_criado',
          finalizadaEm: { gte: new Date(agora.getTime() - JANELA_MS) },
          pedido: { path: ['acompanhar'], equals: true },
          loja: { status: { not: 'bloqueada' } },
        },
        orderBy: { finalizadaEm: 'desc' },
        take: POR_RODADA * 3,
        select: { id: true, lojaId: true, origem: true, finalizadaEm: true, pedido: true, totem: { select: { nome: true, cancelarSemPagamentoHoras: true } } },
      });
      const abertos = sessoes.filter((s) => !FINAIS.has(String((s.pedido as unknown as PedidoNaLoja).status ?? '').toUpperCase())).slice(0, POR_RODADA);
      for (const s of abertos) {
        try {
          const pedido = (await this.carrinho.atualizarPedido(s.lojaId, s.id)).pedido;
          resultado.lidos += 1;
          const horas = s.origem === 'totem' ? (s.totem?.cancelarSemPagamentoHoras ?? 0) : 0;
          const vencido = horas > 0 && agora.getTime() - s.finalizadaEm!.getTime() >= horas * 3_600_000;
          if (vencido && pedido?.cancelavel && !pedido.pago) {
            await this.carrinho.cancelarPedido(
              s.lojaId,
              s.id,
              '',
              `Pedido nº ${pedido.numero} cancelado na loja: não passou pelo caixa em ${horas} h (totem ${s.totem!.nome})`,
            );
            resultado.cancelados += 1;
          }
        } catch (e) {
          this.logger.warn(`Pedido da sessão ${s.id}: ${traduzirErroConector(e).mensagem}`);
        }
      }
    } catch (e) {
      this.logger.error(`Rodada de acompanhamento falhou: ${String(e)}`);
    } finally {
      this.rodando = false;
    }
    return resultado;
  }
}
